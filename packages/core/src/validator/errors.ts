/**
 * Validation Error Classes
 *
 * Custom error classes and utilities for validation errors.
 * Provides detailed error information for debugging.
 */

import { ValidationError, ValidationErrorCode } from "../types/core/validator";
import { DatrixValidationError } from "../types/errors/core/validation";

/**
 * Create a validation error
 */
export function createValidationError(
	field: string,
	code: ValidationErrorCode,
	message: string,
	options?: {
		value?: unknown;
		expected?: unknown;
	},
): ValidationError {
	return {
		field,
		code,
		message,
		value: options?.value,
		expected: options?.expected,
	};
}

/**
 * Format error message with context
 */
export function formatErrorMessage(
	code: ValidationErrorCode,
	field: string,
	options?: {
		min?: number;
		max?: number;
		expected?: unknown;
		actual?: unknown;
		pattern?: RegExp;
	},
): string {
	switch (code) {
		case "REQUIRED":
			return `Field '${field}' is required`;

		case "TYPE_MISMATCH":
			return `Field '${field}' has incorrect type. Expected ${options?.expected}, got ${options?.actual}`;

		case "MIN_LENGTH":
			return `Field '${field}' must be at least ${options?.min} characters long`;

		case "MAX_LENGTH":
			return `Field '${field}' must be at most ${options?.max} characters long`;

		case "MIN_VALUE":
			return `Field '${field}' must be at least ${options?.min}`;

		case "MAX_VALUE":
			return `Field '${field}' must be at most ${options?.max}`;

		case "MIN_ITEMS":
			return `Field '${field}' must have at least ${options?.min} items`;

		case "MAX_ITEMS":
			return `Field '${field}' must have at most ${options?.max} items`;

		case "PATTERN":
			return `Field '${field}' does not match required pattern${
				options?.pattern ? `: ${options.pattern}` : ""
			}`;

		case "UNIQUE":
			return `Field '${field}' must be unique`;

		case "INVALID_ENUM":
			return `Field '${field}' must be one of: ${options?.expected}`;

		case "INVALID_FORMAT":
			return `Field '${field}' has invalid format`;

		case "INVALID_DATE":
			return `Field '${field}' is not a valid date`;

		case "CUSTOM":
			return `Field '${field}' validation failed`;

		default:
			return `Field '${field}' validation failed`;
	}
}

/**
 * Validation error collection class (immutable)
 */
export class ValidationErrorCollection {
	private readonly errors: readonly ValidationError[];

	constructor(errors: readonly ValidationError[] = []) {
		this.errors = Object.freeze([...errors]);
	}

	/**
	 * Add an error (returns new instance)
	 */
	add(error: ValidationError): ValidationErrorCollection {
		return new ValidationErrorCollection([...this.errors, error]);
	}

	/**
	 * Add multiple errors (returns new instance)
	 */
	addMany(errors: readonly ValidationError[]): ValidationErrorCollection {
		return new ValidationErrorCollection([...this.errors, ...errors]);
	}

	/**
	 * Get all errors
	 */
	getAll(): readonly ValidationError[] {
		return this.errors;
	}

	/**
	 * Check if has errors
	 */
	hasErrors(): boolean {
		return this.errors.length > 0;
	}
}

/**
 * Centralized Validation Error Helpers
 *
 * Provides a clean API for throwing DatrixValidationError.
 * Similar pattern to CRUD error helpers for consistency.
 */

/**
 * Throw multiple validation errors
 *
 * @param model - Model name
 * @param errors - Array of validation errors
 * @param suggestion - Optional user guidance
 *
 * @example
 * ```ts
 * throwValidationMultiple('User', [
 *   { field: 'email', code: 'REQUIRED', message: 'Email required' },
 *   { field: 'age', code: 'MIN_VALUE', message: 'Age must be 18+' }
 * ]);
 * ```
 */
export function throwValidationMultiple(
	model: string,
	errors: readonly ValidationError[],
	suggestion?: string,
): never {
	const errorMessages = errors
		.map((e) => `${e.field}: ${e.message}`)
		.join(", ");

	throw new DatrixValidationError(
		`Validation failed for ${model}: ${errorMessages}`,
		{
			model,
			errors,
			operation: "validation:data",
			suggestion,
		},
	);
}

/**
 * Throw a single field validation error
 *
 * @param model - Model name
 * @param field - Field name
 * @param code - Error code
 * @param message - Error message
 * @param options - Additional error details
 *
 * @example
 * ```ts
 * throwValidationSingle('User', 'email', 'REQUIRED', 'Email is required');
 * ```
 */
export function throwValidationSingle(
	model: string,
	field: string,
	code: ValidationErrorCode,
	message: string,
	options?: {
		value?: unknown;
		expected?: unknown;
		suggestion?: string;
	},
): never {
	const error = createValidationError(field, code, message, {
		value: options?.value,
		expected: options?.expected,
	});

	throw new DatrixValidationError(
		`Validation failed for ${model}: ${message}`,
		{
			model,
			errors: [error],
			operation: "validation:field",
			suggestion: options?.suggestion,
		},
	);
}

/**
 * Throw required field error
 *
 * @param model - Model name
 * @param field - Field name
 *
 * @example
 * ```ts
 * throwValidationRequired('User', 'email');
 * ```
 */
export function throwValidationRequired(model: string, field: string): never {
	const message = formatErrorMessage("REQUIRED", field);
	throwValidationSingle(model, field, "REQUIRED", message, {
		suggestion: `Provide a value for the '${field}' field`,
	});
}
