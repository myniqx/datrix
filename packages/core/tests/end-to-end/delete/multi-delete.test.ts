/**
 * Multi Delete Tests
 *
 * Tests for datrix.deleteMany() with where clause
 *
 * Covers:
 * - Delete multiple records by where
 * - Delete with complex where ($and, $or)
 * - Delete with relation where
 * - Delete with operators
 * - Return all deleted records
 * - Junction table cleanup for manyToMany
 * - Edge cases (no matches, large batch)
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { createTestConfig, getTmpDir, setupTables, anyOrder } from "../setup";

const ALL = ["User 1", "User 2", "User 3", "User 4", "User 5"];

describe("Multi Delete", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("multi_delete");

	let orgId: number;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Create organization for relation tests
		const org = await datrix.create("organization", {
			name: "Multi Delete Org",
			country: "USA",
		});
		orgId = org.id;
	});

	beforeEach(async () => {
		// Clean up users before each test
		await datrix.deleteMany("user", {});

		// Create fresh test data
		await datrix.createMany("user", [
			{
				email: "del1@test.com",
				name: "User 1",
				age: 25,
				isActive: true,
				organization: orgId,
			},
			{
				email: "del2@test.com",
				name: "User 2",
				age: 30,
				isActive: true,
				organization: orgId,
			},
			{
				email: "del3@test.com",
				name: "User 3",
				age: 35,
				isActive: false,
				organization: orgId,
			},
			{ email: "del4@test.com", name: "User 4", age: 40, isActive: true },
			{ email: "del5@test.com", name: "User 5", age: 45, isActive: false },
		]);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	/** Deletes exactly these users, and returns them */
	const expectDeleted = async (
		where: Record<string, unknown>,
		names: readonly string[],
	): Promise<void> => {
		const deleted = await datrix.deleteMany("user", where);
		expect(anyOrder(deleted)).toEqual(names);
		expect(anyOrder(await datrix.findMany("user"))).toEqual(
			ALL.filter((name) => !names.includes(name)),
		);
	};

	// ==========================================================================
	// Basic Multi Delete
	// ==========================================================================

	describe("Basic Multi Delete", () => {
		it("should delete multiple records by simple where", async () => {
			await expectDeleted({ isActive: true }, ["User 1", "User 2", "User 4"]);
		});

		it("should return empty array when no matches", async () => {
			await expectDeleted({ age: 999 }, []);
		});

		it("should delete single record when where matches one", async () => {
			await expectDeleted({ email: "del5@test.com" }, ["User 5"]);
		});
	});

	// ==========================================================================
	// Delete with Operators
	// ==========================================================================

	describe("Delete with Operators", () => {
		it("should delete with $gt operator", async () => {
			await expectDeleted({ age: { $gt: 35 } }, ["User 4", "User 5"]);
		});

		it("should delete with $in operator", async () => {
			await expectDeleted({ age: { $in: [25, 45] } }, ["User 1", "User 5"]);
		});

		it("should delete with $like operator", async () => {
			await expectDeleted({ email: { $like: "%3@test.com" } }, ["User 3"]);
		});

		it("should delete with $ne operator", async () => {
			await expectDeleted({ isActive: { $ne: true } }, ["User 3", "User 5"]);
		});
	});

	// ==========================================================================
	// Delete with Complex Where
	// ==========================================================================

	describe("Delete with Complex Where", () => {
		it("should delete with $and", async () => {
			await expectDeleted(
				{ $and: [{ isActive: false }, { age: { $gte: 40 } }] },
				["User 5"],
			);
		});

		it("should delete with $or", async () => {
			await expectDeleted({ $or: [{ age: 25 }, { age: 45 }] }, [
				"User 1",
				"User 5",
			]);
		});

		it("should delete with implicit AND", async () => {
			await expectDeleted({ isActive: true, age: { $lte: 30 } }, [
				"User 1",
				"User 2",
			]);
		});
	});

	// ==========================================================================
	// Delete with Relation Where
	// ==========================================================================

	describe("Delete with Relation Where", () => {
		it("should delete by belongsTo relation id", async () => {
			await expectDeleted({ organization: { id: orgId } }, [
				"User 1",
				"User 2",
				"User 3",
			]);
		});

		it("should delete by belongsTo relation field", async () => {
			await expectDeleted({ organization: { name: "Multi Delete Org" } }, [
				"User 1",
				"User 2",
				"User 3",
			]);
		});

		it("should combine relation and field filters", async () => {
			await expectDeleted({ organization: { id: orgId }, isActive: true }, [
				"User 1",
				"User 2",
			]);
		});
	});

	// ==========================================================================
	// Delete All
	// ==========================================================================

	describe("Delete All", () => {
		it("should delete all records with empty where", async () => {
			await expectDeleted({}, ALL);
		});
	});

	// ==========================================================================
	// Return Values
	// ==========================================================================

	describe("Return Values", () => {
		it("should return deleted records with all fields", async () => {
			const user = await datrix.findOne("user", { age: 25 });

			expect(await datrix.deleteMany("user", { age: 25 })).toEqual([user]);
		});

		it("should return records with populate", async () => {
			const deleted = await datrix.deleteMany(
				"user",
				{ organization: { id: orgId } },
				{ populate: { organization: { select: "*" } } },
			);

			expect(anyOrder(deleted)).toEqual(["User 1", "User 2", "User 3"]);
			expect(deleted).toMatchObject(
				Array(3).fill({
					organization: { id: orgId, name: "Multi Delete Org" },
				}),
			);
		});
	});

	// ==========================================================================
	// ManyToMany Junction Cleanup
	// ==========================================================================

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle large batch delete", async () => {
			// Create many users
			const bulkUsers = Array.from({ length: 100 }, (_, i) => ({
				email: `bulkdel${i}@test.com`,
				name: `Bulk User ${i}`,
				age: 20 + (i % 30),
			}));
			await datrix.createMany("user", bulkUsers);

			const start = performance.now();

			const deleted = await datrix.deleteMany("user", {
				email: { $like: "bulkdel%@test.com" },
			});

			const duration = performance.now() - start;

			expect(deleted).toHaveLength(100);
			expect(anyOrder(await datrix.findMany("user"))).toEqual(ALL);
			expect(duration).toBeLessThan(5000);
		});

		it("should handle delete with null relation", async () => {
			await expectDeleted({ organization: { $null: true } }, [
				"User 4",
				"User 5",
			]);
		});
	});
});
