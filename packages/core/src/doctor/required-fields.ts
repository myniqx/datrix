import { ROW_SAMPLE_SIZE, describeRows } from "../migration/data-conflicts";
import {
	findEmptyColumns,
	isRequiredColumn,
} from "../migration/missing-values";
import type { SchemaDefinition } from "../types/core/schema";
import type { DoctorCheck, DoctorIssue } from "./types";

/** The relation a foreign key column belongs to, or the field itself */
function fieldOfColumn(schema: SchemaDefinition, column: string): string {
	const relation = Object.entries(schema.fields).find(
		([, field]) =>
			field.type === "relation" &&
			field.kind === "belongsTo" &&
			field.foreignKey === column,
	);
	return relation?.[0] ?? column;
}

function describeRepair(
	schema: SchemaDefinition,
	field: string,
	ownValues: boolean,
): string {
	if (schema._isJunctionTable) {
		return "Such a row links nothing. Delete these rows, then run doctor again.";
	}
	// Only raw mode accepts a value for it
	const api = field === "createdAt" ? "datrix.raw" : "datrix";
	const where = `{ ${field}: { $null: true } }`;
	return ownValues
		? `Give each of these records its own value, as '${field}' is unique, then run doctor again. Find them with datrix.findMany("${schema.name}", { where: ${where} }).`
		: `Give these records a value or delete them, then run doctor again. E.g. ${api}.updateMany("${schema.name}", ${where}, { ${field}: ... }).`;
}

/**
 * Every row must have a value in a required field. Only the user knows which
 * one, so nothing is filled in.
 *
 * Versions up to 0.3.2 did not look at existing rows when a field became
 * required; MongoDB and json, which have no NOT NULL, left them empty.
 */
export const requiredFieldsCheck: DoctorCheck = {
	id: "required-fields",
	title: "Required fields",

	async detect({ adapter, inspector, tables }) {
		const issues: DoctorIssue[] = [];

		for (const { name: table, schema, stored, columns } of tables) {
			// Where only one of them says so, migrate has a change to make
			let required = Object.entries(stored.fields).flatMap(
				([column, definition]) => {
					const declared = schema.fields[column];
					return declared &&
						isRequiredColumn(definition) &&
						isRequiredColumn(declared) &&
						(!columns || columns.has(column))
						? [column]
						: [];
				},
			);
			if (required.length === 0) continue;
			if (inspector?.getNullableColumns) {
				const nullable = await inspector.getNullableColumns(table);
				required = required.filter((column) => nullable.includes(column));
			}

			const empty = await findEmptyColumns(
				adapter,
				table,
				required,
				ROW_SAMPLE_SIZE,
			);
			for (const [column, rows] of empty) {
				const field = fieldOfColumn(schema, column);
				const definition = schema.fields[column]!;
				const unique = "unique" in definition && definition.unique === true;
				issues.push({
					check: "required-fields",
					table,
					emptyField: field,
					message: `'${schema.name}.${field}' is required, but ${describeRows(rows)} have no value`,
					details: [describeRepair(schema, field, unique && rows.count > 1)],
				});
			}
		}

		return issues;
	},
};
