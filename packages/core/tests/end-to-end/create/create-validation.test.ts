/**
 * Create Validation Tests
 *
 * Tests for validation errors during create operations
 *
 * Covers:
 * - Required field validation
 * - Type validation
 * - String constraints (minLength, maxLength, pattern)
 * - Number constraints (min, max)
 * - Unique constraint violation
 * - Enum validation
 * - Relation validation (non-existent target)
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

describe("Create Validation", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("create_validation");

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
	// Required Field Validation
	// ==========================================================================

	describe("Required Field Validation", () => {
		it("should fail when required field is missing", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						name: "Test User",
						// email is required but missing
					}),
				invalid(["email", "REQUIRED"]),
			);
		});

		it("should fail when required field is null", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: null as unknown as string,
						name: "Test User",
					}),
				invalid(["email", "REQUIRED"]),
			);
		});

		it("should fail when required field is undefined", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: undefined as unknown as string,
						name: "Test User",
					}),
				invalid(["email", "REQUIRED"]),
			);
		});

		it("should fail when required field with minLength receives empty string", async () => {
			// name has minLength: 2, so empty string should fail validation
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "empty-name@test.com",
						name: "",
					}),
				invalid(["name", "MIN_LENGTH"]),
			);
		});

		it("should accept empty string for required field without minLength", async () => {
			// organization.country is required but has no minLength constraint
			// Empty string is a valid value (not missing)
			const org = await datrix.create("organization", {
				name: "Empty Country Org",
				country: "",
			});

			expect(org.country).toBe("");
		});
	});

	// ==========================================================================
	// Type Validation
	// ==========================================================================

	describe("Type Validation", () => {
		it("should fail when string field receives number", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "type@test.com",
						name: 12345 as unknown as string,
					}),
				invalid(["name", "TYPE_MISMATCH"]),
			);
		});

		it("should fail when number field receives string", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "type@test.com",
						name: "Test",
						age: "twenty" as unknown as number,
					}),
				invalid(["age", "TYPE_MISMATCH"]),
			);
		});

		it("should fail when boolean field receives string", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "type@test.com",
						name: "Test",
						isActive: "yes" as unknown as boolean,
					}),
				invalid(["isActive", "TYPE_MISMATCH"]),
			);
		});

		it("should fail when number field receives numeric string", async () => {
			// Datrix does NOT coerce "25" to 25 - strict type validation
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "coerce@test.com",
						name: "Coerce Test",
						age: "25" as unknown as number,
					}),
				invalid(["age", "TYPE_MISMATCH"]),
			);
		});
	});

	// ==========================================================================
	// String Constraints
	// ==========================================================================

	describe("String Constraints", () => {
		it("should fail when string exceeds maxLength", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "maxlen@test.com",
						name: "a".repeat(300), // Assuming maxLength is less
					}),
				invalid(["name", "MAX_LENGTH"]),
			);
		});

		it("should fail when string is below minLength", async () => {
			// Department code has minLength (pattern ^[A-Z]{2,10}$)
			await expectRefused(
				datrix,
				() =>
					datrix.create("department", {
						name: "Test Dept",
						code: "A", // Too short
					}),
				invalid(["code", "PATTERN"]),
			);
		});

		it("should fail when string doesn't match pattern", async () => {
			// Department code pattern: ^[A-Z]{2,10}$
			await expectRefused(
				datrix,
				() =>
					datrix.create("department", {
						name: "Test Dept",
						code: "abc123", // Lowercase and numbers not allowed
					}),
				invalid(["code", "PATTERN"]),
			);
		});

		it("should pass when string matches pattern", async () => {
			const dept = await datrix.create("department", {
				name: "Valid Dept",
				code: "VALID",
			});

			expect(dept.code).toBe("VALID");
		});
	});

	// ==========================================================================
	// Number Constraints
	// ==========================================================================

	describe("Number Constraints", () => {
		it("should fail when number is below min", async () => {
			// Assuming age has min: 0
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "min@test.com",
						name: "Min Test",
						age: -5,
					}),
				invalid(["age", "MIN_VALUE"]),
			);
		});

		it("should fail when number exceeds max", async () => {
			// Assuming age has max: 150
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "max@test.com",
						name: "Max Test",
						age: 200,
					}),
				invalid(["age", "MAX_VALUE"]),
			);
		});

		it("should accept number at boundary", async () => {
			const user = await datrix.create("user", {
				email: "boundary@test.com",
				name: "Boundary Test",
				age: 0,
			});

			expect(user.age).toBe(0);
		});

		it("should accept null for optional number field", async () => {
			const user = await datrix.create("user", {
				email: "null-age@test.com",
				name: "Null Age Test",
				age: null,
			});

			expect(user.age).toBeNull();
		});
	});

	// ==========================================================================
	// Unique Constraint
	// ==========================================================================

	describe("Unique Constraint", () => {
		it("should fail when unique field has duplicate value", async () => {
			// Create first user
			await datrix.create("user", {
				email: "unique@test.com",
				name: "First User",
			});

			// Try to create second user with same email
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "unique@test.com",
						name: "Second User",
					}),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});

		it("should allow same value in different models", async () => {
			// Unique constraint is per-table
			const org = await datrix.create("organization", {
				name: "Unique Name",
				country: "USA",
			});

			// Same name in different model should work
			const dept = await datrix.create("department", {
				name: "Unique Name",
				code: "UNQ",
			});

			expect(org.name).toBe("Unique Name");
			expect(dept.name).toBe("Unique Name");
		});

		it("should fail on unique index violation", async () => {
			// Create category with unique slug
			await datrix.create("category", {
				name: "First Category",
				slug: "unique-slug",
			});

			// Try to create another with same slug
			await expectRefused(
				datrix,
				() =>
					datrix.create("category", {
						name: "Second Category",
						slug: "unique-slug",
					}),
				"ADAPTER_UNIQUE_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Relation Validation
	// ==========================================================================

	describe("Relation Validation", () => {
		it("should fail when connecting to non-existent record", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("user", {
						email: "bad-org@test.com",
						name: "Bad Org User",
						organization: getMissingId(),
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);
		});

		it("should fail when manyToMany connects to non-existent", async () => {
			const user = await datrix.create("user", {
				email: "m2m-test@test.com",
				name: "M2M Test User",
			});

			await expectRefused(
				datrix,
				() =>
					datrix.update("user", user.id, {
						roles: { connect: [getMissingId()] },
					}),
				"ADAPTER_FOREIGN_KEY_CONSTRAINT",
			);
		});
	});

	// ==========================================================================
	// Bulk Create Validation
	// ==========================================================================

	describe("Bulk Create Validation", () => {
		it("should fail entire batch if one item is invalid", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.createMany("user", [
						{ email: "bulk1@test.com", name: "Bulk 1" },
						{ email: "bulk2@test.com", name: "Bulk 2" },
						{ email: "bulk3@test.com" } as never, // Missing name
					]),
				invalid(["name", "REQUIRED"]),
			);
		});

		it("should validate each item in batch", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.createMany("department", [
						{ name: "Dept 1", code: "AAA" },
						{ name: "Dept 2", code: "invalid" }, // Invalid pattern
						{ name: "Dept 3", code: "CCC" },
					]),
				invalid(["code", "PATTERN"]),
			);
		});
	});

	// ==========================================================================
	// Error Message Quality
	// ==========================================================================

	it("should tell every problem of a record, in the message as well", async () => {
		await expectRefused(
			datrix,
			() => datrix.create("department", { code: "bad", budget: -1 } as never),
			{
				...invalid(
					["name", "REQUIRED"],
					["code", "PATTERN"],
					["budget", "MIN_VALUE"],
				),
				message: expect.stringMatching(/name.*code.*budget/s),
			},
		);
	});
});
