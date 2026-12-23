/**
 * Basic Read Tests
 *
 * Tests for datrix.findOne(), datrix.findMany(), datrix.findById(), datrix.count()
 *
 * Covers:
 * - findById basic usage
 * - findOne with where clause
 * - findMany without filters
 * - findMany with where, limit, offset, orderBy
 * - count operations
 * - Select specific fields
 * - Non-existent records
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	seedBasicData,
	anyOrder,
	inOrder,
	type SeedResult,
	getMissingId,
} from "../setup";

const MISSING_ID = getMissingId();

describe("Basic Read", () => {
	let datrix: Datrix;
	let seed: SeedResult;
	const tmpDir = getTmpDir("basic_read");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Seed test data
		seed = await seedBasicData(datrix);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// findById
	// ==========================================================================

	describe("findById", () => {
		it("should find record by id", async () => {
			const org = seed.organizations[0];
			const result = await datrix.findById("organization", org.id);

			expect(result).not.toBeNull();
			expect(result!.id).toBe(org.id);
			expect(result!.name).toBe("Acme Corp");
		});

		it("should return null for non-existent id", async () => {
			const result = await datrix.findById("organization", MISSING_ID);

			expect(result).toBeNull();
		});

		it("should return all fields by default", async () => {
			const org = seed.organizations[0];
			const result = await datrix.findById("organization", org.id);

			expect(result).toEqual({
				id: org.id,
				name: "Acme Corp",
				country: "USA",
				isActive: true,
				createdAt: expect.any(Date),
				updatedAt: expect.any(Date),
			});
		});

		it("should return only selected fields", async () => {
			const org = seed.organizations[0];
			const result = await datrix.findById("organization", org.id, {
				select: ["id", "name"],
			});

			expect(result).toEqual({
				id: org.id,
				name: "Acme Corp",
				createdAt: expect.any(Date),
				updatedAt: expect.any(Date),
			});
		});
	});

	// ==========================================================================
	// findOne
	// ==========================================================================

	describe("findOne", () => {
		it("should find record by where clause", async () => {
			const result = await datrix.findOne("organization", {
				name: "Acme Corp",
			});

			expect(result).not.toBeNull();
			expect(result!.name).toBe("Acme Corp");
			expect(result!.country).toBe("USA");
		});

		it("should find record with multiple conditions", async () => {
			const result = await datrix.findOne("user", {
				isActive: true,
				name: "Admin User",
			});

			expect(result).not.toBeNull();
			expect(result!.email).toBe("admin@acme.com");
		});

		it("should return null when no match found", async () => {
			const result = await datrix.findOne("organization", {
				name: "Non Existent Org",
			});

			expect(result).toBeNull();
		});

		it("should return one of the matches when multiple exist", async () => {
			const result = await datrix.findOne("user", {
				isActive: true,
			});

			// All users are active except one, and there is no defined order
			expect([
				"Admin User",
				"Editor User",
				"Viewer User",
				"Tech Admin",
			]).toContain(result!.name);
		});

		it("should support $eq operator", async () => {
			const result = await datrix.findOne("organization", {
				name: { $eq: "Tech Ltd" },
			});

			expect(result).not.toBeNull();
			expect(result!.name).toBe("Tech Ltd");
		});
	});

	// ==========================================================================
	// findMany
	// ==========================================================================

	describe("findMany", () => {
		it("should return all records without filters", async () => {
			const results = await datrix.findMany("organization");

			expect(anyOrder(results)).toEqual(["Acme Corp", "Tech Ltd"]);
		});

		it("should filter by where clause", async () => {
			const results = await datrix.findMany("user", {
				where: { isActive: true },
			});

			expect(anyOrder(results)).toEqual([
				"Admin User",
				"Editor User",
				"Tech Admin",
				"Viewer User",
			]);
		});

		it("should limit results", async () => {
			const results = await datrix.findMany("user", {
				orderBy: { age: "asc" },
				limit: 2,
			});

			expect(inOrder(results)).toEqual(["Viewer User", "Editor User"]);
		});

		it("should offset results", async () => {
			const results = await datrix.findMany("user", {
				orderBy: { age: "asc" },
				offset: 2,
			});

			expect(inOrder(results)).toEqual([
				"Inactive User",
				"Admin User",
				"Tech Admin",
			]);
		});

		it("should combine limit and offset for pagination", async () => {
			const page = async (offset: number) =>
				inOrder(
					await datrix.findMany("user", {
						orderBy: { age: "asc" },
						limit: 2,
						offset,
					}),
				);

			expect(await page(0)).toEqual(["Viewer User", "Editor User"]);
			expect(await page(2)).toEqual(["Inactive User", "Admin User"]);
			expect(await page(4)).toEqual(["Tech Admin"]);
		});

		it("should order by field descending (shortcut syntax)", async () => {
			const results = await datrix.findMany("user", {
				orderBy: { age: "desc" },
			});

			expect(inOrder(results, "age")).toEqual([40, 35, 30, 28, 25]);
		});

		it("should return empty array when no matches", async () => {
			const results = await datrix.findMany("organization", {
				where: { name: "Non Existent" },
			});

			expect(results).toHaveLength(0);
			expect(Array.isArray(results)).toBe(true);
		});

		it("should select specific fields", async () => {
			const results = await datrix.findMany("organization", {
				select: ["id", "name"],
				orderBy: { name: "asc" },
			});

			expect(results).toEqual(
				seed.organizations.map(({ id, name }) => ({
					id,
					name,
					createdAt: expect.any(Date),
					updatedAt: expect.any(Date),
				})),
			);
		});
	});

	// ==========================================================================
	// count
	// ==========================================================================

	describe("count", () => {
		it("should count all records", async () => {
			expect(await datrix.count("organization")).toBe(2);
		});

		it("should count with where clause", async () => {
			expect(await datrix.count("user", { isActive: true })).toBe(4);
			expect(await datrix.count("user", { isActive: false })).toBe(1);
			expect(await datrix.count("user")).toBe(5);
		});

		it("should return 0 for no matches", async () => {
			const count = await datrix.count("organization", {
				name: "Non Existent Org",
			});

			expect(count).toBe(0);
		});
	});

	// ==========================================================================
	// Where Operators (Basic)
	// ==========================================================================

	// ==========================================================================
	// Error Cases
	// ==========================================================================

	describe("Error Cases", () => {
		it("should throw error for invalid field in where", async () => {
			await expect(
				datrix.findMany("organization", {
					where: { nonExistentField: "value" },
				}),
			).rejects.toMatchObject({ code: "INVALID_FIELD" });
		});

		it("should throw error for invalid field in select", async () => {
			await expect(
				datrix.findMany("organization", {
					select: ["nonExistentField"],
				}),
			).rejects.toMatchObject({ code: "INVALID_FIELD" });
		});

		it("should throw error for invalid operator", async () => {
			await expect(
				datrix.findMany("organization", {
					where: { name: { $invalid: "value" } } as Record<string, unknown>,
				}),
			).rejects.toMatchObject({ code: "INVALID_OPERATOR" });
		});
	});
});
