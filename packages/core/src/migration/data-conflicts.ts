/**
 * Data conflicts: schema changes that are valid on their own but cannot be
 * applied to the rows a table already holds.
 *
 * They are looked up before the first DDL statement, because a failure
 * halfway cannot be undone on MySQL.
 */

import type {
	AlterOperation,
	RowSummary,
	StructureInspector,
} from "../types/adapter";
import type { IdValue } from "../types/core/entry";
import type { MigrationOperation } from "../types/core/migration";
import type { FieldDefinition, SchemaDefinition } from "../types/core/schema";
import { getFieldReference, isSameReference } from "./structure";

export const ROW_SAMPLE_SIZE = 5;

/**
 * - `set_null`: clear the values that point at a missing record
 * - `assign`: write one existing record's id into every affected row
 */
export type DataConflictAction = "set_null" | "assign";

/**
 * A foreign key column whose rows do not satisfy its new definition.
 */
export interface DataConflict {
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

const NO_ROWS: RowSummary = { count: 0, sampleIds: [] };

/** e.g. `7 row(s) (ids: 1, 2, 3, 4, 5, ...)` */
export function describeRows({ count, sampleIds }: RowSummary): string {
	const more = count > sampleIds.length ? ", ..." : "";
	return `${count} row(s) (ids: ${sampleIds.join(", ")}${more})`;
}

/**
 * Check one added or modified column against the existing rows.
 */
export async function findDataConflict(
	foreignKeys: NonNullable<StructureInspector["foreignKeys"]>,
	change: {
		readonly tableName: string;
		readonly column: string;
		/** Absent when the column is being added */
		readonly oldDefinition?: FieldDefinition;
		readonly newDefinition: FieldDefinition;
		/** Schema the table will have */
		readonly schema?: SchemaDefinition | undefined;
		/** Current name of the referenced table, or null if it does not exist yet */
		readonly currentTarget: string | null;
	},
): Promise<DataConflict | null> {
	const { tableName, column, oldDefinition, newDefinition, schema } = change;
	const references = getFieldReference(newDefinition);
	if (!references) return null;

	const required = newDefinition.required ?? false;
	let emptyRows = NO_ROWS;
	let orphanedRows = NO_ROWS;

	if (!oldDefinition) {
		if (required) {
			emptyRows = await foreignKeys.findRows(
				tableName,
				{ kind: "all" },
				ROW_SAMPLE_SIZE,
			);
		}
	} else {
		if (required && !oldDefinition.required) {
			emptyRows = await foreignKeys.findRows(
				tableName,
				{ kind: "null", column },
				ROW_SAMPLE_SIZE,
			);
		}
		if (!isSameReference(getFieldReference(oldDefinition), references)) {
			orphanedRows = await foreignKeys.findRows(
				tableName,
				change.currentTarget === null
					? { kind: "notNull", column }
					: {
							kind: "orphan",
							column,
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
		!isUniqueColumn(column, newDefinition, schema) &&
		(await foreignKeys.findRows(change.currentTarget, { kind: "all" }, 1))
			.count > 0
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

/** One id cannot be written into several rows of a unique column */
function isUniqueColumn(
	column: string,
	definition: FieldDefinition,
	schema: SchemaDefinition | undefined,
): boolean {
	if ("unique" in definition && definition.unique) return true;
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
