/**
 * Edge Cases Tests
 *
 * Tests for unusual scenarios and boundary conditions
 *
 * Covers:
 * - Empty values (null, undefined, empty string, empty array)
 * - Boundary values (min/max numbers, long strings)
 * - Special characters in data
 * - Unicode and emoji handling
 * - JSON field edge cases
 * - Date edge cases
 * - Concurrent operations
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	anyOrder,
	inOrder,
} from "../setup";

const QUERIED = [
	{ email: "a@query.com", name: "Young", age: 20, isActive: true },
	{ email: "b@query.com", name: "Old", age: 40, isActive: true },
	{ email: "c@query.com", name: "Oldest", age: 41, isActive: true },
	{ email: "d@query.com", name: "Young inactive", age: 20, isActive: false },
	{ email: "e@query.com", name: "Old inactive", age: 40, isActive: false },
	{ email: "f@query.com", name: "No age", isActive: true },
];

describe("Edge Cases", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("edge_cases");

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
	// Empty Values
	// ==========================================================================

	describe("Empty Values", () => {
		it("should handle empty string in string field", async () => {
			const user = await datrix.create("user", {
				email: "empty-name@test.com",
				name: "Empty Name",
				lastName: "",
			});

			expect(user["lastName"]).toBe("");
		});

		it("should handle null in optional field", async () => {
			const user = await datrix.create("user", {
				email: "null-age@test.com",
				name: "Null Age",
				age: null,
			});

			expect(user["age"]).toBeNull();
		});

		it("should handle empty object in JSON field", async () => {
			const user = await datrix.create("user", {
				email: "empty-meta@test.com",
				name: "Empty Meta",
				metadata: {},
			});

			expect(user["metadata"]).toEqual({});
		});

		it("should handle empty array in JSON field", async () => {
			const user = await datrix.create("user", {
				email: "array-meta@test.com",
				name: "Array Meta",
				metadata: [],
			});

			expect(user["metadata"]).toEqual([]);
		});

		it("should handle null in JSON field", async () => {
			const user = await datrix.create("user", {
				email: "null-meta@test.com",
				name: "Null Meta",
				metadata: null,
			});

			expect(user["metadata"]).toBeNull();
		});
	});

	// ==========================================================================
	// Boundary Values
	// ==========================================================================

	describe("Boundary Values", () => {
		it("should handle age at minimum (0)", async () => {
			const user = await datrix.create("user", {
				email: "min-age@test.com",
				name: "Min Age",
				age: 0,
			});

			expect(user["age"]).toBe(0);
		});

		it("should handle age at maximum (150)", async () => {
			const user = await datrix.create("user", {
				email: "max-age@test.com",
				name: "Max Age",
				age: 150,
			});

			expect(user["age"]).toBe(150);
		});

		it("should handle very long valid string", async () => {
			const longName = "A".repeat(200); // Within maxLength
			const user = await datrix.create("user", {
				email: "long-name@test.com",
				name: "Long Name",
				lastName: longName,
			});

			expect(user["lastName"]).toBe(longName);
		});

		it("should handle large budget number", async () => {
			const org = await datrix.create("organization", {
				name: "Big Budget Org",
				country: "USA",
			});

			const dept = await datrix.create("department", {
				name: "Big Budget Dept",
				code: "BBD",
				budget: 999999999,
				organization: org.id,
			});

			expect(dept["budget"]).toBe(999999999);
		});

		it("should handle decimal numbers", async () => {
			const org = await datrix.create("organization", {
				name: "Decimal Org",
				country: "USA",
			});

			const dept = await datrix.create("department", {
				name: "Decimal Dept",
				code: "DEC",
				budget: 12345.67,
				organization: org.id,
			});

			expect(dept["budget"]).toBeCloseTo(12345.67);
		});
	});

	// ==========================================================================
	// Special Characters
	// ==========================================================================

	describe("Special Characters", () => {
		it("should handle quotes in string fields", async () => {
			const user = await datrix.create("user", {
				email: "quotes@test.com",
				name: 'User "with" quotes',
			});

			expect(user["name"]).toBe('User "with" quotes');
		});

		it("should handle single quotes", async () => {
			const user = await datrix.create("user", {
				email: "single-quotes@test.com",
				name: "User's name",
			});

			expect(user["name"]).toBe("User's name");
		});

		it("should handle backslashes", async () => {
			const user = await datrix.create("user", {
				email: "backslash@test.com",
				name: "User\\with\\backslash",
			});

			expect(user["name"]).toBe("User\\with\\backslash");
		});

		it("should handle newlines in string", async () => {
			const post = await datrix.create("post", {
				title: "Post with newlines",
				content: "Line 1\nLine 2\nLine 3",
				slug: "post-newlines",
				author: (
					await datrix.create("user", { email: "newline@test.com", name: "NL" })
				).id,
			});

			expect(post["content"]).toBe("Line 1\nLine 2\nLine 3");
		});

		it("should handle SQL injection attempt in data", async () => {
			const before = await datrix.count("user");
			const user = await datrix.create("user", {
				email: "injection@test.com",
				name: "'; DROP TABLE users; --",
			});

			// Stored as-is, not executed
			expect(await datrix.findById("user", user.id)).toMatchObject({
				name: "'; DROP TABLE users; --",
			});
			expect(await datrix.count("user")).toBe(before + 1);
		});
	});

	// ==========================================================================
	// Unicode and Emoji
	// ==========================================================================

	describe("Unicode and Emoji", () => {
		it("should handle unicode characters", async () => {
			const user = await datrix.create("user", {
				email: "unicode@test.com",
				name: "用户名称", // Chinese characters
			});

			expect(user["name"]).toBe("用户名称");
		});

		it("should handle mixed unicode", async () => {
			const user = await datrix.create("user", {
				email: "mixed-unicode@test.com",
				name: "Пользователь User ユーザー",
			});

			expect(user["name"]).toBe("Пользователь User ユーザー");
		});

		it("should handle emoji in string field", async () => {
			const user = await datrix.create("user", {
				email: "emoji@test.com",
				name: "User 👋 Hello 🌍",
			});

			expect(user["name"]).toBe("User 👋 Hello 🌍");
		});

		it("should handle emoji in search", async () => {
			await datrix.create("user", {
				email: "emoji-search@test.com",
				name: "Emoji 🔥 User",
			});

			const found = await datrix.findMany("user", {
				where: { name: { $like: "%🔥%" } },
			});

			expect(inOrder(found, "email")).toEqual(["emoji-search@test.com"]);
		});
	});

	// ==========================================================================
	// JSON Field Edge Cases
	// ==========================================================================

	describe("JSON Field Edge Cases", () => {
		it("should handle nested JSON object", async () => {
			const user = await datrix.create("user", {
				email: "nested-json@test.com",
				name: "Nested JSON",
				metadata: {
					level1: {
						level2: {
							level3: {
								value: "deep",
							},
						},
					},
				},
			});

			expect(user["metadata"]).toEqual({
				level1: { level2: { level3: { value: "deep" } } },
			});
		});

		it("should handle JSON with array of objects", async () => {
			const user = await datrix.create("user", {
				email: "json-array@test.com",
				name: "JSON Array",
				metadata: {
					items: [
						{ id: 1, name: "Item 1" },
						{ id: 2, name: "Item 2" },
					],
				},
			});

			expect(user["metadata"]).toEqual({
				items: [
					{ id: 1, name: "Item 1" },
					{ id: 2, name: "Item 2" },
				],
			});
		});

		it("should handle JSON with special values", async () => {
			const user = await datrix.create("user", {
				email: "json-special@test.com",
				name: "JSON Special",
				metadata: {
					nullValue: null,
					boolTrue: true,
					boolFalse: false,
					number: 42,
					float: 3.14,
					string: "text",
				},
			});

			expect(user["metadata"]).toEqual({
				nullValue: null,
				boolTrue: true,
				boolFalse: false,
				number: 42,
				float: 3.14,
				string: "text",
			});
		});
	});

	// ==========================================================================
	// Date Edge Cases
	// ==========================================================================

	describe("Date Edge Cases", () => {
		it("should handle createdAt/updatedAt automatically", async () => {
			const start = Date.now();
			const user = await datrix.create("user", {
				email: "dates@test.com",
				name: "Date User",
			});
			const end = Date.now();

			expect(user.createdAt).toBeInstanceOf(Date);
			expect(user.createdAt.getTime()).toBeGreaterThanOrEqual(start);
			expect(user.createdAt.getTime()).toBeLessThanOrEqual(end);
			expect(user.updatedAt).toEqual(user.createdAt);
		});

		it("should update updatedAt on modification", async () => {
			const user = await datrix.create("user", {
				email: "update-date@test.com",
				name: "Update Date User",
			});

			const originalUpdatedAt = new Date(user.updatedAt).getTime();

			// Wait a bit
			await new Promise((r) => setTimeout(r, 50));

			const updated = await datrix.update("user", user.id, {
				name: "Updated Name",
			});

			const newUpdatedAt = new Date(updated.updatedAt).getTime();
			expect(newUpdatedAt).toBeGreaterThan(originalUpdatedAt);
		});
	});

	// ==========================================================================
	// Concurrent Operations
	// ==========================================================================

	describe("Concurrent Operations", () => {
		it("should handle concurrent creates", async () => {
			const promises = Array.from({ length: 10 }, (_, i) =>
				datrix.create("user", {
					email: `concurrent-create-${i}@test.com`,
					name: `Concurrent User ${i}`,
				}),
			);

			const results = await Promise.all(promises);

			expect(inOrder(results)).toEqual(
				Array.from({ length: 10 }, (_, i) => `Concurrent User ${i}`),
			);
			expect(new Set(results.map((r) => r.id)).size).toBe(10);
			expect(
				await datrix.count("user", { email: { $like: "concurrent-create-%" } }),
			).toBe(10);
		});

		it("should handle concurrent reads", async () => {
			const user = await datrix.create("user", {
				email: "concurrent-read@test.com",
				name: "Concurrent Read User",
			});

			const promises = Array.from({ length: 10 }, () =>
				datrix.findById("user", user.id),
			);

			const results = await Promise.all(promises);

			expect(results).toEqual(Array(10).fill(user));
		});

		it("should handle concurrent updates to different records", async () => {
			const users = await datrix.createMany("user", [
				{ email: "concurrent-update-1@test.com", name: "CU 1" },
				{ email: "concurrent-update-2@test.com", name: "CU 2" },
				{ email: "concurrent-update-3@test.com", name: "CU 3" },
			]);

			const promises = users.map((u, i) =>
				datrix.update("user", u.id, { name: `Updated CU ${i}` }),
			);

			const results = await Promise.all(promises);

			const names = ["Updated CU 0", "Updated CU 1", "Updated CU 2"];
			expect(inOrder(results)).toEqual(names);
			expect(
				inOrder(
					await datrix.findMany("user", {
						where: { email: { $like: "concurrent-update-%" } },
						orderBy: { email: "asc" },
					}),
				),
			).toEqual(names);
		});
	});

	// ==========================================================================
	// Query Edge Cases
	// ==========================================================================

	describe("Query Edge Cases", () => {
		it("should handle query with many conditions", async () => {
			await datrix.createMany("user", QUERIED);
			const users = await datrix.findMany("user", {
				where: {
					$and: [
						{ isActive: true },
						{ age: { $gte: 10 } },
						{ age: { $lte: 40 } },
						{ email: { $like: "%@query.com" } },
						{ name: { $ne: "Old" } },
					],
				},
			});

			expect(anyOrder(users)).toEqual(["Young"]);
		});

		it("should handle deeply nested $or/$and", async () => {
			const users = await datrix.findMany("user", {
				where: {
					$and: [
						{ email: { $like: "%@query.com" } },
						{
							$or: [
								{ $and: [{ isActive: true }, { age: { $gte: 30 } }] },
								{ $and: [{ isActive: false }, { age: { $lt: 30 } }] },
							],
						},
					],
				},
			});

			expect(anyOrder(users)).toEqual(["Old", "Oldest", "Young inactive"]);
		});

		it("should handle empty $in array", async () => {
			const users = await datrix.findMany("user", {
				where: { id: { $in: [] } },
			});

			expect(users).toHaveLength(0);
		});

		it("should handle $in with single value", async () => {
			const user = await datrix.create("user", {
				email: "single-in@test.com",
				name: "Single In",
			});

			const found = await datrix.findMany("user", {
				where: { id: { $in: [user.id] } },
			});

			expect(found).toEqual([user]);
		});
	});
});
