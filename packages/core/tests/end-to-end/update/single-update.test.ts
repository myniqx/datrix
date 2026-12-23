/**
 * Single Update Tests
 *
 * Tests for datrix.update() and datrix.updateMany()
 *
 * Covers:
 * - Update by id
 * - Update multiple records by where
 * - Partial updates (only specified fields)
 * - updatedAt timestamp update
 * - Validation on update
 * - Unique constraint on update
 * - Non-existent record handling
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	seedBasicData,
	type SeedResult,
	getMissingId,
	anyOrder,
	inOrder,
	invalid,
	expectRefused,
} from "../setup";

const MISSING_ID = getMissingId();

describe("Update Operations", () => {
	let datrix: Datrix;
	let seed: SeedResult;
	const tmpDir = getTmpDir("single_update");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		seed = await seedBasicData(datrix);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// Single Update (by id)
	// ==========================================================================

	describe("update (by id)", () => {
		it("should update record by id", async () => {
			const org = seed.organizations[0];
			const result = await datrix.update("organization", org.id, {
				name: "Updated Acme Corp",
			});

			const expected = {
				...org,
				name: "Updated Acme Corp",
				updatedAt: expect.any(Date),
			};
			expect(result).toEqual(expected);
			expect(await datrix.findById("organization", org.id)).toEqual(expected);
			expect(
				await datrix.findById("organization", seed.organizations[1].id),
			).toEqual(seed.organizations[1]);
		});

		it("should only update specified fields (partial update)", async () => {
			// Create a fresh record for this test
			const org = await datrix.create("organization", {
				name: "Partial Update Org",
				country: "Germany",
				isActive: true,
			});

			const result = await datrix.update("organization", org.id, {
				name: "New Name Only",
			});

			expect(result.name).toBe("New Name Only");
			expect(result.country).toBe("Germany"); // unchanged
			expect(result.isActive).toBe(true); // unchanged
		});

		it("should update updatedAt timestamp", async () => {
			const org = await datrix.create("organization", {
				name: "Timestamp Test Org",
				country: "France",
			});

			const originalUpdatedAt = org.updatedAt;

			// Small delay to ensure timestamp difference
			await new Promise((resolve) => setTimeout(resolve, 10));

			const result = await datrix.update("organization", org.id, {
				name: "Timestamp Updated",
			});

			expect(new Date(result.updatedAt as string).getTime()).toBeGreaterThan(
				new Date(originalUpdatedAt as string).getTime(),
			);
		});

		it("should throw error for non-existent id", async () => {
			await expectRefused(
				datrix,
				async () => {
					await datrix.update("organization", MISSING_ID, {
						name: "Should Fail",
					});
				},
				"RECORD_NOT_FOUND",
			);
		});
	});

	// ==========================================================================
	// Validation on Update
	// ==========================================================================

	describe("Validation Errors", () => {
		it("should throw error when updated value violates minLength", async () => {
			const org = await datrix.create("organization", {
				name: "Valid Name",
				country: "USA",
			});

			await expectRefused(
				datrix,
				async () => {
					await datrix.update("organization", org.id, {
						name: "A", // minLength is 2
					});
				},
				invalid(["name", "MIN_LENGTH"]),
			);
		});

		it("should throw error when updated value violates max", async () => {
			const role = await datrix.create("role", {
				name: "Test Role",
				level: 50,
			});

			await expectRefused(
				datrix,
				async () => {
					await datrix.update("role", role.id, {
						level: 150, // max is 100
					});
				},
				invalid(["level", "MAX_VALUE"]),
			);
		});

		it("should throw error when updated value violates pattern", async () => {
			const org = await datrix.create("organization", {
				name: "Pattern Update Org",
				country: "USA",
			});

			const dept = await datrix.create("department", {
				name: "Test Dept",
				code: "TEST",
				organization: org.id,
			});

			await expectRefused(
				datrix,
				async () => {
					await datrix.update("department", dept.id, {
						code: "lowercase", // pattern requires uppercase
					});
				},
				invalid(["code", "PATTERN"]),
			);
		});
	});

	// ==========================================================================
	// Unique Constraint on Update
	// ==========================================================================

	describe("Unique Constraints", () => {
		it("should throw error when update causes duplicate", async () => {
			// Create two orgs
			await datrix.create("organization", {
				name: "Unique Org A",
				country: "USA",
			});

			const orgB = await datrix.create("organization", {
				name: "Unique Org B",
				country: "UK",
			});

			// Try to update B to have same name as A
			await expectRefused(
				datrix,
				async () => {
					await datrix.update("organization", orgB.id, {
						name: "Unique Org A",
					});
				},
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});

		it("should allow updating to same value (no change)", async () => {
			const org = await datrix.create("organization", {
				name: "Same Value Org",
				country: "USA",
			});

			// Update to same name should work
			const result = await datrix.update("organization", org.id, {
				name: "Same Value Org",
			});

			expect(result.name).toBe("Same Value Org");
		});
	});

	// ==========================================================================
	// Relation Updates (BelongsTo)
	// ==========================================================================

	// ==========================================================================
	// updateMany
	// ==========================================================================

	describe("updateMany", () => {
		it("should update multiple records by where clause", async () => {
			await datrix.deleteMany("category", {});
			await datrix.createMany("category", [
				{ name: "Batch Cat 1", slug: "batch-cat-1", isActive: true },
				{ name: "Batch Cat 2", slug: "batch-cat-2", isActive: true },
				{ name: "Batch Cat 3", slug: "batch-cat-3", isActive: false },
			]);

			const results = await datrix.updateMany(
				"category",
				{ isActive: true },
				{ description: "Updated by batch" },
			);

			expect(anyOrder(results)).toEqual(["Batch Cat 1", "Batch Cat 2"]);
			expect(
				inOrder(
					await datrix.findMany("category", { orderBy: { name: "asc" } }),
					"description",
				),
			).toEqual(["Updated by batch", "Updated by batch", null]);
		});

		it("should return all updated records", async () => {
			await datrix.createMany("role", [
				{ name: "Batch Role 1", level: 5 },
				{ name: "Batch Role 2", level: 5 },
			]);

			const results = await datrix.updateMany(
				"role",
				{ level: 5 },
				{ level: 15 },
			);

			expect(anyOrder(results)).toEqual(["Batch Role 1", "Batch Role 2"]);
			expect(inOrder(results, "level")).toEqual([15, 15]);
		});

		it("should return empty array when no matches", async () => {
			const results = await datrix.updateMany(
				"organization",
				{ name: "Non Existent For Update" },
				{ country: "Nowhere" },
			);

			expect(results).toHaveLength(0);
		});
	});

	// ==========================================================================
	// Select Option
	// ==========================================================================

	describe("Select Option", () => {
		it("should return only selected fields after update", async () => {
			const { id, createdAt } = await datrix.create("organization", {
				name: "Select Update Org",
				country: "USA",
			});

			const result = await datrix.update(
				"organization",
				id,
				{ name: "Selected Updated" },
				{ select: ["id", "name"] },
			);

			expect(result).toEqual({
				id,
				name: "Selected Updated",
				createdAt,
				updatedAt: expect.any(Date),
			});
		});
	});

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle setting field to empty string", async () => {
			const cat = await datrix.create("category", {
				name: "Empty Desc Cat",
				slug: "empty-desc-cat",
				description: "Has description",
			});

			const result = await datrix.update("category", cat.id, {
				description: "",
			});

			expect(result.description).toBe("");
		});

		it("should handle setting field to null", async () => {
			const cat = await datrix.create("category", {
				name: "Null Desc Cat",
				slug: "null-desc-cat",
				description: "Has description",
			});

			const result = await datrix.update("category", cat.id, {
				description: null,
			});

			expect(result.description).toBeNull();
		});

		it("should handle setting numeric field to 0", async () => {
			const role = await datrix.create("role", {
				name: "Zero Level Role",
				level: 50,
			});

			// level min is 1, so 0 should fail validation
			await expectRefused(
				datrix,
				async () => {
					await datrix.update("role", role.id, {
						level: 0,
					});
				},
				invalid(["level", "MIN_VALUE"]),
			);
		});

		it("should handle setting boolean to false", async () => {
			const org = await datrix.create("organization", {
				name: "Bool Update Org",
				country: "USA",
				isActive: true,
			});

			const result = await datrix.update("organization", org.id, {
				isActive: false,
			});

			expect(result.isActive).toBe(false);
		});

		it("should handle JSON field update", async () => {
			const user = await datrix.create("user", {
				email: "json-update@test.com",
				name: "JSON Update User",
				metadata: { original: true },
			});

			const result = await datrix.update("user", user.id, {
				metadata: { updated: true, nested: { value: 1 } },
			});

			expect(result.metadata).toEqual({ updated: true, nested: { value: 1 } });
		});
	});
});
