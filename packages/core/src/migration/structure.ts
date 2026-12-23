/**
 * Index / foreign key helpers shared by the differ, the adapters and doctor.
 *
 * Keeping naming and comparison rules in one place guarantees that what the
 * differ considers "the same index" is also what adapters store in `_datrix`.
 */

import type { AlterOperation } from "../types/adapter";
import type {
	FieldDefinition,
	ForeignKeyReference,
	IndexDefinition,
	SchemaDefinition,
} from "../types/core/schema";

type IndexLike = {
	readonly name?: string;
	readonly fields: readonly string[];
	readonly unique?: boolean;
	readonly type?: string;
};

/**
 * Physical index name: the explicit one, or `idx_<table>_<fields>`.
 */
export function getIndexName(tableName: string, index: IndexLike): string {
	return index.name ?? `idx_${tableName}_${index.fields.join("_")}`;
}

/**
 * Fit a generated name into the limit of a database. The hash keeps names
 * apart that differ at the end only, and is the same every time.
 */
export function shortenIdentifier(name: string, maxLength: number): string {
	if (name.length <= maxLength) return name;
	let hash = 5381;
	for (let i = 0; i < name.length; i++) {
		hash = ((hash << 5) + hash + name.charCodeAt(i)) >>> 0;
	}
	const suffix = `_${hash.toString(16)}`;
	return name.slice(0, maxLength - suffix.length) + suffix;
}

/**
 * Identity of an index for schema comparison (name and field order excluded).
 */
export function getIndexSignature(index: IndexLike): string {
	const fields = [...index.fields].sort().join(",");
	const unique = index.unique ? "unique" : "normal";
	const type = index.type ?? "btree";
	return `${fields}:${unique}:${type}`;
}

/**
 * Apply an index bookkeeping operation to a stored schema's index list.
 */
export function applyMetaIndexOperation(
	tableName: string,
	indexes: readonly IndexDefinition[],
	op: Extract<AlterOperation, { type: "addMetaIndex" | "dropMetaIndex" }>,
): readonly IndexDefinition[] {
	if (op.type === "dropMetaIndex") {
		return indexes.filter((i) => getIndexName(tableName, i) !== op.indexName);
	}
	const signature = getIndexSignature(op.index);
	return [
		...indexes.filter((i) => getIndexSignature(i) !== signature),
		op.index,
	];
}

/**
 * Freeze generated index names before a table rename.
 *
 * Databases keep index names when a table is renamed, while the generated
 * name is derived from the table name — without this a later drop would look
 * for a name that never existed.
 */
export function pinIndexNames(
	tableName: string,
	indexes: readonly IndexDefinition[],
): readonly IndexDefinition[] {
	return indexes.map((i) => ({ ...i, name: getIndexName(tableName, i) }));
}

/**
 * Foreign key reference of a column, if it has one.
 */
export function getFieldReference(
	field: FieldDefinition | undefined,
): ForeignKeyReference | undefined {
	return field?.type === "number" || field?.type === "uuid"
		? field.references
		: undefined;
}

/**
 * Whether no two rows may have the same value in the column. On arrays
 * `unique` is about the items of one row.
 */
export function isUniqueColumn(field: FieldDefinition | undefined): boolean {
	return (
		field !== undefined &&
		field.type !== "array" &&
		"unique" in field &&
		field.unique === true
	);
}

/**
 * Column behind a field: relations are stored in their foreign key.
 */
export function getColumnName(
	fields: SchemaDefinition["fields"] | undefined,
	name: string,
): string {
	const field = fields?.[name];
	return field?.type === "relation" ? (field.foreignKey ?? name) : name;
}

/** Columns of all unique fields and indexes of a table */
export function uniqueColumns(
	schema: SchemaDefinition,
): readonly (readonly string[])[] {
	return [
		...Object.entries(schema.fields).flatMap(([name, field]) =>
			isUniqueColumn(field) ? [[name]] : [],
		),
		...(schema.indexes ?? []).flatMap(({ unique, fields }) =>
			unique ? [fields.map((name) => getColumnName(schema.fields, name))] : [],
		),
	];
}

/**
 * Whether two references produce the same foreign key constraint.
 */
export function isSameReference(
	a: ForeignKeyReference | undefined,
	b: ForeignKeyReference | undefined,
): boolean {
	if (!a || !b) return a === b;
	return (
		a.table === b.table &&
		(a.column ?? "id") === (b.column ?? "id") &&
		a.onDelete === b.onDelete &&
		a.onUpdate === b.onUpdate
	);
}

/** Fields whose values are stored as JSON; no schema, no fields */
export function getJsonFields(
	schema: SchemaDefinition | undefined,
): ReadonlySet<string> {
	return new Set(
		Object.entries(schema?.fields ?? {})
			.filter(([, { type }]) => type === "json" || type === "array")
			.map(([name]) => name),
	);
}
