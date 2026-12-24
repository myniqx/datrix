/**
 * Schema Validator Tests - Error Path
 *
 * Tests for error handling and validation failures
 * Target: 95%+ coverage
 */

import { validatePartial, validateSchema } from "../../src/validator";
import type { SchemaDefinition } from "../../src/types/core/schema";
import { invalidData, sampleSchemas, validData } from "../test/fixtures";
import { expectFailureError } from "../test/helpers";
import { describe, it, expect } from "vitest";

describe("SchemaValidator - Error Path", () => {
	describe("validateSchema - Type Checking", () => {
		it("should reject non-object data", () => {
			const nonObjectInput = "not an object";
			const validationResult = () =>
				validateSchema(nonObjectInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});

		it("should reject null", () => {
			const nullInput = null;
			const validationResult = () =>
				validateSchema(nullInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});

		it("should reject undefined", () => {
			const undefinedInput = undefined;
			const validationResult = () =>
				validateSchema(undefinedInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});

		it("should reject array", () => {
			const arrayInput: unknown[] = [];
			const validationResult = () =>
				validateSchema(arrayInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});

		it("should reject number", () => {
			const numberInput = 123;
			const validationResult = () =>
				validateSchema(numberInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});
	});

	describe("validateSchema - Required Fields", () => {
		it("should fail when required fields are missing", () => {
			const userMissingRequiredFields = invalidData.user.missingRequired;
			const validationResult = () =>
				validateSchema(userMissingRequiredFields, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "email" && e.code === "REQUIRED",
				),
			).toBe(true);
			expect(
				validationError.errors.some(
					(e) => e.field === "name" && e.code === "REQUIRED",
				),
			).toBe(true);
		});
	});

	describe("validateSchema - Field Validation", () => {
		it("should fail for invalid email format", () => {
			const userWithInvalidEmail = invalidData.user.invalidEmail;
			const validationResult = () =>
				validateSchema(userWithInvalidEmail, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "email" && e.code === "PATTERN",
				),
			).toBe(true);
		});

		it("should fail for age below minimum", () => {
			const userWithInvalidAge = invalidData.user.invalidAge;
			const validationResult = () =>
				validateSchema(userWithInvalidAge, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "age" && e.code === "MIN_VALUE",
				),
			).toBe(true);
		});

		it("should fail for invalid enum value", () => {
			const userWithInvalidRole = invalidData.user.invalidRole;
			const validationResult = () =>
				validateSchema(userWithInvalidRole, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "role" && e.code === "INVALID_ENUM",
				),
			).toBe(true);
		});

		it("should fail for title too short", () => {
			const postWithShortTitle = invalidData.post.titleTooShort;
			const validationResult = () =>
				validateSchema(postWithShortTitle, sampleSchemas.postSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "title" && e.code === "MIN_LENGTH",
				),
			).toBe(true);
		});

		it("should fail for title too long", () => {
			const postWithLongTitle = invalidData.post.titleTooLong;
			const validationResult = () =>
				validateSchema(postWithLongTitle, sampleSchemas.postSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "title" && e.code === "MAX_LENGTH",
				),
			).toBe(true);
		});
	});

	describe("validateSchema - Multiple Errors", () => {
		it("should collect all validation errors by default", () => {
			const multipleErrorsData = {
				id: 1,
				age: 15,
				role: "superadmin",
			};

			const validationResult = () =>
				validateSchema(multipleErrorsData, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(validationError.errors.length).toBeGreaterThanOrEqual(4);
		});

		it("should abort early if option is set", () => {
			const multipleErrorsData = {
				id: 1,
				age: 15,
				role: "superadmin",
			};

			const validationResult = () =>
				validateSchema(multipleErrorsData, sampleSchemas.userSchema, {
					abortEarly: true,
				});

			const validationError = expectFailureError(validationResult);
			expect(validationError.errors.length).toBe(1);
		});
	});

	describe("validateSchema - Unknown Fields (Strict Mode)", () => {
		it("should fail for unknown fields in strict mode (default)", () => {
			const userWithUnknownField = {
				...validData.user,
				extraField: "should not be here",
			};

			const validationResult = () =>
				validateSchema(userWithUnknownField, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "extraField" && e.code === "UNKNOWN",
				),
			).toBe(true);
		});
	});

	describe("validatePartial - Update Validation", () => {
		it("should validate provided fields", () => {
			const partialUpdateWithInvalidEmail = {
				email: "not-an-email",
			};

			const validationResult = () =>
				validatePartial(
					partialUpdateWithInvalidEmail,
					sampleSchemas.userSchema,
				);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "email" && e.code === "PATTERN",
				),
			).toBe(true);
		});

		it("should reject non-object data", () => {
			const nonObjectInput = "not an object";
			const validationResult = () =>
				validatePartial(nonObjectInput, sampleSchemas.userSchema);

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some((e) => e.code === "TYPE_MISMATCH"),
			).toBe(true);
		});

		it("should handle unknown fields in strict mode", () => {
			const partialUpdateWithUnknown = {
				name: "Updated Name",
				unknownField: "value",
			};

			const validationResult = () =>
				validatePartial(partialUpdateWithUnknown, sampleSchemas.userSchema, {
					strict: true,
				});

			const validationError = expectFailureError(validationResult);
			expect(
				validationError.errors.some(
					(e) => e.field === "unknownField" && e.code === "UNKNOWN",
				),
			).toBe(true);
		});
	});

	describe("ValidatorOptions - Configuration", () => {
		describe("strict option", () => {
			it("should enforce strict validation by default", () => {
				const userWithExtraField = { ...validData.user, extra: "field" };
				const validationResult = () =>
					validateSchema(userWithExtraField, sampleSchemas.userSchema);

				const validationError = expectFailureError(validationResult);
				expect(validationError.errors.some((e) => e.code === "UNKNOWN")).toBe(
					true,
				);
			});
		});

		describe("abortEarly option", () => {
			it("should collect all errors by default", () => {
				const multipleErrorsData = {
					id: 1,
					email: "invalid",
					name: "a",
				};
				const validationResult = () =>
					validateSchema(multipleErrorsData, sampleSchemas.userSchema);

				const validationError = expectFailureError(validationResult);
				expect(validationError.errors.length).toBeGreaterThanOrEqual(2);
			});

			it("should stop at first error when abortEarly=true", () => {
				const multipleErrorsData = {
					id: 1,
					email: "invalid",
					name: "a",
				};
				const validationResult = () =>
					validateSchema(multipleErrorsData, sampleSchemas.userSchema, {
						abortEarly: true,
					});

				const validationError = expectFailureError(validationResult);
				expect(validationError.errors.length).toBe(1);
			});
		});
	});

	describe("Names that every object has", () => {
		const schema: SchemaDefinition = {
			name: "note",
			fields: { title: { type: "string" } },
		};

		it.each(["constructor", "toString", "__proto__"])(
			"should not know the field %s",
			(name) => {
				const data = JSON.parse(`{ "title": "a", "${name}": { "x": 1 } }`);
				for (const validate of [validateSchema, validatePartial]) {
					const error = expectFailureError(() => validate(data, schema));
					expect(error.errors).toMatchObject([
						{ field: name, code: "UNKNOWN" },
					]);
				}
			},
		);

		it("should never set the prototype", () => {
			const data = JSON.parse('{ "title": "a", "__proto__": { "x": 1 } }');
			for (const validate of [validateSchema, validatePartial]) {
				const result = validate(data, schema, { strict: false });
				expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
				expect(Object.keys(result)).toEqual(["title"]);
			}
		});

		it("should not take an inherited value for one of the data", () => {
			const fields: SchemaDefinition["fields"] = {
				constructor: { type: "string" },
			};
			const own = { ...schema, fields };
			expect(Object.keys(validateSchema({}, own))).toEqual([]);
			expect(validateSchema({ constructor: "a" }, own)).toEqual({
				constructor: "a",
			});
			const required = {
				...schema,
				fields: { constructor: { type: "string" as const, required: true } },
			};
			const error = expectFailureError(() => validateSchema({}, required));
			expect(error.errors).toMatchObject([
				{ field: "constructor", code: "REQUIRED" },
			]);
		});
	});
});
