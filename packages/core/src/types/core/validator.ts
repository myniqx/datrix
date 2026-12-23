/**
 * Validator Type Definitions
 *
 * This file defines types for Datrix's custom validation engine (~300 LOC total).
 * Zero external dependencies - all validation logic is custom-built.
 */

/**
 * Validation error codes
 */
export type ValidationErrorCode =
	| "REQUIRED"
	| "TYPE_MISMATCH"
	| "MIN_LENGTH"
	| "MAX_LENGTH"
	| "MIN_VALUE"
	| "MAX_VALUE"
	| "MIN_ITEMS"
	| "MAX_ITEMS"
	| "PATTERN"
	| "UNIQUE"
	| "INVALID_ENUM"
	| "INVALID_FORMAT"
	| "INVALID_DATE"
	| "CUSTOM"
	| "UNKNOWN";

/**
 * Validation error detail
 */
export interface ValidationError {
	readonly field: string;
	readonly message: string;
	readonly code: ValidationErrorCode;
	readonly value?: unknown;
	readonly expected?: unknown;
}

/**
 * Validation result for a single field
 */
export type FieldValidationResult<T = unknown> =
	| {
			success: true;
			data: T;
	  }
	| {
			success: false;
			error: ValidationError[];
	  };

/**
 * Validator options
 */
export interface ValidatorOptions {
	readonly strict?: boolean; // Fail on unknown fields
	readonly stripUnknown?: boolean; // Remove unknown fields
	readonly abortEarly?: boolean; // Stop on first error
}
