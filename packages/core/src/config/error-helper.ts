/**
 * Config Error Helpers
 *
 * Centralized error creation for config validation.
 * Provides consistent error formatting across all config validators.
 */

import {
	DatrixConfigError,
	DatrixConfigValidationError,
} from "../types/errors";

/**
 * Throw config invalid type error
 *
 * @param field - Config field name
 * @param expected - Expected type
 * @param received - Received value
 *
 * @example
 * ```ts
 * throwConfigInvalidType('adapter', 'DatabaseAdapter', null);
 * ```
 */
export function throwConfigInvalidType(
	field: string,
	expected: string,
	received: unknown,
): never {
	const receivedType = received === null ? "null" : typeof received;

	throw new DatrixConfigError(
		`Config.${field} has incorrect type. Expected ${expected}, got ${receivedType}`,
		{
			code: "CONFIG_INVALID_TYPE",
			field,
			context: { receivedType, expectedType: expected },
			suggestion: `Ensure Config.${field} is of type ${expected}`,
			expected,
			received,
		},
	);
}

/**
 * Throw config empty value error
 *
 * @param field - Config field name
 *
 * @example
 * ```ts
 * throwConfigEmpty('schemas');
 * ```
 */
export function throwConfigEmpty(field: string): never {
	throw new DatrixConfigError(`Config.${field} cannot be empty`, {
		code: "CONFIG_EMPTY_VALUE",
		field,
		suggestion: `Provide at least one item in Config.${field}`,
	});
}

/**
 * Throw config array item error
 *
 * @param field - Config field name (e.g., "schemas")
 * @param index - Array index
 * @param message - Error message
 * @param received - Received value
 *
 * @example
 * ```ts
 * throwConfigArrayItem('schemas', 0, 'must have a "name" property', obj);
 * ```
 */
export function throwConfigArrayItem(
	field: string,
	index: number,
	message: string,
	received?: unknown,
): never {
	const fullField = `${field}[${index}]`;

	throw new DatrixConfigError(`Config.${fullField} ${message}`, {
		code: "CONFIG_INVALID_VALUE",
		field: fullField,
		context: { index },
		suggestion: `Fix the item at index ${index} in Config.${field}`,
		received,
	});
}

/**
 * Throw multiple config validation errors
 *
 * @param errors - Array of error messages
 * @param suggestion - Optional user guidance
 *
 * @example
 * ```ts
 * throwConfigMultiple([
 *   'adapter is required',
 *   'schemas must be an array'
 * ]);
 * ```
 */
export function throwConfigMultiple(
	errors: readonly string[],
	suggestion?: string,
): never {
	throw new DatrixConfigValidationError(errors, suggestion);
}

/**
 * Throw config field type error (specialized for object/array checks)
 *
 * @param field - Config field name
 * @param expectedType - Expected type (object, array, string, etc.)
 * @param received - Received value
 *
 * @example
 * ```ts
 * throwConfigFieldType('migration', 'object', 'string');
 * ```
 */
export function throwConfigFieldType(
	field: string,
	expectedType: "object" | "array" | "string" | "boolean" | "number",
	received: unknown,
): never {
	const receivedType = Array.isArray(received)
		? "array"
		: received === null
			? "null"
			: typeof received;

	throw new DatrixConfigError(`Config.${field} must be ${expectedType}`, {
		code: "CONFIG_INVALID_TYPE",
		field,
		context: { receivedType, expectedType },
		suggestion: `Ensure Config.${field} is ${expectedType}`,
		expected: expectedType,
		received,
	});
}

/**
 * Throw config boolean field error
 *
 * @param field - Config field name (e.g., "migration.auto")
 * @param received - Received value
 *
 * @example
 * ```ts
 * throwConfigBooleanField('migration.auto', 'yes');
 * ```
 */
export function throwConfigBooleanField(
	field: string,
	received: unknown,
): never {
	throwConfigFieldType(field, "boolean", received);
}

/**
 * Throw config string field error
 *
 * @param field - Config field name (e.g., "migration.directory")
 * @param received - Received value
 *
 * @example
 * ```ts
 * throwConfigStringField('migration.directory', 123);
 * ```
 */
export function throwConfigStringField(
	field: string,
	received: unknown,
): never {
	throwConfigFieldType(field, "string", received);
}
