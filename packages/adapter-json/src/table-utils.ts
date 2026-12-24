import {
	DatrixEntry,
	ForeignKeyReference,
	RelationField,
	SchemaDefinition,
} from "@datrix/core";
import { QuerySelectObject } from "@datrix/core";
import { ExecuteQueryOptions, JsonTableFile } from "./types";
import type { JsonAdapter } from "./adapter";
import {
	DatrixAdapterError,
	throwForeignKeyConstraint,
	throwMigrationError,
	getColumnName,
	throwUniqueConstraintField,
	throwUniqueConstraintIndex,
} from "@datrix/core";
import { DATRIX_META_MODEL } from "@datrix/core";
import type { IdValue } from "@datrix/core";

/**
 * Normalize a stored id for comparison: numeric strings become numbers
 * (legacy int data), uuid strings are kept as-is.
 */
export function normalizeStoredId(value: unknown): IdValue {
	if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
	return value as IdValue;
}

/** Null for a field the row does not have, also if it is called `toString` */
export function storedValue(
	row: Readonly<Record<string, unknown>>,
	name: string,
): unknown {
	return Object.hasOwn(row, name) ? (row[name] ?? null) : null;
}

/**
 * Fallback projection when `select` is undefined (core issue 2.2, post-write
 * refetch): all non-hidden, non-relation scalar columns per info_core.md §3/§8.
 * Returns undefined (no projection possible) when no schema is available.
 */
export function defaultSelectFromSchema<T extends DatrixEntry>(
	schema: SchemaDefinition | undefined,
): QuerySelectObject<T>["select"] | undefined {
	if (!schema?.fields) return undefined;
	const fields = Object.entries(schema.fields)
		.filter(([, def]) => def.type !== "relation" && !def.hidden)
		.map(([name]) => name);
	return fields as unknown as QuerySelectObject<T>["select"];
}

/**
 * Resolve the FK column name for a belongsTo/hasOne/hasMany relation field.
 * Falls back to the info_core.md §5 defaults when the registry hasn't set
 * `foreignKey` explicitly:
 * - belongsTo: `<field>Id`
 * - hasOne/hasMany: `<OwnerModelName>Id` (owner = the model declaring the relation)
 */
export function resolveForeignKey(
	fieldName: string,
	relationField: RelationField,
	ownerModelName: string,
): string {
	if (relationField.foreignKey) return relationField.foreignKey;
	if (relationField.kind === "belongsTo") return `${fieldName}Id`;
	return `${ownerModelName}Id`;
}

/**
 * Resolve the junction table name for a manyToMany relation field.
 * Falls back to the info_core.md §5 default: alphabetically sorted `ModelA_ModelB`.
 */
export function resolveJunctionTableName(
	relationField: RelationField,
	ownerModelName: string,
): string {
	if (relationField.through) return relationField.through;
	return [ownerModelName, relationField.model].sort().join("_");
}

/**
 * Resolve junction-table FK column names from the junction schema the
 * registry created, instead of recomputing `${model}Id` string templates.
 * This is what makes self-referential manyToMany work: its junction FKs are
 * `source${Model}Id` / `target${Model}Id` (see registry.ts
 * `createJunctionTable`) and cannot be derived from the model name alone. For
 * self-relations the source field is always registered first, so field
 * insertion order disambiguates the two sides.
 *
 * Falls back to the `${model}Id` convention for custom `through` tables that
 * have no registered schema.
 */
export async function resolveJunctionForeignKeys(
	junctionTableName: string,
	sourceModel: string,
	targetModel: string,
	adapter: JsonAdapter,
): Promise<{ sourceFK: string; targetFK: string }> {
	const junctionSchema = await adapter.getSchemaByTableName(junctionTableName);

	if (junctionSchema) {
		const belongsToFields: {
			model: string;
			foreignKey?: string | undefined;
		}[] = [];
		for (const field of Object.values(junctionSchema.fields)) {
			if (field.type === "relation" && field.kind === "belongsTo") {
				belongsToFields.push(field);
			}
		}

		const source =
			sourceModel === targetModel
				? belongsToFields[0]
				: belongsToFields.find((f) => f.model === sourceModel);
		const target =
			sourceModel === targetModel
				? belongsToFields[1]
				: belongsToFields.find((f) => f.model === targetModel);

		if (source?.foreignKey && target?.foreignKey) {
			return { sourceFK: source.foreignKey, targetFK: target.foreignKey };
		}
	}

	return { sourceFK: `${sourceModel}Id`, targetFK: `${targetModel}Id` };
}

/**
 * Validate table name for security (no null bytes, path separators, or parent refs)
 */
export function validateTableName(tableName: string): void {
	if (tableName.includes("\x00")) {
		throwMigrationError({
			adapter: "json",
			message: "Invalid table name: contains null byte",
			table: tableName,
		});
	}

	if (tableName.includes("/") || tableName.includes("\\")) {
		throwMigrationError({
			adapter: "json",
			message: "Invalid table name: contains path separators",
			table: tableName,
		});
	}

	if (tableName.includes("..")) {
		throwMigrationError({
			adapter: "json",
			message: "Invalid table name: contains parent directory reference",
			table: tableName,
		});
	}
}

/**
 * Bootstrap _datrix metadata table for standalone mode.
 * Called during connect() when standalone: true is set in config.
 */
export async function createMetaTable(adapter: JsonAdapter): Promise<void> {
	const metaExists = await adapter.tableExists(DATRIX_META_MODEL);
	if (metaExists) {
		return;
	}

	const metaSchema: SchemaDefinition = {
		name: DATRIX_META_MODEL,
		tableName: DATRIX_META_MODEL,
		fields: {
			id: { type: "number", autoIncrement: true },
			key: { type: "string", required: true, unique: true, maxLength: 255 },
			value: { type: "string", required: true },
			createdAt: { type: "date" },
			updatedAt: { type: "date" },
		},
	};

	await adapter.createTable(metaSchema);
}

/**
 * Normalize `date` fields to ISO strings before they're written to a table
 * file. Canonical on-disk representation for dates is ISO string (per
 * issue.md Part 1) — this keeps `.json` files human-readable and gives
 * `compareValues`/`coerceForComparison` a single, parseable representation to
 * work with, regardless of whether the value arrived as a `Date` object or an
 * already-serialized ISO string.
 */
export function normalizeDatesForStorage(
	schema: SchemaDefinition | undefined,
	data: Record<string, unknown>,
): void {
	if (!schema?.fields) return;

	for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
		if (fieldDef.type !== "date") continue;
		const value = data[fieldName];
		if (value === undefined || value === null) continue;

		const date =
			value instanceof Date ? value : new Date(value as string | number);
		if (!isNaN(date.getTime())) {
			data[fieldName] = date.toISOString();
		}
	}
}

/**
 * Convert `date` fields on a row back to `Date` objects at the adapter's
 * result boundary. Storage is ISO strings (see `normalizeDatesForStorage`),
 * but info_core.md §1 requires adapters to return `Date` objects for date
 * fields.
 */
export function hydrateDatesFromStorage<T extends DatrixEntry>(
	schema: SchemaDefinition | undefined,
	row: T,
): T {
	if (!schema?.fields) return row;

	const record = row as Record<string, unknown>;

	for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
		if (fieldDef.type !== "date") continue;
		const value = record[fieldName];
		if (value === undefined || value === null || value instanceof Date)
			continue;

		const date = new Date(value as string | number);
		if (!isNaN(date.getTime())) {
			record[fieldName] = date;
		}
	}

	return row;
}

/**
 * Apply default values from schema for fields not provided.
 * Mimics SQL DEFAULT behavior.
 */
export function applyDefaultValues(
	schema: SchemaDefinition | undefined,
	data: Record<string, unknown>,
): void {
	if (!schema?.fields) return;

	for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
		if (Object.hasOwn(data, fieldName)) continue;

		const defaultValue = (fieldDef as { default?: unknown }).default;
		if (defaultValue !== undefined) {
			data[fieldName] = defaultValue;
		}
	}
}

/**
 * Tracks unique values already claimed earlier in the SAME batch
 * (insert/update loop), so a later item in the batch is checked against
 * sibling items too — not just against rows already on disk. Without this,
 * updating two rows to the same unique value in one batch call passes both
 * checks (each only sees the other's OLD value) and both get persisted (see
 * issue.md Part 8).
 */
export type PendingUniqueValues = {
	fields: Map<string, Set<unknown>>;
	indexes: Map<string, Set<string>>;
};

export function createPendingUniqueValues(): PendingUniqueValues {
	return { fields: new Map(), indexes: new Map() };
}

/**
 * Check unique constraints before insert/update.
 * Validates field-level unique and composite unique indexes.
 */
export function checkUniqueConstraints(
	tableData: JsonTableFile,
	schema: SchemaDefinition | undefined,
	newData: Record<string, unknown>,
	excludeId?: number | string,
	pending?: PendingUniqueValues,
): void {
	if (!schema?.fields) return;

	const existingData = tableData.data;

	// 1. Check unique fields (field.unique === true)
	for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
		if (!(fieldDef as { unique: boolean }).unique) continue;

		const value = newData[fieldName];
		if (value === undefined || value === null) continue;

		const duplicate = existingData.find(
			(row) => row[fieldName] === value && row["id"] !== excludeId,
		);

		const pendingSet = pending?.fields.get(fieldName);
		const claimedInBatch = pendingSet?.has(value);

		if (duplicate || claimedInBatch) {
			throwUniqueConstraintField({
				field: fieldName,
				value,
				adapter: "json",
				table: schema.tableName ?? "unknown",
			});
		}

		if (pending) {
			if (!pendingSet) pending.fields.set(fieldName, new Set([value]));
			else pendingSet.add(value);
		}
	}

	// 2. Check unique indexes
	if (!schema.indexes) return;

	for (const index of schema.indexes) {
		if (!index.unique) continue;

		// Relations are indexed by their foreign key
		const columns = index.fields.map((f) => getColumnName(schema.fields, f));
		const indexValues = columns.map((column) => newData[column]);

		if (indexValues.some((v) => v === undefined || v === null)) continue;

		const duplicate = existingData.find(
			(row) =>
				columns.every((column) => row[column] === newData[column]) &&
				row["id"] !== excludeId,
		);

		const indexKey = index.fields.join(" ");
		const compositeValue = JSON.stringify(indexValues);
		const pendingIndexSet = pending?.indexes.get(indexKey);
		const claimedInBatch = pendingIndexSet?.has(compositeValue);

		if (pending) {
			if (!pendingIndexSet) {
				pending.indexes.set(indexKey, new Set([compositeValue]));
			} else {
				pendingIndexSet.add(compositeValue);
			}
		}

		if (duplicate || claimedInBatch) {
			throwUniqueConstraintIndex({
				fields: index.fields,
				table: schema.tableName ?? "unknown",
				adapter: "json",
			});
		}
	}
}

/**
 * Check foreign key constraints before insert/update.
 * Validates that FK values reference existing records in target tables.
 */
export async function checkForeignKeyConstraints(
	schema: SchemaDefinition | undefined,
	data: Record<string, unknown>,
	adapter: JsonAdapter,
): Promise<void> {
	if (!schema?.fields) return;

	for (const [foreignKey, fieldDef] of Object.entries(schema.fields)) {
		const { references } = fieldDef as { references?: ForeignKeyReference };
		const fkValue = data[foreignKey];
		if (!references || fkValue === undefined || fkValue === null) continue;

		const targetData = await adapter.getCachedTable(references.table);
		if (!targetData) continue;

		if (!targetData.data.some((row) => row["id"] === fkValue)) {
			const target = await adapter.getSchemaByTableName(references.table);
			throwForeignKeyConstraint({
				foreignKey,
				value: fkValue,
				targetModel: target?.name ?? references.table,
				table: schema.tableName ?? "unknown",
				adapter: "json",
			});
		}
	}
}

type FkDependency = {
	tableName: string;
	fieldName: string;
	onDelete: NonNullable<ForeignKeyReference["onDelete"]>;
};

/**
 * Find all FK fields across all tables that reference the given table.
 */
async function findFkDependencies(
	targetTable: string,
	adapter: JsonAdapter,
): Promise<FkDependency[]> {
	const allTables = await adapter.getTables();
	const deps: FkDependency[] = [];

	for (const tableName of allTables) {
		const schema = await adapter.getSchemaByTableName(tableName);
		if (!schema?.fields) continue;

		for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
			if (fieldDef.type !== "number" && fieldDef.type !== "uuid") continue;

			const numField = fieldDef as { references?: ForeignKeyReference };
			const ref = numField.references;
			if (!ref || ref.table !== targetTable) continue;

			const onDelete = ref.onDelete ?? "setNull";
			deps.push({ tableName, fieldName, onDelete });
		}
	}

	return deps;
}

/**
 * Apply ON DELETE actions for the JSON adapter before deleting rows.
 * Mimics SQL FK ON DELETE behavior: restrict, setNull, cascade.
 *
 * Must be called BEFORE the actual delete. It can change the table that is
 * deleted from as well, so read that one again afterwards.
 * Uses adapter.executeQuery for transaction safety.
 */
export async function applyOnDeleteActions(
	targetTable: string,
	idsToDelete: ReadonlyArray<IdValue>,
	adapter: JsonAdapter,
	queryOptions?: ExecuteQueryOptions,
): Promise<void> {
	if (idsToDelete.length === 0) return;

	const deps = await findFkDependencies(targetTable, adapter);
	if (deps.length === 0) return;

	const deleting = new Set(queryOptions?.deleting);
	for (const id of idsToDelete) deleting.add(`${targetTable}:${id}`);

	// Pass 1: Check restrict constraints
	for (const dep of deps) {
		if (dep.onDelete !== "restrict") continue;

		const tableData = await adapter.getCachedTable(dep.tableName);
		if (!tableData) continue;

		const hasReference = tableData.data.some((row) =>
			idsToDelete.includes(row[dep.fieldName] as IdValue),
		);

		if (hasReference) {
			throw new DatrixAdapterError(
				`Cannot delete from '${targetTable}': referenced by '${dep.tableName}.${dep.fieldName}' with ON DELETE RESTRICT`,
				{
					adapter: "json",
					code: "ADAPTER_FOREIGN_KEY_CONSTRAINT",
					operation: "query",
					context: {
						table: targetTable,
						referencedBy: `${dep.tableName}.${dep.fieldName}`,
					},
					suggestion: `Remove or update referencing rows in '${dep.tableName}' before deleting from '${targetTable}'`,
				},
			);
		}
	}

	// Pass 2: Apply setNull
	for (const dep of deps) {
		if (dep.onDelete !== "setNull") continue;

		await adapter.executeQueryWithOptions(
			{
				type: "update",
				table: dep.tableName,
				where: { [dep.fieldName]: { $in: idsToDelete } },
				data: { [dep.fieldName]: null },
			},
			queryOptions,
		);
	}

	// Pass 3: Apply cascade (recursive - child deletes trigger their own onDelete)
	for (const dep of deps) {
		if (dep.onDelete !== "cascade") continue;

		const tableData = await adapter.getCachedTable(dep.tableName);
		if (!tableData) continue;

		const childIds = tableData.data
			.filter((row) => idsToDelete.includes(row[dep.fieldName] as IdValue))
			.map((row) => row["id"] as IdValue)
			.filter((id) => !deleting.has(`${dep.tableName}:${id}`));

		if (childIds.length === 0) continue;

		// The delete of the children applies their own onDelete
		await adapter.executeQueryWithOptions(
			{
				type: "delete",
				table: dep.tableName,
				where: { id: { $in: childIds } },
			},
			{ ...queryOptions, deleting },
		);
	}
}

/**
 * Apply SELECT recursively (preserves populated fields).
 * Ensures nested populate selects are applied to related data.
 */
export function applySelectRecursive<T extends DatrixEntry>(
	rows: T[],
	select?: QuerySelectObject<T>["select"],
	populate?: QuerySelectObject<T>["populate"],
): Partial<T>[] {
	if (!rows || rows.length === 0) {
		return rows;
	}

	let result = rows as Partial<T>[];

	if (select && (select as unknown as string) !== "*") {
		const fieldsToKeep = new Set(select as unknown as (keyof T)[]);

		if (populate) {
			for (const relationName of Object.keys(populate)) {
				fieldsToKeep.add(relationName as keyof T);
			}
		}

		result = rows.map((row) => {
			const projected: Partial<T> = {};
			for (const field of fieldsToKeep) {
				// A field that was never set has no key in the stored row
				projected[field] = row[field] ?? (null as T[keyof T]);
			}
			return projected;
		});
	}

	if (populate) {
		for (const [relationName, options] of Object.entries(populate)) {
			if (typeof options === "boolean") continue;

			const nestedSelect = options === "*" ? "*" : options.select;
			const nestedPopulate = options === "*" ? undefined : options.populate;

			for (const row of result) {
				const relationValue = row[relationName as keyof T] as T;
				if (!relationValue) continue;

				if (Array.isArray(relationValue)) {
					row[relationName as keyof T] = applySelectRecursive<T>(
						relationValue,
						nestedSelect,
						nestedPopulate,
					) as T[keyof T];
				} else {
					row[relationName as keyof T] = applySelectRecursive<T>(
						[relationValue],
						nestedSelect,
						nestedPopulate,
					)[0] as T[keyof T];
				}
			}
		}
	}

	return result;
}
