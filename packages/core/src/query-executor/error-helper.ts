/**
 * Query Executor Error Helpers
 *
 * Centralized error creation for query executor operations.
 */

import {
	CrudErrorCode,
	CrudErrorContext,
	CrudOperation,
	DatrixCrudError,
	DatrixError,
} from "../types/errors";
import type { IdValue } from "../types/core/entry";
import type { SchemaDefinition } from "../types/core/schema";

/**
 * Options for throwing CRUD errors
 */
export interface ThrowCrudErrorOptions {
	readonly operation: CrudOperation;
	readonly model: string;
	readonly code: CrudErrorCode;
	readonly message?: string;
	readonly cause?: Error;
	readonly context?: CrudErrorContext;
	readonly suggestion?: string;
	readonly expected?: string;
	readonly received?: unknown;
}

/**
 * Throws a standardized CRUD error
 *
 * @param options - Error options
 * @throws DatrixCrudError
 *
 * @example
 * ```ts
 * throwCrudError({
 *   operation: 'findOne',
 *   model: 'User',
 *   code: 'QUERY_EXECUTION_FAILED',
 *   cause: dbError,
 *   context: { query }
 * });
 * ```
 */
export function throwCrudError(options: ThrowCrudErrorOptions): never {
	const {
		operation,
		model,
		code,
		message,
		cause,
		context,
		suggestion,
		expected,
		received,
	} = options;

	const defaultMessage = generateDefaultMessage(operation, model, code);

	throw new DatrixCrudError(message ?? defaultMessage, {
		code,
		operation,
		model,
		context: enhanceContext(context, cause),
		cause,
		suggestion,
		expected,
		received,
	});
}

/**
 * Enhance context with adapter error details if available
 */
function enhanceContext(
	context: CrudErrorContext | undefined,
	cause: Error | undefined,
): CrudErrorContext | undefined {
	if (!cause) {
		return context;
	}

	return {
		...context,
		adapterError: cause.message,
	};
}

/**
 * Generate a default error message based on operation and code
 */
function generateDefaultMessage(
	operation: CrudOperation,
	model: string,
	code: CrudErrorCode,
): string {
	switch (code) {
		case "QUERY_EXECUTION_FAILED":
			return `Failed to execute ${operation} query for ${model}`;
		case "SCHEMA_NOT_FOUND":
			return `Schema '${model}' not found`;
		case "RECORD_NOT_FOUND":
			return `${model} record not found`;
		case "INVALID_POPULATE_VALUE":
			return `Invalid populate value for ${model}`;
		case "RESERVED_FIELD_WRITE":
			return `Cannot write to reserved field in ${model}`;
		case "NOT_IMPLEMENTED":
			return `${operation} not implemented for ${model}`;
		case "QUERY_FAILED":
			return `Query failed for ${model}`;
		default:
			return `CRUD operation failed for ${model}`;
	}
}

/**
 * Throw unsupported query type error
 *
 * @param queryType - The unsupported query type
 *
 * @example
 * ```ts
 * throwUnsupportedQueryType('invalid');
 * // Error: Unsupported query type: invalid
 * ```
 */
export function throwUnsupportedQueryType(queryType: unknown): never {
	throw new DatrixError(`Unsupported query type: ${queryType}`, {
		code: "UNSUPPORTED_QUERY_TYPE",
		context: { queryType },
		suggestion: "Use one of: select, insert, update, delete, count",
		expected: "select | insert | update | delete | count",
		received: queryType,
	});
}

/**
 * Helper for schema not found errors
 */
export function throwSchemaNotFoundError(model: string): never {
	throwCrudError({
		operation: "findOne",
		model,
		code: "SCHEMA_NOT_FOUND",
		suggestion: `Make sure the schema '${model}' is registered in your Datrix instance`,
	});
}

/**
 * Helper for reserved field write errors
 */
export function throwReservedFieldError(field: string, model: string): never {
	throwCrudError({
		operation: "create",
		model,
		code: "RESERVED_FIELD_WRITE",
		message: `Cannot set reserved field '${field}'`,
		suggestion: `Use datrix.raw.create() or datrix.raw.update() for manual control of '${field}'`,
	});
}

/**
 * Helper for record not found errors (single id operations)
 *
 * @param operation - The CRUD operation (update or delete)
 * @param model - Model name
 * @param id - The record ID that was not found
 *
 * @example
 * ```ts
 * throwRecordNotFound('update', 'User', 123);
 * // Error: User record with id 123 not found
 * ```
 */
export function throwRecordNotFound(
	operation: "update" | "delete",
	model: string,
	id: IdValue,
): never {
	throwCrudError({
		operation,
		model,
		code: "RECORD_NOT_FOUND",
		message: `${model} record with id ${id} not found`,
		context: { recordId: id },
		suggestion: `Verify that the ${model} with id ${id} exists before attempting to ${operation}`,
	});
}

/**
 * Thrown when connect/set names records that do not exist, for the kinds where
 * no database notices: the foreign key would be in the missing record. The
 * code is the one the databases use for the other kinds.
 */
export function throwRelationTargetNotFound(
	parent: SchemaDefinition,
	relationField: string,
	targetModel: string,
	missingIds: readonly IdValue[],
): never {
	throwCrudError({
		operation: "update",
		model: parent.name,
		code: "ADAPTER_FOREIGN_KEY_CONSTRAINT",
		message: `Cannot link ${parent.name}.${relationField}: ${targetModel} with ${formatIds(missingIds)} does not exist`,
		context: {
			table: parent.tableName,
			field: relationField,
			targetModel,
			missingIds: [...missingIds],
		},
		suggestion: `Ensure the ${targetModel} exists before linking it`,
	});
}

/**
 * Thrown when nested update/delete names a record that is not linked to the
 * parent. Does not tell whether such a record exists: it may belong to someone
 * else.
 */
export function throwRelatedRecordNotLinked(
	operation: "update" | "delete",
	relation: {
		readonly parentModel: string;
		readonly fieldName: string;
		readonly schema: SchemaDefinition;
	},
	ids: readonly IdValue[],
): never {
	const { parentModel, fieldName, schema } = relation;
	throwCrudError({
		operation,
		model: parentModel,
		code: "RECORD_NOT_FOUND",
		message: `Cannot ${operation} in ${parentModel}.${fieldName}: no linked ${schema.name} for ${ids.length > 1 ? "at least one of " : ""}${formatIds(ids)}`,
		context: { field: fieldName, targetModel: schema.name, ids: [...ids] },
		suggestion: `A nested ${operation} only reaches records that are linked to this ${parentModel}. Link the record in the same write, or ${operation} it directly`,
	});
}

function formatIds(ids: readonly IdValue[]): string {
	return ids.length === 1 ? `id ${ids[0]}` : `ids [${ids.join(", ")}]`;
}
