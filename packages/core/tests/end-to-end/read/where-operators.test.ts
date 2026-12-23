/**
 * Where Operators Tests
 *
 * Tests for all query operators in where clauses. Each states every record it
 * finds; where-matrix.test.ts has all operators on all field types.
 *
 * Covers:
 * - Comparison: $eq, $ne, $gt, $gte, $lt, $lte
 * - Array: $in, $nin
 * - String: $contains, $notContains, $startsWith, $endsWith, $like, $ilike
 * - Null: $null, $notNull
 * - Logical: $and, $or, $not
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { createTestConfig, getTmpDir, setupTables } from "../setup";

describe("Where Operators", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("where_operators");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Seed test data
		await datrix.createMany("user", [
			{ email: "alice@test.com", name: "Alice Smith", age: 25, isActive: true },
			{ email: "bob@test.com", name: "Bob Johnson", age: 30, isActive: true },
			{
				email: "charlie@test.com",
				name: "Charlie Brown",
				age: 35,
				isActive: false,
			},
			{
				email: "diana@test.com",
				name: "Diana Prince",
				age: 28,
				isActive: true,
			},
			{ email: "eve@test.com", name: "Eve Wilson", age: null, isActive: false },
		]);

		await datrix.createMany("category", [
			{ name: "Technology", slug: "technology", description: "Tech stuff" },
			{ name: "Science", slug: "science", description: "Scientific topics" },
			{ name: "Art", slug: "art", description: null },
			{ name: "Music", slug: "music", description: "Musical content" },
		]);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	/** First word of every name found, so that a missing record fails too */
	const firstNames = (results: readonly object[]) =>
		results
			.map((record) => (record as { name: string }).name.split(" ")[0])
			.sort();

	// ==========================================================================
	// Comparison Operators
	// ==========================================================================

	describe("$eq (equals)", () => {
		it("should find exact string match", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $eq: "Alice Smith" } },
			});

			expect(firstNames(results)).toEqual(["Alice"]);
		});

		it("should find exact number match", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $eq: 30 } },
			});

			expect(firstNames(results)).toEqual(["Bob"]);
		});

		it("should find exact boolean match", async () => {
			const results = await datrix.findMany("user", {
				where: { isActive: { $eq: false } },
			});

			expect(firstNames(results)).toEqual(["Charlie", "Eve"]);
		});

		it("should support shorthand (implicit $eq)", async () => {
			const results = await datrix.findMany("user", {
				where: { name: "Alice Smith" },
			});

			expect(firstNames(results)).toEqual(["Alice"]);
		});
	});

	describe("$ne (not equals)", () => {
		it("should exclude exact match", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $ne: "Alice Smith" } },
			});

			expect(firstNames(results)).toEqual(["Bob", "Charlie", "Diana", "Eve"]);
		});

		it("should work with boolean", async () => {
			const results = await datrix.findMany("user", {
				where: { isActive: { $ne: true } },
			});

			expect(firstNames(results)).toEqual(["Charlie", "Eve"]);
		});
	});

	describe("$gt (greater than)", () => {
		it("should find values greater than", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $gt: 28 } },
			});

			expect(firstNames(results)).toEqual(["Bob", "Charlie"]);
		});
	});

	describe("$gte (greater than or equal)", () => {
		it("should find values greater than or equal", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $gte: 30 } },
			});

			expect(firstNames(results)).toEqual(["Bob", "Charlie"]);
		});
	});

	describe("$lt (less than)", () => {
		it("should find values less than", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $lt: 30 } },
			});

			expect(firstNames(results)).toEqual(["Alice", "Diana"]);
		});
	});

	describe("$lte (less than or equal)", () => {
		it("should find values less than or equal", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $lte: 28 } },
			});

			expect(firstNames(results)).toEqual(["Alice", "Diana"]);
		});
	});

	// ==========================================================================
	// Array Operators
	// ==========================================================================

	describe("$in (in array)", () => {
		it("should find values in array", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $in: [25, 30, 35] } },
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob", "Charlie"]);
		});

		it("should work with strings", async () => {
			const results = await datrix.findMany("category", {
				where: { slug: { $in: ["technology", "science"] } },
			});

			expect(firstNames(results)).toEqual(["Science", "Technology"]);
		});

		it("should return empty for non-matching values", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $in: [100, 200] } },
			});

			expect(firstNames(results)).toEqual([]);
		});
	});

	describe("$nin (not in array)", () => {
		it("should exclude values in array", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $nin: [25, 30] } },
			});

			expect(firstNames(results)).toEqual(["Charlie", "Diana", "Eve"]);
		});
	});

	// ==========================================================================
	// String Operators
	// ==========================================================================

	describe("$contains", () => {
		it("should find strings containing substring", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $contains: "Smith" } },
			});

			expect(firstNames(results)).toEqual(["Alice"]);
		});

		it("should be case-sensitive", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $contains: "smith" } },
			});

			expect(firstNames(results)).toEqual([]);
		});
	});

	describe("$notContains", () => {
		it("should exclude strings containing substring", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $notContains: "Smith" } },
			});

			expect(firstNames(results)).toEqual(["Bob", "Charlie", "Diana", "Eve"]);
		});
	});

	describe("$startsWith", () => {
		it("should find strings starting with prefix", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $startsWith: "Alice" } },
			});

			expect(firstNames(results)).toEqual(["Alice"]);
		});
	});

	describe("$endsWith", () => {
		it("should find strings ending with suffix", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $endsWith: "Johnson" } },
			});

			expect(firstNames(results)).toEqual(["Bob"]);
		});
	});

	describe("case of $startsWith and $endsWith", () => {
		it.each([
			["$startsWith", "Alice", 1],
			["$startsWith", "alice", 0],
			["$startsWith", "", 5],
			["$istartsWith", "aLICE", 1],
			["$istartsWith", "lice", 0],
			["$endsWith", "Johnson", 1],
			["$endsWith", "johnson", 0],
			["$iendsWith", "jOHNSON", 1],
			["$iendsWith", "johnso", 0],
		])("%s %j finds %i", async (operator, value, count) => {
			expect(
				await datrix.count("user", { name: { [operator]: value } } as never),
			).toBe(count);
		});

		it("takes wildcards literally and combines with other operators", async () => {
			const count = (name: object) => datrix.count("user", { name } as never);
			expect(await count({ $istartsWith: "%" })).toBe(0);
			expect(await count({ $iendsWith: "_rown" })).toBe(0);
			expect(await count({ $iendsWith: ".*" })).toBe(0);
			expect(
				await count({ $istartsWith: "CHARLIE", $iendsWith: "BROWN" }),
			).toBe(1);
			expect(await count({ $startsWith: "Charlie", $iendsWith: "BROWN" })).toBe(
				1,
			);
			expect(await count({ $istartsWith: "alice", $endsWith: "Brown" })).toBe(
				0,
			);
		});

		it("does not match before a final line break", async () => {
			const { id } = await datrix.create("category", {
				name: "Breaks",
				slug: "breaks",
				description: "last line\n",
			});
			for (const operator of ["$endsWith", "$iendsWith"]) {
				const count = (value: string) =>
					datrix.count("category", {
						description: { [operator]: value },
					} as never);
				expect(await count("line")).toBe(0);
				expect(await count("line\n")).toBe(1);
			}
			await datrix.delete("category", id);
		});

		it("rejects values other than text", async () => {
			await expect(
				datrix.count("user", { name: { $istartsWith: 5 } } as never),
			).rejects.toThrow(/Expected string/);
		});
	});

	describe("$like (pattern match)", () => {
		it("should support % wildcard", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $like: "%Brown" } },
			});

			expect(firstNames(results)).toEqual(["Charlie"]);
		});

		it("should support _ single char wildcard", async () => {
			const results = await datrix.findMany("user", {
				where: { email: { $like: "e__@test.com" } },
			});

			expect(firstNames(results)).toEqual(["Eve"]);
		});
	});

	describe("$ilike (case-insensitive pattern)", () => {
		it("should match case-insensitively", async () => {
			const results = await datrix.findMany("user", {
				where: { name: { $ilike: "%SMITH%" } },
			});

			expect(firstNames(results)).toEqual(["Alice"]);
		});
	});

	// ==========================================================================
	// Null Operators
	// ==========================================================================

	describe("$null", () => {
		it("should find null values", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $null: true } },
			});

			expect(firstNames(results)).toEqual(["Eve"]);
		});

		it("should find non-null values with $null: false", async () => {
			const results = await datrix.findMany("user", {
				where: { age: { $null: false } },
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob", "Charlie", "Diana"]);
		});
	});

	describe("$notNull", () => {
		it("should find non-null values", async () => {
			const results = await datrix.findMany("category", {
				where: { description: { $notNull: true } },
			});

			expect(firstNames(results)).toEqual(["Music", "Science", "Technology"]);
		});
	});

	// ==========================================================================
	// Logical Operators
	// ==========================================================================

	describe("$and", () => {
		it("should require all conditions", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$and: [{ age: { $gte: 25 } }, { age: { $lte: 30 } }],
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob", "Diana"]);
		});

		it("should work with multiple field conditions", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$and: [{ isActive: true }, { age: { $lt: 30 } }],
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Diana"]);
		});

		it("should support implicit $and (multiple fields)", async () => {
			const results = await datrix.findMany("user", {
				where: {
					isActive: true,
					age: { $gte: 28 },
				},
			});

			expect(firstNames(results)).toEqual(["Bob", "Diana"]);
		});
	});

	describe("$or", () => {
		it("should match any condition", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$or: [{ age: 25 }, { age: 35 }],
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Charlie"]);
		});

		it("should work with different fields", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$or: [
						{ name: { $startsWith: "Alice" } },
						{ name: { $startsWith: "Bob" } },
					],
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob"]);
		});
	});

	describe("$not", () => {
		it("should negate condition", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$not: { isActive: true },
				},
			});

			expect(firstNames(results)).toEqual(["Charlie", "Eve"]);
		});

		it("should negate complex condition", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$not: { age: { $in: [25, 30] } },
				},
			});

			expect(firstNames(results)).toEqual(["Charlie", "Diana", "Eve"]);
		});
	});

	// ==========================================================================
	// Complex Combinations
	// ==========================================================================

	describe("Complex Combinations", () => {
		it("should handle nested $and/$or", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$or: [
						{
							$and: [{ age: { $gte: 30 } }, { isActive: true }],
						},
						{
							$and: [{ age: { $lt: 26 } }, { isActive: true }],
						},
					],
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob"]);
		});

		it("should combine operators on same field", async () => {
			const results = await datrix.findMany("user", {
				where: {
					age: { $gte: 25, $lte: 30 },
				},
			});

			expect(firstNames(results)).toEqual(["Alice", "Bob", "Diana"]);
		});
	});

	// ==========================================================================
	// Error Cases
	// ==========================================================================

	describe("Error Cases", () => {
		it("should throw error for invalid operator", async () => {
			for (const name of [{ $invalid: "test" }, { $eq: "x", $invalid: 1 }]) {
				await expect(
					datrix.findMany("user", {
						where: { name } as Record<string, unknown>,
					}),
				).rejects.toMatchObject({ code: "INVALID_OPERATOR" });
			}
		});

		it("should throw error for invalid field", async () => {
			await expect(
				datrix.findMany("user", {
					where: { nonExistent: "value" },
				}),
			).rejects.toMatchObject({ code: "INVALID_FIELD" });
		});
	});
});
