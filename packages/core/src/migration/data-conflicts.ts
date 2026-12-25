/**
 * Data conflicts: schema changes that are valid on their own but cannot be
 * applied to the rows a table already holds.
 *
 * They are looked up before the first DDL statement, because a failure
 * halfway cannot be undone on MySQL.
 */

import type {
	AlterOperation,
	DatabaseAdapter,
	DuplicateSummary,
	RowSummary,
} from "../types/adapter";
import type { IdValue } from "../types/core/entry";
import type { MigrationOperation } from "../types/core/migration";
import type { FieldDefinition, SchemaDefinition } from "../types/core/schema";
import {
	describeFieldValue,
	findFilledDuplicates,
	MASK,
	type UniqueColumn,
} from "./missing-values";
import {
	getFieldReference,
	isSameReference,
	isUniqueColumn,
} from "./structure";
import type { TypeChange } from "./type-changes";

export const ROW_SAMPLE_SIZE = 5;

/**
 * - `set_null`: clear the values that point at a missing record, or do not fit
 * - `assign`: write one existing record's id into every affected row
 * - `fill`: write one value into every row without one
 */
export type DataConflictAction = "set_null" | "assign" | "fill";

export type DataConflict =
	| ForeignKeyConflict
	| DuplicateConflict
	| MissingValueConflict
	| UnfitValueConflict;

/**
 * A foreign key column whose rows do not satisfy its new definition.
 */
export interface ForeignKeyConflict {
	readonly kind: "foreign_key";
	/** `<table>.<column>` */
	readonly id: string;
	readonly tableName: string;
	readonly column: string;
	/** Table the column will reference */
	readonly targetTable: string;
	/** Rows left without a value while the relation is required */
	readonly emptyRows: RowSummary;
	/** Rows pointing at a record the target table does not have */
	readonly orphanedRows: RowSummary;
	readonly message: string;
	/** Empty when the rows can only be corrected by hand */
	readonly possibleActions: readonly DataConflictAction[];
}

/**
 * Columns that become unique while several rows share a value. Which of these
 * rows is right cannot be decided here, so there are never possible actions.
 */
export interface DuplicateConflict {
	readonly kind: "duplicate";
	/** `unique:<table>.<columns>` */
	readonly id: string;
	readonly tableName: string;
	readonly columns: readonly string[];
	/** Values of `sensitive` fields are masked */
	readonly duplicates: DuplicateSummary;
	/**
	 * Columns whose empty rows get a value in this migration, if that is the
	 * reason. Another value can solve it.
	 */
	readonly filled?: readonly string[];
	readonly message: string;
	readonly possibleActions: readonly DataConflictAction[];
}

/** A field that becomes required while rows have no value for it */
export interface MissingValueConflict {
	readonly kind: "missing_value";
	/** `<table>.<column>` */
	readonly id: string;
	readonly tableName: string;
	readonly column: string;
	/** The field as it will be, which the value has to fit */
	readonly definition: FieldDefinition;
	readonly emptyRows: RowSummary;
	readonly message: string;
	/** Empty if the field is unique and several rows need a value */
	readonly possibleActions: readonly DataConflictAction[];
}

/** Values that cannot be converted to the new type of their field */
export interface UnfitValueConflict {
	readonly kind: "unfit_value";
	/** `values:<table>.<column>` */
	readonly id: string;
	readonly tableName: string;
	readonly column: string;
	readonly rows: RowSummary;
	/** Of the rows in `rows.sampleIds`, masked for `sensitive` fields */
	readonly values: readonly unknown[];
	readonly message: string;
	/** Empty if the field is required */
	readonly possibleActions: readonly DataConflictAction[];
}

const NO_ROWS: RowSummary = { count: 0, sampleIds: [] };

/** e.g. `7 row(s) (ids: 1, 2, 3, 4, 5, ...)` */
export function describeRows({ count, sampleIds }: RowSummary): string {
	const more = count > sampleIds.length ? ", ..." : "";
	return `${count} row(s) (ids: ${sampleIds.join(", ")}${more})`;
}

/** e.g. `"a@x.io" in 2 row(s) (ids: 1, 4); "b@x.io" in ..., ...` */
export function describeDuplicates({
	count,
	samples,
}: DuplicateSummary): string {
	const more = count > samples.length ? "; ..." : "";
	return (
		samples
			.map(
				({ values, rows }) =>
					`${values.map((v) => JSON.stringify(v)).join(" + ")} in ${describeRows(rows)}`,
			)
			.join("; ") + more
	);
}

/**
 * Check columns that become unique against the existing rows.
 */
export async function findDuplicateConflict(
	adapter: DatabaseAdapter,
	change: {
		readonly tableName: string;
		/** Current names, which a pending rename may change */
		readonly currentTable: string;
		readonly currentColumns: readonly string[];
		readonly columns: readonly string[];
		readonly schema: SchemaDefinition | undefined;
	},
): Promise<DuplicateConflict | null> {
	const { tableName, columns, schema } = change;
	const found = await adapter.findDuplicates!(
		change.currentTable,
		change.currentColumns,
		ROW_SAMPLE_SIZE,
	);
	if (found.count === 0) return null;
	const duplicates = maskDuplicates(found, columns, schema);
	return duplicateConflict(
		tableName,
		columns,
		duplicates,
		`${quoteColumns(columns)} must be unique, but ${found.count} value(s) occur more than once: ${describeDuplicates(duplicates)}`,
	);
}

/**
 * Check a new unique column, whose default is written into every row.
 */
export async function findDefaultConflict(
	adapter: DatabaseAdapter,
	tableName: string,
	currentTable: string,
	column: string,
	definition: FieldDefinition,
): Promise<DuplicateConflict | null> {
	const { default: value } = definition;
	if (value === undefined || value === null || typeof value === "function") {
		return null;
	}
	const counted = await adapter.executeQuery({
		type: "count",
		table: currentTable,
	});
	const count = counted.metadata.count ?? 0;
	if (count < 2) return null;

	const { rows } = await adapter.executeQuery({
		type: "select",
		table: currentTable,
		select: ["id"],
		orderBy: [{ field: "id", direction: "asc" }],
		limit: ROW_SAMPLE_SIZE,
	});
	const summary = { count, sampleIds: rows.map((row) => row.id as IdValue) };
	const shown = definition.sensitive ? MASK : value;
	return duplicateConflict(
		tableName,
		[column],
		{ count: 1, samples: [{ values: [shown], rows: summary }] },
		`${quoteColumns([column])} must be unique, but its default ${JSON.stringify(shown)} would be written into ${describeRows(summary)}`,
	);
}

/** Describe the rows without a value for a field that becomes required */
export function missingValueConflict(
	tableName: string,
	column: string,
	definition: FieldDefinition,
	schema: SchemaDefinition | undefined,
	emptyRows: RowSummary,
): MissingValueConflict {
	const canFill =
		emptyRows.count === 1 || !isInUniqueColumn(column, definition, schema);
	return {
		kind: "missing_value",
		id: `${tableName}.${column}`,
		tableName,
		column,
		definition,
		emptyRows,
		message:
			`'${column}' is required, but ${describeRows(emptyRows)} would have no value` +
			(canFill
				? ""
				: ". It is also unique, so one value cannot be used for all of them: " +
					"migrate it as optional first, give every row its own value, then make it required"),
		possibleActions: canFill ? ["fill"] : [],
	};
}

/** Describe the rows with a value the new definition has no place for */
export function unfitValueConflict(
	{ tableName, column, oldDefinition, newDefinition }: TypeChange,
	rows: RowSummary,
	found: readonly unknown[],
): UnfitValueConflict {
	const isSensitive = oldDefinition.sensitive || newDefinition.sensitive;
	const values = isSensitive ? found.map(() => MASK) : found;
	const shown = values.map(describeStoredValue).join(", ");
	const more = rows.count > values.length ? ", ..." : "";
	return {
		kind: "unfit_value",
		id: `values:${tableName}.${column}`,
		tableName,
		column,
		rows,
		values,
		message:
			`'${column}' has to be ${describeFieldValue(newDefinition)}` +
			(newDefinition.type === "string" && newDefinition.maxLength !== undefined
				? ` with at most ${newDefinition.maxLength} characters`
				: "") +
			`, but the value of ${describeRows(rows)} does not fit: ${shown}${more}`,
		possibleActions: newDefinition.required ? [] : ["set_null"],
	};
}

const MAX_SHOWN_LENGTH = 60;

function describeStoredValue(value: unknown): string {
	const text = JSON.stringify(value) ?? String(value);
	return text.length > MAX_SHOWN_LENGTH
		? `${text.slice(0, MAX_SHOWN_LENGTH)}...`
		: text;
}

/** Describe rows that become equal once their values are converted */
export function convertedConflict(
	tableName: string,
	columns: readonly string[],
	schema: SchemaDefinition | undefined,
	removed: boolean,
	found: DuplicateSummary,
): DuplicateConflict {
	const duplicates = maskDuplicates(found, columns, schema);
	return duplicateConflict(
		tableName,
		columns,
		duplicates,
		`${quoteColumns(columns)} must be unique, but ${found.count} value(s) would occur more than once after the change of type: ${describeDuplicates(duplicates)}` +
			(removed ? REMOVED_LATER : ""),
	);
}

const REMOVED_LATER =
	". This constraint is removed, but only after the values are written: remove it in a migration of its own first";

/**
 * Check a unique constraint on columns that get values in this migration.
 */
export async function findFilledConflict(
	adapter: DatabaseAdapter,
	change: {
		readonly tableName: string;
		readonly currentTable: string;
		readonly columns: readonly (UniqueColumn & { readonly name: string })[];
		readonly schema: SchemaDefinition | undefined;
		/** The constraint goes away in this migration */
		readonly removed: boolean;
	},
): Promise<DuplicateConflict | null> {
	const { tableName, schema } = change;
	const found = await findFilledDuplicates(
		adapter,
		change.currentTable,
		change.columns,
		ROW_SAMPLE_SIZE,
	);
	if (found.count === 0) return null;
	const columns = change.columns.map(({ name }) => name);
	const written = change.columns.flatMap(({ name, fill }) =>
		fill ? [name] : [],
	);
	const duplicates = maskDuplicates(found, columns, schema);
	const conflict = duplicateConflict(
		tableName,
		columns,
		duplicates,
		`${quoteColumns(columns)} must be unique, but with the value for the empty rows of ${quoteColumns(written)}, ${found.count} value(s) would occur more than once: ${describeDuplicates(duplicates)}` +
			(change.removed ? REMOVED_LATER : ""),
	);
	return { ...conflict, filled: written };
}

function duplicateConflict(
	tableName: string,
	columns: readonly string[],
	duplicates: DuplicateSummary,
	message: string,
): DuplicateConflict {
	return {
		kind: "duplicate",
		id: `unique:${tableName}.${columns.join("+")}`,
		tableName,
		columns,
		duplicates,
		message,
		possibleActions: [],
	};
}

const quoteColumns = (columns: readonly string[]): string =>
	columns.map((column) => `'${column}'`).join(" + ");

/** The column of a `sensitive` relation is as secret as the relation */
function isSensitiveColumn(
	schema: SchemaDefinition | undefined,
	column: string,
): boolean {
	return Object.entries(schema?.fields ?? {}).some(
		([name, field]) =>
			field.sensitive === true &&
			(name === column ||
				(field.type === "relation" &&
					field.kind === "belongsTo" &&
					field.foreignKey === column)),
	);
}

/** Values end up in terminals and logs */
export function maskDuplicates(
	duplicates: DuplicateSummary,
	columns: readonly string[],
	schema: SchemaDefinition | undefined,
): DuplicateSummary {
	const hidden = columns.map((column) => isSensitiveColumn(schema, column));
	return {
		...duplicates,
		samples: duplicates.samples.map((sample) => ({
			...sample,
			values: sample.values.map((v, i) => (hidden[i] ? MASK : v)),
		})),
	};
}

/**
 * Check one added or modified column against the existing rows.
 */
export async function findDataConflict(
	adapter: DatabaseAdapter,
	change: {
		readonly tableName: string;
		readonly column: string;
		/** Current names, which a pending rename may change */
		readonly currentTable: string;
		readonly currentColumn: string;
		/** Absent when the column is being added */
		readonly oldDefinition?: FieldDefinition;
		readonly newDefinition: FieldDefinition;
		/** Schema the table will have */
		readonly schema?: SchemaDefinition | undefined;
		/** Current name of the referenced table, or null if it does not exist yet */
		readonly currentTarget: string | null;
	},
): Promise<ForeignKeyConflict | null> {
	const { tableName, column, oldDefinition, newDefinition, schema } = change;
	const { currentTable, currentColumn } = change;
	const references = getFieldReference(newDefinition);
	if (!references) return null;

	const required = newDefinition.required ?? false;
	let emptyRows = NO_ROWS;
	let orphanedRows = NO_ROWS;

	if (!oldDefinition) {
		if (required) {
			emptyRows = await adapter.findRows!(
				currentTable,
				{ kind: "all" },
				ROW_SAMPLE_SIZE,
			);
		}
	} else {
		if (required && !oldDefinition.required) {
			emptyRows = await adapter.findRows!(
				currentTable,
				{ kind: "null", column: currentColumn },
				ROW_SAMPLE_SIZE,
			);
		}
		if (!isSameReference(getFieldReference(oldDefinition), references)) {
			orphanedRows = await adapter.findRows!(
				currentTable,
				change.currentTarget === null
					? { kind: "notNull", column: currentColumn }
					: {
							kind: "orphan",
							column: currentColumn,
							references: { ...references, table: change.currentTarget },
						},
				ROW_SAMPLE_SIZE,
			);
		}
	}

	if (emptyRows.count === 0 && orphanedRows.count === 0) return null;

	const possibleActions: DataConflictAction[] = [];
	if (!required) possibleActions.push("set_null");
	if (
		change.currentTarget !== null &&
		!schema?._isJunctionTable &&
		!isInUniqueColumn(column, newDefinition, schema) &&
		(await adapter.findRows!(change.currentTarget, { kind: "all" }, 1)).count >
			0
	) {
		possibleActions.push("assign");
	}

	const problems: string[] = [];
	if (emptyRows.count > 0) {
		problems.push(
			`'${column}' is required, but ${describeRows(emptyRows)} would have no value`,
		);
	}
	if (orphanedRows.count > 0) {
		problems.push(
			`${describeRows(orphanedRows)} have a '${column}' that does not exist in '${references.table}'`,
		);
	}

	return {
		kind: "foreign_key",
		id: `${tableName}.${column}`,
		tableName,
		column,
		targetTable: references.table,
		emptyRows,
		orphanedRows,
		message: problems.join("; "),
		possibleActions,
	};
}

/** One value cannot be written into several rows of a unique column */
function isInUniqueColumn(
	column: string,
	definition: FieldDefinition,
	schema: SchemaDefinition | undefined,
): boolean {
	if (isUniqueColumn(definition)) return true;
	return (schema?.indexes ?? []).some((index) => {
		if (!index.unique || index.fields.length !== 1) return false;
		const name = index.fields[0]!;
		const field = schema?.fields[name];
		return (
			name === column ||
			(field?.type === "relation" && field.foreignKey === column)
		);
	});
}

/**
 * Correct the rows on the way to the new column definition: relax the column
 * (nullable, no constraint), fill it, then apply the real definition.
 */
export function applyConflictResolutions(
	operations: readonly MigrationOperation[],
	resolutions: ReadonlyMap<string, IdValue | null>,
): readonly MigrationOperation[] {
	return operations.flatMap((operation): MigrationOperation[] => {
		if (operation.type !== "alterTable") return [operation];
		const { tableName } = operation;

		return operation.operations.flatMap((op): MigrationOperation[] => {
			const alter = (...ops: AlterOperation[]): MigrationOperation => ({
				type: "alterTable",
				tableName,
				operations: ops,
			});
			if (op.type !== "addColumn" && op.type !== "modifyColumn") {
				return [alter(op)];
			}
			const value = resolutions.get(`${tableName}.${op.column}`);
			const definition =
				op.type === "addColumn" ? op.definition : op.newDefinition;
			if (
				value === undefined ||
				(definition.type !== "number" && definition.type !== "uuid") ||
				!definition.references
			) {
				return [alter(op)];
			}

			const { references, ...plain } = definition;
			const relaxed: FieldDefinition = { ...plain, required: false };
			// Separate operations: adapters compare a modified column with its
			// recorded definition, which is only updated between them
			return [
				alter(
					op.type === "addColumn"
						? { ...op, definition: relaxed }
						: { ...op, newDefinition: relaxed },
					{
						type: "fillForeignKey",
						column: op.column,
						references,
						value,
						includeEmpty: definition.required ?? false,
					},
				),
				alter({
					type: "modifyColumn",
					column: op.column,
					newDefinition: definition,
				}),
			];
		});
	});
}
