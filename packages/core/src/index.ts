/**
 * Core Module
 *
 * Exports all core functionality: Datrix singleton, schema, validation, query building, migrations, and configuration.
 */

// Re-export Datrix singleton (main entry point)
export { Datrix, defineConfig } from "./datrix";
export type { DatrixInitOptions, ConfigFactory } from "./datrix";

// Core constants
export {
	DATRIX_META_MODEL,
	DATRIX_META_KEY_PREFIX,
} from "./types/core/constants";

export * from "./types/core";
export * from "./types/adapter";
export * from "./types/api";
export * from "./types/cli";
export * from "./types/errors";
export * from "./types/utils";
export * from "./plugin/plugin";
export * from "./migration";
export * from "./doctor";

// Index / foreign key bookkeeping rules — shared by core and adapters
export {
	getColumnName,
	getIndexName,
	getIndexSignature,
	applyMetaIndexOperation,
	pinIndexNames,
	getFieldReference,
	getJsonFields,
	shortenIdentifier,
	isSameReference,
	isUniqueColumn,
} from "./migration/structure";

// Filters on relations and null handling — shared by the SQL adapters
export { buildRelationExists } from "./query-builder/relation-sql";
export {
	buildFieldCondition,
	type FieldConditionOptions,
} from "./query-builder/field-sql";

// ID utilities (int/uuid primary key strategies) — shared by core and adapters
export {
	type IdKind,
	isCanonicalUuid,
	normalizeUuid,
	normalizeIntId,
	normalizeIdValue,
	parseIdParam,
	getFieldIdKind,
	getSchemaIdKind,
	generateUuidV7,
} from "./schema/id";

// The `display` option of schemas, for tools that show data
export {
	type DisplayTemplate,
	getTemplateOrigin,
	parseDisplayTemplate,
} from "./schema/display";

// Checking schemas and values outside of a running instance, for tools
export { SchemaRegistry, SchemaRegistryError } from "./schema/registry";
export { validateField } from "./validator/field-validator";
