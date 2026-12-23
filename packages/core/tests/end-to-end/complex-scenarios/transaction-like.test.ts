/**
 * Transaction-Like Behavior Tests
 *
 * Tests for multi-step operations that should behave atomically
 *
 * Covers:
 * - Update with relations
 * - Bulk operations atomicity
 * - Error recovery
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	invalid,
	expectRefused,
	getMissingId,
} from "../setup";
import { DatrixEntry } from "@datrix/core";

describe("Transaction-Like Behavior", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("transaction_like");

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
	// Create with Relations Atomicity
	// ==========================================================================

	// ==========================================================================
	// Bulk Operations Atomicity
	// ==========================================================================

	describe("Bulk Operations Atomicity", () => {
		it("should rollback all if one create fails validation", async () => {
			const beforeCount = await datrix.count("user");

			// One invalid item in batch
			await expectRefused(
				datrix,
				() =>
					datrix.createMany("user", [
						{ email: "bulk-tx-1@test.com", name: "Bulk TX 1" },
						{ email: "bulk-tx-2@test.com", name: "Bulk TX 2" },
						{ email: "bulk-tx-3@test.com" }, // Missing name - might pass depending on schema
					]),
				invalid(["name", "REQUIRED"]),
			);

			// None should have been created
			const afterCount = await datrix.count("user");
			expect(afterCount).toBe(beforeCount);
		});

		it("should rollback all if unique constraint fails", async () => {
			// Create first user
			await datrix.create("user", {
				email: "unique-tx@test.com",
				name: "Unique TX User",
			});

			const beforeCount = await datrix.count("user");

			// Try batch with duplicate email
			await expectRefused(
				datrix,
				() =>
					datrix.createMany("user", [
						{ email: "bulk-unique-1@test.com", name: "Bulk 1" },
						{ email: "unique-tx@test.com", name: "Duplicate" }, // Duplicate
						{ email: "bulk-unique-2@test.com", name: "Bulk 2" },
					]),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);

			// None of the new ones should have been created
			const afterCount = await datrix.count("user");
			expect(afterCount).toBe(beforeCount);
		});
	});

	// ==========================================================================
	// Update with Relations Atomicity
	// ==========================================================================

	describe("Update with Relations Atomicity", () => {
		it("should rollback update if relation connect fails", async () => {
			const user = await datrix.create("user", {
				email: "update-tx@test.com",
				name: "Update TX User",
			});

			const originalName = user["name"];

			// Try to update with invalid role
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", user.id, {
						name: "Updated Name",
						roles: { connect: [getMissingId()] },
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);

			// Verify user name was not changed
			const fetched = await datrix.findById("user", user.id);
			expect(fetched!["name"]).toBe(originalName);
		});

		it("should rollback update if validation fails", async () => {
			const user = await datrix.create("user", {
				email: "update-val-tx@test.com",
				name: "Update Val TX",
				age: 30,
			});

			// Try to update with invalid age
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", user.id, {
						name: "New Name",
						age: -10, // Invalid
					}),
				invalid(["age", "MIN_VALUE"]),
			);

			// Verify nothing changed
			const fetched = await datrix.findById<
				DatrixEntry & { age: number; name: string }
			>("user", user.id);
			expect(fetched!.name).toBe("Update Val TX");
			expect(fetched!.age).toBe(30);
		});
	});

	// ==========================================================================
	// Data Consistency
	// ==========================================================================

	// ==========================================================================
	// Recovery After Failure
	// ==========================================================================

	describe("Recovery After Failure", () => {
		it("should allow retry after failed create", async () => {
			// First attempt fails
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "retry@test.com",
						name: "Retry User",
						organization: getMissingId(),
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);

			// Create valid organization
			const org = await datrix.create("organization", {
				name: "Retry Org",
				country: "USA",
			});

			// Retry should succeed
			const user = await datrix.create("user", {
				email: "retry@test.com",
				name: "Retry User",
				organization: org.id,
			});

			expect(
				await datrix.findOne(
					"user",
					{ email: "retry@test.com" },
					{ populate: { organization: true } },
				),
			).toMatchObject({ id: user.id, organization: { name: "Retry Org" } });
		});

		it("should allow operations after bulk failure", async () => {
			// Failed bulk create
			await expectRefused(
				datrix,
				() =>
					datrix.createMany("department", [
						{ name: "Recovery Dept 1", code: "RD1" }, // Invalid code
					]),
				invalid(["code", "PATTERN"]),
			);

			// Should be able to create valid records after
			const org = await datrix.create("organization", {
				name: "Recovery Org",
				country: "USA",
			});

			const dept = await datrix.create("department", {
				name: "Recovery Dept",
				code: "RDPT",
				organization: org.id,
			});

			expect(await datrix.findMany("department")).toEqual([dept]);
		});
	});

	// ==========================================================================
	// Complex Multi-Step Operations
	// ==========================================================================

	describe("Complex Multi-Step Operations", () => {
		it("should handle create user -> create posts -> create comments flow", async () => {
			// Step 1: Create user
			const user = await datrix.create("user", {
				email: "flow@test.com",
				name: "Flow User",
			});

			// Step 2: Create category
			const category = await datrix.create("category", {
				name: "Flow Category",
				slug: "flow-category",
			});

			// Step 3: Create post
			const post = await datrix.create("post", {
				title: "Flow Post",
				content: "Flow content",
				slug: "flow-post",
				author: user.id,
				category: category.id,
			});

			// Step 4: Create comment
			const comment = await datrix.create("comment", {
				content: "Flow comment",
				post: post.id,
				author: user.id,
			});

			// Verify entire chain
			const fetchedComment = await datrix.findById<
				DatrixEntry & {
					author: DatrixEntry & { name: string };
					post: DatrixEntry & {
						title: string;
						author: DatrixEntry & { name: string };
						category: DatrixEntry & { name: string };
					};
				}
			>("comment", comment.id, {
				populate: {
					author: { select: "*" },
					post: {
						select: "*",
						populate: {
							author: { select: "*" },
							category: { select: "*" },
						},
					},
				},
			});

			expect(fetchedComment).not.toBeNull();
			expect((fetchedComment!.author as { name: string }).name).toBe(
				"Flow User",
			);

			const postData = fetchedComment!.post;
			expect(postData.title).toBe("Flow Post");
			expect(postData.author.name).toBe("Flow User");
			expect(postData.category.name).toBe("Flow Category");
		});
	});
});
