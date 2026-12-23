/**
 * Update Validation Tests
 *
 * Tests for validation errors during update operations
 *
 * Covers:
 * - Type validation on update
 * - String constraints on update
 * - Number constraints on update
 * - Unique constraint on update
 * - Relation validation on update
 * - Partial update validation
 * - Record not found errors
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	getMissingId,
	invalid,
	expectRefused,
} from "../setup";

const MISSING_ID = getMissingId();

describe("Update Validation", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("update_validation");

	let userId: number;
	let orgId: number;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Create test data
		const org = await datrix.create("organization", {
			name: "Update Validation Org",
			country: "USA",
		});
		orgId = org.id;

		const user = await datrix.create("user", {
			email: "update-val@test.com",
			name: "Update Validation User",
			age: 30,
			organization: orgId,
		});
		userId = user.id;
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// Type Validation
	// ==========================================================================

	describe("Type Validation", () => {
		it("should fail when updating string field with number", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						name: 12345 as unknown as string,
					}),
				invalid(["name", "TYPE_MISMATCH"]),
			);
		});

		it("should fail when updating number field with invalid string", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						age: "invalid" as unknown as number,
					}),
				invalid(["age", "TYPE_MISMATCH"]),
			);
		});

		it("should fail when updating boolean field with string", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						isActive: "true" as unknown as boolean,
					}),
				invalid(["isActive", "TYPE_MISMATCH"]),
			);
		});
	});

	// ==========================================================================
	// String Constraints
	// ==========================================================================

	describe("String Constraints", () => {
		it("should fail when updating with string exceeding maxLength", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						name: "a".repeat(300),
					}),
				invalid(["name", "MAX_LENGTH"]),
			);
		});

		it("should fail when updating with string below minLength", async () => {
			const dept = await datrix.create("department", {
				name: "Test Dept",
				code: "TEST",
			});

			await expectRefused(
				datrix,
				() =>
					datrix.update("department", dept.id, {
						code: "A", // Too short for pattern
					}),
				invalid(["code", "PATTERN"]),
			);
		});

		it("should fail when updating with invalid pattern", async () => {
			const dept = await datrix.create("department", {
				name: "Pattern Dept",
				code: "PTRN",
			});

			await expectRefused(
				datrix,
				() =>
					datrix.update("department", dept.id, {
						code: "invalid123", // Doesn't match ^[A-Z]{2,10}$
					}),
				invalid(["code", "PATTERN"]),
			);
		});
	});

	// ==========================================================================
	// Number Constraints
	// ==========================================================================

	describe("Number Constraints", () => {
		it("should fail when updating with number below min", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						age: -10,
					}),
				invalid(["age", "MIN_VALUE"]),
			);
		});

		it("should fail when updating with number above max", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						age: 200,
					}),
				invalid(["age", "MAX_VALUE"]),
			);
		});

		it("should accept updating to null for optional number", async () => {
			const updated = await datrix.update("user", userId, {
				age: null,
			});

			expect(updated.age).toBeNull();
		});

		it("should accept updating to boundary value", async () => {
			const updated = await datrix.update("user", userId, {
				age: 0,
			});

			expect(updated.age).toBe(0);
		});
	});

	// ==========================================================================
	// Unique Constraint
	// ==========================================================================

	describe("Unique Constraint", () => {
		it("should fail when updating to duplicate unique value", async () => {
			// Create another user
			await datrix.create("user", {
				email: "existing@test.com",
				name: "Existing User",
			});

			// Try to update to same email
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						email: "existing@test.com",
					}),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});

		it("should allow updating same record with same unique value", async () => {
			// This should not fail - updating to same value
			const updated = await datrix.update("user", userId, {
				email: "update-val@test.com", // Same email
				name: "Updated Name",
			});

			expect(updated.name).toBe("Updated Name");
		});

		it("should fail on unique index violation", async () => {
			await datrix.create("category", {
				name: "Existing Cat",
				slug: "existing-cat",
			});

			const newCat = await datrix.create("category", {
				name: "New Cat",
				slug: "new-cat",
			});

			await expectRefused(
				datrix,
				() =>
					datrix.update("category", newCat.id, {
						slug: "existing-cat",
					}),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Relation Validation
	// ==========================================================================

	describe("Relation Validation", () => {
		it("should fail when updating belongsTo to non-existent", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						organization: MISSING_ID,
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);
		});

		it("should fail when connecting manyToMany to non-existent", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						roles: { connect: [MISSING_ID] },
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Record Not Found
	// ==========================================================================

	describe("Record Not Found", () => {
		it("should fail when updating non-existent record", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", MISSING_ID, {
						name: "Ghost",
					}),
				"RECORD_NOT_FOUND",
			);
		});

		it("should include record id in error", async () => {
			await expect(
				datrix.update("user", MISSING_ID, { name: "Ghost" }),
			).rejects.toMatchObject({
				operation: "update",
				message: expect.stringContaining(String(MISSING_ID)),
			});
		});
	});

	// ==========================================================================
	// Partial Update Validation
	// ==========================================================================

	describe("Partial Update Validation", () => {
		it("should allow partial update without required fields", async () => {
			const updated = await datrix.update("user", userId, {
				name: "Partial Update",
			});

			expect(updated).toMatchObject({
				name: "Partial Update",
				email: "update-val@test.com",
			});
		});

		it("should validate only fields being updated", async () => {
			// Valid partial update
			const updated = await datrix.update("user", userId, {
				age: 35,
			});

			expect(updated.age).toBe(35);
		});

		it("should not allow setting required field to null", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.update("user", userId, {
						email: null as unknown as string,
					}),
				invalid(["email", "REQUIRED"]),
			);
		});
	});

	// ==========================================================================
	// UpdateMany Validation
	// ==========================================================================

	describe("UpdateMany Validation", () => {
		it("should validate data for all matching records", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.updateMany(
						"user",
						{ isActive: true },
						{ age: -10 }, // Invalid
					),
				invalid(["age", "MIN_VALUE"]),
			);
		});

		it("should fail on unique violation in updateMany", async () => {
			// Create users with different emails
			await datrix.create("user", {
				email: "target-email@test.com",
				name: "Target",
			});

			const source = await datrix.create("user", {
				email: "source-email@test.com",
				name: "Source",
			});

			// Try to update source to target's email
			await expectRefused(
				datrix,
				() =>
					datrix.updateMany(
						"user",
						{ id: source.id },
						{ email: "target-email@test.com" },
					),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Error Message Quality
	// ==========================================================================
});
