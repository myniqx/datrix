/**
 * Schema System
 *
 * Exports schema type definitions, registry and id utilities.
 */

// Export schema registry
export { SchemaRegistry } from "./registry";

// Export shared pluralization helper (single source of truth for table names)
export { pluralize } from "./pluralize";

// Export id utilities (int/uuid primary key strategies)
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
} from "./id";
