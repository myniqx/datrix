/**
 * Delete Validation Tests
 *
 * Tests for validation and error cases during delete operations
 *
 * Covers:
 * - Record not found errors
 * - Invalid where clause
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

describe("Delete Validation", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("delete_validation");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Create test data
		const org = await datrix.create("organization", {
			name: "Delete Validation Org",
			country: "USA",
		});

		await datrix.create("user", {
			email: "delete-val@test.com",
			name: "Delete Validation User",
			organization: org.id,
		});
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// Record Not Found
	// ==========================================================================

	describe("Record Not Found", () => {
		it("should fail when deleting non-existent record by id", async () => {
			await expectRefused(
				datrix,
				() => datrix.delete("user", MISSING_ID),
				"RECORD_NOT_FOUND",
			);
		});

		it("should include operation, model and id in the error", async () => {
			await expect(datrix.delete("user", MISSING_ID)).rejects.toMatchObject({
				operation: "delete",
				message: `user record with id ${MISSING_ID} not found`,
			});
		});
	});

	// ==========================================================================
	// DeleteMany Behavior
	// ==========================================================================

	describe("DeleteMany Behavior", () => {
		it("should return empty array for no matches (not throw)", async () => {
			const deleted = await datrix.deleteMany("user", { age: 99999 });

			expect(deleted).toHaveLength(0);
		});

		it("should handle empty where clause", async () => {
			await datrix.createMany("tag", [
				{ name: "TempTag1", color: "#111111" },
				{ name: "TempTag2", color: "#222222" },
			]);

			const deleted = await datrix.deleteMany("tag", {});

			expect(anyOrder(deleted)).toEqual(["TempTag1", "TempTag2"]);
			expect(await datrix.count("tag")).toBe(0);
		});
	});

	// ==========================================================================
	// Invalid Where Clause
	// ==========================================================================

	describe("Invalid Where Clause", () => {
		it("should fail for invalid field in where", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.deleteMany("user", {
						nonExistentField: "value",
					}),
				"INVALID_FIELD",
			);
		});

		it("should fail for invalid operator in where", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.deleteMany("user", {
						age: { $invalidOp: 10 },
					}),
				"INVALID_OPERATOR",
			);
		});

		it("should fail for invalid relation in where", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.deleteMany("user", {
						nonExistentRelation: { id: 1 },
					}),
				"INVALID_FIELD",
			);
		});
	});

	// ==========================================================================
	// Cascade Behavior
	// ==========================================================================

	// ==========================================================================
	// Transaction Behavior
	// ==========================================================================

	// ==========================================================================
	// Error Message Quality
	// ==========================================================================

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle deleting already deleted record", async () => {
			const user = await datrix.create("user", {
				email: "double-delete@test.com",
				name: "Double Delete",
			});

			// First delete
			await datrix.delete("user", user.id);

			// Second delete should fail
			await expectRefused(
				datrix,
				() => datrix.delete("user", user.id),
				"RECORD_NOT_FOUND",
			);
		});

		it("should handle concurrent delete attempts", async () => {
			const users = await datrix.createMany("user", [
				{ email: "concurrent1@test.com", name: "Concurrent 1" },
				{ email: "concurrent2@test.com", name: "Concurrent 2" },
				{ email: "concurrent3@test.com", name: "Concurrent 3" },
			]);

			// Concurrent deletes (should all succeed or gracefully handle)
			const deleted = await Promise.all(
				users.map((user) => datrix.delete("user", user.id)),
			);

			expect(deleted).toEqual(users);
			expect(
				await datrix.count("user", { email: { $like: "concurrent%" } }),
			).toBe(0);
		});
	});
});
