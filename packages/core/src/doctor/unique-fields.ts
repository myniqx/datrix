import {
	ROW_SAMPLE_SIZE,
	describeDuplicates,
	maskDuplicates,
} from "../migration/data-conflicts";
import { isUniqueColumn } from "../migration/structure";
import type { DoctorCheck, DoctorIssue } from "./types";

/**
 * Every field `_datrix` records as `unique` must be backed by a unique index.
 *
 * Versions up to 0.3.2 did not create one on MongoDB, nor on MySQL / MariaDB
 * when an existing field became unique.
 */
export const uniqueFieldsCheck: DoctorCheck = {
	id: "unique-fields",
	title: "Unique fields",

	async detect({ adapter, inspector, tables }) {
		if (!inspector) return [];
		const issues: DoctorIssue[] = [];

		for (const { name: table, schema, stored, columns } of tables) {
			const unique = Object.entries(stored.fields).flatMap(([column, field]) =>
				// migrate is about to drop the column or its constraint otherwise
				isUniqueColumn(field) &&
				isUniqueColumn(schema.fields[column]) &&
				// reported by the column check
				(!columns || columns.has(column))
					? [column]
					: [],
			);
			if (unique.length === 0) continue;

			const physical = await inspector.getIndexes(table);
			for (const column of unique) {
				if (
					physical.some(
						(index) =>
							index.unique &&
							index.fields.length === 1 &&
							index.fields[0] === column,
					)
				) {
					continue;
				}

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
