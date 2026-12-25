import { ROW_SAMPLE_SIZE } from "../migration/data-conflicts";
import type { DatrixEntry } from "../types/core/entry";
import type { WhereClause } from "../types/core/query-builder";
import type { DoctorCheck, DoctorIssue } from "./types";

const quote = (values: readonly string[]): string =>
	values.map((value) => `'${value}'`).join(", ");

/**
 * The database has to accept the enum values recorded in `_datrix`, and no
 * others.
 *
 * Versions up to 0.3.2 changed the record only: always on MySQL / MariaDB,
 * after a rename on PostgreSQL.
 */
export const enumValuesCheck: DoctorCheck = {
	id: "enum-values",
	title: "Enum values",

	async detect({ adapter, inspector, tables }) {
		const issues: DoctorIssue[] = [];
		if (!inspector?.getEnumChecks) return issues;

		for (const { name: table, stored, columns } of tables) {
			const enums = Object.entries(stored.fields).flatMap(([column, field]) =>
				field.type === "enum" && (!columns || columns.has(column))
					? [{ column, field }]
					: [],
			);
			if (enums.length === 0) continue;
			const checks = await inspector.getEnumChecks(table);

			for (const { column, field } of enums) {
				const accepted = checks.get(column);
				const refused = field.values.filter((v) => !accepted?.includes(v));
				const outdated = (accepted ?? []).filter(
					(value) => !field.values.includes(value),
				);
				if (accepted && refused.length === 0 && outdated.length === 0) continue;

				const problems = [
					...(accepted && refused.length > 0
						? [`refuses ${quote(refused)}`]
						: []),
					...(outdated.length > 0 ? [`still accepts ${quote(outdated)}`] : []),
				];
				const base = {
					check: "enum-values",
					table,
					message: accepted
						? `the database ${problems.join(" and ")} in '${column}'`
						: `the database does not check the values of '${column}'`,
				};

				const where = {
					[column]: { $nin: field.values, $null: false },
				} as unknown as WhereClause<DatrixEntry>;
				const { metadata } = await adapter.executeQuery<DatrixEntry>({
					type: "count",
					table,
					where,
				});
				if (metadata.count) {
					const { rows } = await adapter.executeQuery<DatrixEntry>({
						type: "select",
						table,
						select: ["id"],
						where,
						orderBy: [{ field: "id", direction: "asc" }],
						limit: ROW_SAMPLE_SIZE,
					});
					const more = metadata.count > rows.length ? ", ..." : "";
					issues.push({
						...base,
						details: [
							`${metadata.count} row(s) (ids: ${rows.map(({ id }) => id).join(", ")}${more}) have a value that is not in the list`,
							"Correct these rows and run doctor again.",
						],
					});
					continue;
				}
				issues.push({
					...base,
					fixDescription: `accept ${quote(field.values)} only`,
					fix: () =>
						adapter.alterTable(table, [
							{
								type: "modifyColumn",
								column,
								newDefinition: field,
								replaceEnumCheck: true,
							},
						]),
				});
			}
		}
		return issues;
	},
};
