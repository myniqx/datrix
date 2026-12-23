/**
 * Order in which tables are created and dropped, and foreign keys that form a
 * circle.
 *
 * No table of a circle can be created with all its foreign keys, nor dropped
 * while the others still point at it. The references that close a circle are
 * therefore added after every table exists, and removed before the first one
 * is dropped. Every other operation stays as it is.
 */

import type { MigrationOperation, SchemaDiff } from "../types/core/migration";
import {
	sortSchemasByDependency,
	type FieldDefinition,
	type ForeignKeyReference,
	type SchemaDefinition,
} from "../types/core/schema";
import { getFieldReference } from "./structure";

interface ForwardReference {
	readonly tableName: string;
	readonly column: string;
	readonly definition: FieldDefinition;
}

type CreateTable = Extract<MigrationOperation, { type: "createTable" }>;

const getTableName = (schema: SchemaDefinition): string =>
	schema.tableName ?? schema.name;

/**
 * References to a table that comes later in the list. In a list ordered by
 * `sortSchemasByDependency` these are the ones closing a circle.
 */
function findForwardReferences(
	schemas: readonly SchemaDefinition[],
): readonly ForwardReference[] {
	const pending = new Set(schemas.map(getTableName));
	const found: ForwardReference[] = [];
	for (const schema of schemas) {
		const tableName = getTableName(schema);
		// A self-reference is part of the table's own definition
		pending.delete(tableName);
		for (const [column, definition] of Object.entries(schema.fields)) {
			const references = getFieldReference(definition);
			if (references && pending.has(references.table)) {
				found.push({ tableName, column, definition });
			}
		}
	}
	return found;
}

function withoutReference(definition: FieldDefinition): FieldDefinition {
	const { references: _references, ...rest } = definition as FieldDefinition & {
		references?: ForeignKeyReference;
	};
	return rest as FieldDefinition;
}

/**
 * `setForeignKey` would not do: without a reference adapters may give the
 * column another type than the id it is going to point at.
 */
function modifyColumn(
	tableName: string,
	column: string,
	newDefinition: FieldDefinition,
): MigrationOperation {
	return {
		type: "alterTable",
		tableName,
		operations: [{ type: "modifyColumn", column, newDefinition }],
	};
}

/**
 * Create the tables without the references that close a circle and add those
 * once all tables exist. Until then `_datrix` does not list them either, so an
 * interrupted migration is completed by the next one.
 */
export function breakCreateCircles(
	operations: readonly MigrationOperation[],
): readonly MigrationOperation[] {
	const creates = operations.filter(
		(op): op is CreateTable => op.type === "createTable",
	);
	const schemas = creates.map((op) => op.schema);
	if (findForwardReferences(schemas).length === 0) return operations;

	const ordered = sortSchemasByDependency(schemas);
	const deferred = findForwardReferences(ordered);

	const createOps = ordered.map((schema): MigrationOperation => {
		const own = deferred.filter((d) => d.tableName === getTableName(schema));
		if (own.length === 0) return { type: "createTable", schema };
		const fields = { ...schema.fields };
		for (const { column, definition } of own) {
			fields[column] = withoutReference(definition);
		}
		return { type: "createTable", schema: { ...schema, fields } };
	});
	const referenceOps = deferred.map(({ tableName, column, definition }) =>
		modifyColumn(tableName, column, definition),
	);

	return [
		...createOps,
		...referenceOps,
		...operations.filter((op) => op.type !== "createTable"),
	];
}

/**
 * Drop referencing tables before the ones they reference. References that
 * close a circle among the dropped tables are removed first.
 */
export function orderDrops(
	operations: readonly MigrationOperation[],
	differences: readonly SchemaDiff[],
): readonly MigrationOperation[] {
	const removed = differences.flatMap((diff) =>
		diff.type === "tableRemoved" && diff.schema ? [diff.schema] : [],
	);
	if (removed.length < 2) return operations;

	const ordered = sortSchemasByDependency(removed);
	const closing = findForwardReferences(ordered);
	const referenceOps = closing.map(({ tableName, column, definition }) =>
		modifyColumn(tableName, column, withoutReference(definition)),
	);
	const tableNames = ordered.map(getTableName).reverse();
	const dropOps = tableNames.map((tableName): MigrationOperation => ({
		type: "dropTable",
		tableName,
	}));

	const isReordered = (op: MigrationOperation): boolean =>
		op.type === "dropTable" && tableNames.includes(op.tableName);
	const firstDrop = operations.findIndex(isReordered);
	return [
		...operations.slice(0, firstDrop),
		...referenceOps,
		...dropOps,
		...operations.slice(firstDrop).filter((op) => !isReordered(op)),
	];
}
