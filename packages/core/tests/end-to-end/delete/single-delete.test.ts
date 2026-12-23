/**
 * Single Delete Tests
 *
 * Tests for datrix.delete() and datrix.deleteMany()
 *
 * Covers:
 * - Delete by id
 * - Delete multiple by where
 * - Return deleted record
 * - Non-existent record handling
 *
 * For links and foreign keys see relation-write-matrix.test.ts.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	getMissingId,
	anyOrder,
	expectRefused,
} from "../setup";

const MISSING_ID = getMissingId();

describe("Delete Operations", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("single_delete");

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
	// Single Delete (by id)
	// ==========================================================================

	describe("delete (by id)", () => {
		it("should delete record by id", async () => {
			const org = await datrix.create("organization", {
				name: "Delete Test Org",
				country: "USA",
			});

			const result = await datrix.delete("organization", org.id);

			expect(result.id).toBe(org.id);

			// Verify deleted
			const found = await datrix.findById("organization", org.id);
			expect(found).toBeNull();
		});

		it("should return deleted record", async () => {
			const org = await datrix.create("organization", {
				name: "Return Delete Org",
				country: "UK",
				isActive: true,
			});

			expect(await datrix.delete("organization", org.id)).toEqual(org);
		});

		it("should throw error for non-existent id", async () => {
			await expectRefused(
				datrix,
				() => datrix.delete("organization", MISSING_ID),
				"RECORD_NOT_FOUND",
			);
		});
	});

	// ==========================================================================
	// deleteMany
	// ==========================================================================

	describe("deleteMany", () => {
		it("should delete multiple records by where clause", async () => {
			await datrix.createMany("category", [
				{ name: "Delete Cat 1", slug: "del-cat-1", isActive: false },
				{ name: "Delete Cat 2", slug: "del-cat-2", isActive: false },
				{ name: "Keep Cat", slug: "keep-cat", isActive: true },
			]);

			const results = await datrix.deleteMany("category", { isActive: false });

			expect(anyOrder(results)).toEqual(["Delete Cat 1", "Delete Cat 2"]);
			expect(anyOrder(await datrix.findMany("category"))).toEqual(["Keep Cat"]);
		});

		it("should return all deleted records", async () => {
			const created = await datrix.createMany("role", [
				{ name: "Del Role 1", level: 5 },
				{ name: "Del Role 2", level: 5 },
			]);

			const results = await datrix.deleteMany("role", { level: 5 });

			expect(results).toHaveLength(2);
			expect(results).toEqual(expect.arrayContaining(created));
		});

		it("should return empty array when no matches", async () => {
			const results = await datrix.deleteMany("organization", {
				name: "Non Existent For Delete",
			});

			expect(results).toHaveLength(0);
			expect(Array.isArray(results)).toBe(true);
		});

		it("should delete all matching records", async () => {
			// Create test orgs
			await datrix.createMany("organization", [
				{ name: "Bulk Del Org 1", country: "TestCountry" },
				{ name: "Bulk Del Org 2", country: "TestCountry" },
				{ name: "Bulk Del Org 3", country: "TestCountry" },
			]);

			const beforeCount = await datrix.count("organization", {
				country: "TestCountry",
			});
			expect(beforeCount).toBe(3);

			await datrix.deleteMany("organization", { country: "TestCountry" });

			const afterCount = await datrix.count("organization", {
				country: "TestCountry",
			});
			expect(afterCount).toBe(0);
		});
	});

	// ==========================================================================
	// ManyToMany Junction Table Cleanup
	// ==========================================================================

	// ==========================================================================
	// BelongsTo Relation Behavior
	// ==========================================================================

	// ==========================================================================
	// Select Option
	// ==========================================================================

	describe("Select Option", () => {
		it("should return only selected fields from deleted record", async () => {
			const { id, name, createdAt, updatedAt } = await datrix.create(
				"organization",
				{ name: "Select Delete Org", country: "USA" },
			);

			const result = await datrix.delete("organization", id, {
				select: ["id", "name"],
			});

			expect(result).toEqual({ id, name, createdAt, updatedAt });
		});
	});

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle deleting record with null relations", async () => {
			const user = await datrix.create("user", {
				email: "null-rel-delete@test.com",
				name: "Null Relation User",
				// No organization or department
			});

			const result = await datrix.delete("user", user.id);
			expect(result.id).toBe(user.id);
		});

		it("should handle deleting record with JSON field", async () => {
			const user = await datrix.create("user", {
				email: "json-delete@test.com",
				name: "JSON Delete User",
				metadata: { complex: { nested: { data: true } } },
			});

			const result = await datrix.delete("user", user.id);
			expect(result.metadata).toEqual({ complex: { nested: { data: true } } });
		});

		it("should handle deleteMany with complex where", async () => {
			await datrix.createMany("user", [
				{
					email: "complex-del-1@test.com",
					name: "Complex Del 1",
					age: 25,
					isActive: true,
				},
				{
					email: "complex-del-2@test.com",
					name: "Complex Del 2",
					age: 30,
					isActive: true,
				},
				{
					email: "complex-del-3@test.com",
					name: "Complex Del 3",
					age: 35,
					isActive: false,
				},
			]);

			// Delete active users over 25
			const results = await datrix.deleteMany("user", {
				$and: [{ isActive: true }, { age: { $gt: 25 } }],
			});

			// Should delete "Complex Del 2" (age 30, active)
			// Active and over 25
			expect(anyOrder(results)).toEqual(["Complex Del 2"]);
			expect(
				anyOrder(
					await datrix.findMany("user", {
						where: { name: { $like: "Complex Del%" } },
					}),
				),
			).toEqual(["Complex Del 1", "Complex Del 3"]);
		});
	});
});
