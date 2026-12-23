import {
	ROW_SAMPLE_SIZE,
	describeDuplicates,
	maskDuplicates,
} from "../migration/data-conflicts";
import { isUniqueColumn } from "../migration/structure";
import { findTooStrictIndexes } from "./index-records";
import type { PhysicalIndex } from "../types/adapter";
import type { DoctorCheck, DoctorIssue, DoctorTable } from "./types";

/** Unique columns without a unique index in `physical` */
export function findUnenforcedColumns(
	{ schema, stored, columns }: DoctorTable,
	physical: readonly PhysicalIndex[],
): readonly string[] {
	return Object.entries(stored.fields).flatMap(([column, field]) =>
		// migrate is about to drop the column or its constraint otherwise
		isUniqueColumn(field) &&
		isUniqueColumn(schema.fields[column]) &&
		// reported by the column check
		(!columns || columns.has(column)) &&
		!physical.some(
			({ unique, fields }) =>
				unique && fields.length === 1 && fields[0] === column,
		)
			? [column]
			: [],
	);
}

/**
 * Every field `_datrix` records as `unique` must be backed by a unique index.
 *
 * Versions up to 0.3.2 did not create one on MongoDB, nor on MySQL / MariaDB
 * when an existing field became unique. On MongoDB they also created unique
 * `indexes` that take rows without a value for equal, unlike SQL.
 */
export const uniqueFieldsCheck: DoctorCheck = {
	id: "unique-fields",
	title: "Unique fields",

	async detect({ adapter, inspector, tables }) {
		if (!inspector) return [];
		const issues: DoctorIssue[] = [];

		for (const { name: table, stored } of tables) {
			if (!stored.indexes?.some((index) => index.unique)) continue;
			const physical = await inspector.getIndexes(table);
			for (const { index, existing } of findTooStrictIndexes(
				stored,
				physical,
			)) {
				issues.push({
					check: "unique-fields",
					table,
					message: `unique index '${existing.name}' allows only one row without a value in ${index.fields.map((field) => `'${field}'`).join(" + ")}`,
					fixDescription: "create the index again, without such rows",
					fix: async () => {
						await adapter.dropIndex(table, existing.name);
						await adapter.addIndex(table, index);
					},
				});
			}
		}

		for (const entry of tables) {
			const { name: table, schema } = entry;
			if (findUnenforcedColumns(entry, []).length === 0) continue;

			const physical = await inspector.getIndexes(table);
			for (const column of findUnenforcedColumns(entry, physical)) {
				const base = {
					check: "unique-fields",
					table,
					message: `'${column}' is unique, but the database does not enforce it`,
				};
				const duplicates = await adapter.findDuplicates!(
					table,
					[column],
					ROW_SAMPLE_SIZE,
				);
				if (duplicates.count > 0) {
					issues.push({
						...base,
						details: [
							`${duplicates.count} value(s) occur more than once: ${describeDuplicates(maskDuplicates(duplicates, [column], schema))}`,
							"Correct or delete these rows manually, then run doctor again.",
						],
					});
					continue;
				}
				issues.push({
					...base,
					fixDescription: "create the unique index",
					fix: () => adapter.alterTable(table, [{ type: "setUnique", column }]),
				});
			}
		}

		return issues;
	},
};
