/**
 * Bulk Create Tests
 *
 * Tests for datrix.createMany() - multiple record creation
 *
 * Covers:
 * - Basic bulk insert
 * - Return all created records
 * - Individual record validation
 * - Transaction behavior (all fail if one fails)
 * - Large batch inserts (performance)
 * - Relations in bulk create
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	generateUsers,
	generateCategories,
	generateTags,
	expectAutoFields,
	measureTime,
	inOrder,
	invalid,
	expectRefused,
} from "../setup";

describe("Bulk Create", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("bulk_create");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// Basic Bulk Create
	// ==========================================================================

	describe("Basic Bulk Create", () => {
		it("should create multiple records at once", async () => {
			const data = [
				{ name: "Org 1", country: "USA" },
				{ name: "Org 2", country: "UK" },
				{ name: "Org 3", country: "Germany" },
			];

			const results = await datrix.createMany("organization", data);

			// In the order of the input
			expect(results).toEqual(
				data.map((item) => ({
					...item,
					id: expect.anything(),
					isActive: true,
					createdAt: expect.any(Date),
					updatedAt: expect.any(Date),
				})),
			);
			expect(new Set(inOrder(results, "id")).size).toBe(3);
			expect(
				await datrix.findMany("organization", { orderBy: { name: "asc" } }),
			).toEqual(results);
		});

		it("should return all created records with auto-generated fields", async () => {
			const data = [
				{ name: "Auto Org 1", country: "France" },
				{ name: "Auto Org 2", country: "Spain" },
			];

			const results = await datrix.createMany("organization", data);

			expect(results).toHaveLength(2);
			for (const record of results) {
				expectAutoFields(record);
			}

			// IDs should be sequential or unique
			expect(results[0].id).not.toBe(results[1].id);
		});

		it("should apply default values to each record", async () => {
			const data = [
				{ name: "Default Org 1", country: "Italy" },
				{ name: "Default Org 2", country: "Portugal", isActive: false },
			];

			const results = await datrix.createMany("organization", data);

			expect(results[0].isActive).toBe(true); // default
			expect(results[1].isActive).toBe(false); // overridden
		});

		it("should throw error for empty array", async () => {
			await expectRefused(
				datrix,
				async () => datrix.createMany("organization", []),
				"MISSING_DATA",
			);
		});

		it("should handle single item array", async () => {
			const results = await datrix.createMany("organization", [
				{ name: "Single Org", country: "Netherlands" },
			]);

			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Single Org");
		});
	});

	// ==========================================================================
	// Validation in Bulk Create
	// ==========================================================================

	describe("Validation Errors", () => {
		it("should fail entire batch if one record is invalid (missing required)", async () => {
			const data = [
				{ name: "Valid Org 1", country: "USA" },
				{ country: "UK" }, // missing name (required)
				{ name: "Valid Org 3", country: "Germany" },
			];

			await expectRefused(
				datrix,
				async () => {
					await datrix.createMany(
						"organization",
						data as Parameters<typeof datrix.createMany>[1],
					);
				},
				invalid(["name", "REQUIRED"]),
			);
		});

		it("should fail entire batch if one record violates constraint", async () => {
			const data = [
				{ name: "Valid Role 1", level: 50 },
				{ name: "Invalid Role", level: 200 }, // max is 100
				{ name: "Valid Role 2", level: 30 },
			];

			await expectRefused(
				datrix,
				async () => {
					await datrix.createMany("role", data);
				},
				invalid(["level", "MAX_VALUE"]),
			);
		});

		it("should fail entire batch if pattern does not match", async () => {
			// Create org first
			const org = await datrix.create("organization", {
				name: "Bulk Dept Org",
				country: "USA",
			});

			const data = [
				{ name: "Dept 1", code: "DEPT", organization: org.id },
				{ name: "Dept 2", code: "invalid", organization: org.id }, // pattern requires uppercase
				{ name: "Dept 3", code: "TEST", organization: org.id },
			];

			await expectRefused(
				datrix,
				async () => {
					await datrix.createMany("department", data);
				},
				invalid(["code", "PATTERN"]),
			);
		});
	});

	// ==========================================================================
	// Unique Constraints in Bulk
	// ==========================================================================

	describe("Unique Constraints", () => {
		it("should fail if duplicate values within same batch", async () => {
			const data = [
				{ name: "Dup Org", country: "USA" },
				{ name: "Dup Org", country: "UK" }, // duplicate name in same batch
			];

			await expectRefused(
				datrix,
				async () => {
					await datrix.createMany("organization", data);
				},
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});

		it("should fail if value already exists in database", async () => {
			// Create first
			await datrix.create("organization", {
				name: "Existing Org",
				country: "USA",
			});

			// Try to create batch with same name
			const data = [
				{ name: "New Org 1", country: "UK" },
				{ name: "Existing Org", country: "Germany" }, // already exists
			];

			await expectRefused(
				datrix,
				async () => {
					await datrix.createMany("organization", data);
				},
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Relations in Bulk Create
	// ==========================================================================

	describe("BelongsTo Relations", () => {
		it("should create multiple records with belongsTo relation", async () => {
			const org = await datrix.create("organization", {
				name: "Bulk Relation Org",
				country: "USA",
			});
			const data = ["BLKA", "BLKB", "BLKC"].map((code) => ({
				name: `Dept ${code}`,
				code,
				organization: org.id,
			}));

			const results = await datrix.createMany("department", data, {
				populate: { organization: true },
			});

			expect(results).toMatchObject(
				data.map((item) => ({ ...item, organization: { id: org.id } })),
			);
		});

		it("should create records with different relation targets", async () => {
			const org1 = await datrix.create("organization", {
				name: "Multi Org 1",
				country: "USA",
			});
			const org2 = await datrix.create("organization", {
				name: "Multi Org 2",
				country: "UK",
			});

			const data = [
				{ name: "Dept for Org1", code: "DOA", organization: org1.id },
				{ name: "Dept for Org2", code: "DOB", organization: org2.id },
			];

			const results = await datrix.createMany("department", data, {
				populate: { organization: true },
			});

			expect((results[0].organization as { id: number }).id).toBe(org1.id);
			expect((results[1].organization as { id: number }).id).toBe(org2.id);
		});

		it("should allow mixed null and non-null relations", async () => {
			const org = await datrix.create("organization", {
				name: "Mixed Relation Org",
				country: "USA",
			});

			const data = [
				{ email: "with-org@test.com", name: "With Org", organization: org.id },
				{ email: "no-org@test.com", name: "No Org" }, // no organization
			];

			const results = await datrix.createMany("user", data, {
				populate: { organization: true },
			});

			expect((results[0].organization as { id: number }).id).toBe(org.id);
			expect(results[1].organization).toBeNull();
		});
	});

	// ==========================================================================
	// Large Batch Performance
	// ==========================================================================

	describe("Performance", () => {
		it("should insert 100 records efficiently", async () => {
			const users = generateUsers(100);

			const { result, ms } = await measureTime(async () => {
				return datrix.createMany("user", users);
			});

			expect(result).toMatchObject(users);
			expect(
				await datrix.count("user", { email: { $like: "user%@test.com" } }),
			).toBe(100);
			// Should complete in reasonable time (adjust threshold as needed)
			console.log(`100 records inserted in ${ms.toFixed(2)}ms`);
			expect(ms).toBeLessThan(10000); // 10 seconds max
		});

		it("should insert 500 categories efficiently", async () => {
			const categories = generateCategories(500);

			const { result, ms } = await measureTime(async () => {
				return datrix.createMany("category", categories);
			});

			expect(result).toMatchObject(categories);
			expect(await datrix.count("category")).toBe(500);
			console.log(`500 records inserted in ${ms.toFixed(2)}ms`);
			expect(ms).toBeLessThan(30000); // 30 seconds max
		});

		it("should insert 200 tags efficiently", async () => {
			const tags = generateTags(200);

			const { result, ms } = await measureTime(async () => {
				return datrix.createMany("tag", tags);
			});

			expect(result).toMatchObject(tags);
			expect(await datrix.count("tag")).toBe(200);
			console.log(`200 records inserted in ${ms.toFixed(2)}ms`);
			expect(ms).toBeLessThan(15000); // 15 seconds max
		});
	});

	// ==========================================================================
	// Select Option
	// ==========================================================================

	describe("Select Option", () => {
		it("should return only selected fields for all records", async () => {
			const data = [
				{ name: "Select Org 1", country: "USA", isActive: true },
				{ name: "Select Org 2", country: "UK", isActive: false },
			];

			const results = await datrix.createMany("organization", data, {
				select: ["id", "name"],
			});

			expect(results).toEqual(
				data.map(({ name }) => ({
					id: expect.anything(),
					name,
					createdAt: expect.any(Date),
					updatedAt: expect.any(Date),
				})),
			);
		});
	});

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle records with different optional fields", async () => {
			const data = [
				{ name: "Cat 1", slug: "cat-1" },
				{ name: "Cat 2", slug: "cat-2", description: "Has description" },
				{ name: "Cat 3", slug: "cat-3", isActive: false },
			];

			const results = await datrix.createMany("category", data);

			expect(results).toHaveLength(3);
			expect(results[0].description).toBeNull();
			expect(results[1].description).toBe("Has description");
			expect(results[2].isActive).toBe(false);
		});

		it("should handle JSON fields in bulk create", async () => {
			const data = [
				{ email: "json1@test.com", name: "JSON 1", metadata: { a: 1 } },
				{ email: "json2@test.com", name: "JSON 2", metadata: { b: 2 } },
				{ email: "json3@test.com", name: "JSON 3" }, // no metadata
			];

			const results = await datrix.createMany("user", data);

			expect(results[0].metadata).toEqual({ a: 1 });
			expect(results[1].metadata).toEqual({ b: 2 });
			expect(results[2].metadata).toBeNull();
		});
	});
});
