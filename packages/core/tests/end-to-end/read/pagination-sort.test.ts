/**
 * Pagination & Sort Tests
 *
 * Tests for limit, offset, and orderBy functionality
 *
 * Covers:
 * - Basic limit
 * - Basic offset
 * - Limit + offset combination (pagination)
 * - OrderBy itself: see sort-matrix.test.ts
 * - OrderBy with limit/offset
 * - OrderBy shortcut formats (object, string array)
 * - Edge cases (limit 0, offset beyond data, etc.)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	anyOrder,
	createTestConfig,
	getTmpDir,
	inOrder,
	setupTables,
} from "../setup";

/** In the order of creation, which is the order of the ids */
const ALL = [
	"Alice",
	"Bob",
	"Charlie",
	"Diana",
	"Eve",
	"Frank",
	"Grace",
	"Henry",
	"Iris",
	"Jack",
];

/** By age, records of the same age by id */
const BY_AGE = [
	"Iris",
	"Bob",
	"Diana",
	"Grace",
	"Alice",
	"Frank",
	"Charlie",
	"Henry",
	"Eve",
	"Jack",
];

describe("Pagination & Sort", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("pagination_sort");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Create test users with predictable data for sorting tests
		await datrix.createMany("user", [
			{ email: "alice@test.com", name: "Alice", age: 30, isActive: true },
			{ email: "bob@test.com", name: "Bob", age: 25, isActive: false },
			{ email: "charlie@test.com", name: "Charlie", age: 35, isActive: true },
			{ email: "diana@test.com", name: "Diana", age: 25, isActive: true },
			{ email: "eve@test.com", name: "Eve", age: 40, isActive: false },
			{ email: "frank@test.com", name: "Frank", age: 30, isActive: true },
			{ email: "grace@test.com", name: "Grace", age: 28, isActive: true },
			{ email: "henry@test.com", name: "Henry", age: 35, isActive: false },
			{ email: "iris@test.com", name: "Iris", age: 22, isActive: true },
			{ email: "jack@test.com", name: "Jack", age: 45, isActive: true },
		]);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// Basic Limit
	// ==========================================================================

	describe("Limit", () => {
		it("should limit results to specified count", async () => {
			const users = await datrix.findMany("user", {
				orderBy: { name: "asc" },
				limit: 3,
			});

			expect(inOrder(users)).toEqual(["Alice", "Bob", "Charlie"]);
		});

		it("should return all results when limit exceeds total", async () => {
			const users = await datrix.findMany("user", { limit: 100 });

			expect(anyOrder(users)).toEqual(ALL);
		});

		it("should return empty array when limit is 0", async () => {
			const users = await datrix.findMany("user", { limit: 0 });

			expect(users).toHaveLength(0);
		});

		it("should work with where clause", async () => {
			const users = await datrix.findMany("user", {
				where: { isActive: true },
				orderBy: { name: "asc" },
				limit: 2,
			});

			expect(inOrder(users)).toEqual(["Alice", "Charlie"]);
		});
	});

	// ==========================================================================
	// Basic Offset
	// ==========================================================================

	describe("Offset", () => {
		it("should skip specified number of records", async () => {
			const users = await datrix.findMany("user", {
				orderBy: [{ field: "id", direction: "asc" }],
				offset: 3,
			});

			expect(inOrder(users)).toEqual(ALL.slice(3));
		});

		it("should return empty array when offset exceeds total", async () => {
			const users = await datrix.findMany("user", { offset: 100 });

			expect(users).toHaveLength(0);
		});

		it("should return all when offset is 0", async () => {
			const users = await datrix.findMany("user", { offset: 0 });

			expect(anyOrder(users)).toEqual(ALL);
		});
	});

	// ==========================================================================
	// Pagination (Limit + Offset)
	// ==========================================================================

	describe("Pagination", () => {
		it("should paginate by id", async () => {
			const page = async (offset: number) =>
				inOrder(
					await datrix.findMany("user", {
						orderBy: [{ field: "id", direction: "asc" }],
						limit: 3,
						offset,
					}),
				);

			expect(await page(0)).toEqual(["Alice", "Bob", "Charlie"]);
			expect(await page(3)).toEqual(["Diana", "Eve", "Frank"]);
			expect(await page(9)).toEqual(["Jack"]);
		});

		it("should work with where clause", async () => {
			const page = async (offset: number) =>
				inOrder(
					await datrix.findMany("user", {
						where: { isActive: true },
						orderBy: [{ field: "id", direction: "asc" }],
						limit: 3,
						offset,
					}),
				);

			expect(await page(0)).toEqual(["Alice", "Charlie", "Diana"]);
			expect(await page(3)).toEqual(["Frank", "Grace", "Iris"]);
			expect(await page(6)).toEqual(["Jack"]);
		});
	});

	// ==========================================================================
	// OrderBy Single Field
	// ==========================================================================

	// ==========================================================================
	// OrderBy Multiple Fields
	// ==========================================================================

	// ==========================================================================
	// OrderBy with Pagination
	// ==========================================================================

	describe("OrderBy with Pagination", () => {
		it("should work with where, orderBy, limit, offset combined", async () => {
			const results = await datrix.findMany("user", {
				where: { isActive: true },
				orderBy: [{ field: "age", direction: "desc" }],
				limit: 3,
				offset: 1,
			});

			// After Jack (45); of equal ages, "desc" has the later id first
			expect(inOrder(results)).toEqual(["Charlie", "Frank", "Alice"]);
		});
	});

	// ==========================================================================
	// OrderBy Shortcut Formats
	// ==========================================================================

	describe("OrderBy Shortcut Formats", () => {
		it("should support object shortcut format", async () => {
			const users = await datrix.findMany("user", {
				orderBy: { age: "asc" },
			});

			expect(inOrder(users)).toEqual(BY_AGE);
		});

		it("should support string array format with - prefix for desc", async () => {
			const users = await datrix.findMany("user", {
				orderBy: ["-age"],
			});

			expect(inOrder(users)).toEqual([...BY_AGE].reverse());
		});

		it("should support string array format without prefix for asc", async () => {
			const users = await datrix.findMany("user", {
				orderBy: ["age"],
			});

			expect(inOrder(users)).toEqual(BY_AGE);
		});

		it("should support mixed string array format", async () => {
			// Sort by age asc, then name desc
			const users = await datrix.findMany("user", {
				orderBy: ["age", "-name"],
			});

			expect(inOrder(users)).toEqual([
				"Iris",
				"Diana",
				"Bob",
				"Grace",
				"Frank",
				"Alice",
				"Henry",
				"Charlie",
				"Eve",
				"Jack",
			]);
		});
	});

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle empty result set with pagination", async () => {
			const results = await datrix.findMany("user", {
				where: { age: 999 },
				limit: 10,
				offset: 0,
			});

			expect(results).toHaveLength(0);
		});

		it("should handle large offset gracefully", async () => {
			const results = await datrix.findMany("user", {
				offset: 1000000,
			});

			expect(results).toHaveLength(0);
		});

		it("should work with select and orderBy", async () => {
			const users = await datrix.findMany("user", {
				select: ["id", "name"],
				orderBy: [{ field: "name", direction: "asc" }],
				limit: 3,
			});

			expect(users).toEqual(
				["Alice", "Bob", "Charlie"].map((name) => ({
					id: expect.anything(),
					name,
					createdAt: expect.any(Date),
					updatedAt: expect.any(Date),
				})),
			);
		});
	});

	// ==========================================================================
	// Count with Filters
	// ==========================================================================

	describe("Count", () => {
		it("should count all records", async () => {
			const count = await datrix.count("user");

			expect(count).toBe(10);
		});

		it("should count with where clause", async () => {
			const count = await datrix.count("user", { isActive: true });

			expect(count).toBe(7);
		});

		it("should count with complex where", async () => {
			const count = await datrix.count("user", {
				$and: [{ isActive: true }, { age: { $gte: 30 } }],
			});

			// Active users with age >= 30: Alice(30), Charlie(35), Frank(30), Jack(45)
			expect(count).toBe(4);
		});

		it("should return 0 for no matches", async () => {
			const count = await datrix.count("user", { age: 999 });

			expect(count).toBe(0);
		});
	});
});
