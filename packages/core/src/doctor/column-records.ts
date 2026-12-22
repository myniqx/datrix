import { ROW_SAMPLE_SIZE, describeRows } from "../migration/data-conflicts";
import { getFieldReference } from "../migration/structure";
import type { AlterOperation } from "../types/adapter";
import type { DoctorCheck, DoctorIssue } from "./types";

/**
 * Every column recorded in `_datrix` must exist, and every column the schema
 * declares must be recorded once it exists.
 *
 * MySQL cannot roll back DDL: a migration that fails halfway leaves columns
 * added or dropped without a record, and every following migration repeats
 * that step ("Duplicate column name", "Can't DROP COLUMN").
 */
export const columnRecordsCheck: DoctorCheck = {
	id: "column-records",
	title: "Column records",

	async detect({ adapter, inspector, tables }) {
		const issues: DoctorIssue[] = [];

		for (const { name: table, schema, stored, columns } of tables) {
			if (!columns) continue;

			for (const [column, field] of Object.entries(stored.fields)) {
				if (field.type === "relation" || columns.has(column)) continue;
				issues.push({
					check: "column-records",
					table,
					message: `column '${column}' is recorded in _datrix but missing in the database`,
					fixDescription:
						"remove the record (datrix migrate recreates the column if the schema still declares it)",
					fix: () =>
						adapter.alterTable(table, [
							{ type: "dropMetaField", field: column },
						]),
				});
			}

			for (const [column, field] of Object.entries(schema.fields)) {
				if (
					field.type === "relation" ||
					column in stored.fields ||
					!columns.has(column)
				) {
					continue;
				}

				const base = {
					check: "column-records",
					table,
					message: `column '${column}' exists in the database but is not recorded in _datrix`,
				};
				// modifyColumn also brings type, NOT NULL and constraint in line
				const record: AlterOperation = {
					type: "modifyColumn",
					column,
					newDefinition: field,
				};
				const fixDescription = "record the column as the schema declares it";
				const references = getFieldReference(field);
				const orphans =
					references &&
					inspector.foreignKeys &&
					(await adapter.tableExists(references.table))
						? await inspector.foreignKeys.findRows(
								table,
								{ kind: "orphan", column, references },
								ROW_SAMPLE_SIZE,
							)
						: undefined;

				if (!references || !orphans || orphans.count === 0) {
					issues.push({
						...base,
						fixDescription,
						fix: () => adapter.alterTable(table, [record]),
					});
					continue;
				}

				const details = [`${describeRows(orphans)} point at a missing record`];
				if (references.onDelete === "setNull" && !field.required) {
					issues.push({
						...base,
						details,
						needsNullOrphans: true,
						fixDescription: `set '${column}' to NULL on these rows and ${fixDescription}`,
						fix: () =>
							adapter.alterTable(table, [
								{
									type: "fillForeignKey",
									column,
									references,
									value: null,
									includeEmpty: false,
								},
								record,
							]),
					});
				} else {
					issues.push({
						...base,
						details: [
							...details,
							"Correct these rows and run doctor again, or drop the column manually and run datrix migrate.",
						],
					});
				}
			}
		}

		return issues;
	},
};
