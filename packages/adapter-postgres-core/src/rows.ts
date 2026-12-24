import type { IdValue, RowFilter, RowSummary } from "@datrix/core";

import type { PgRunner } from "./driver";
import { buildUnmatchedCondition } from "./foreign-key";
import type { PostgresQueryTranslator } from "./query-translator";

/**
 * Rows of a table selected by the state of one column.
 */
export async function findRows(
	runner: PgRunner,
	translator: PostgresQueryTranslator,
	tableName: string,
	filter: RowFilter,
	sampleSize: number,
): Promise<RowSummary> {
	const rows = `FROM ${translator.escapeIdentifier(tableName)} t WHERE ${condition(translator, filter)}`;
	const params = filter.kind === "id" ? [filter.id] : [];
	const total = await runner.query<{ count: string }>(
		`SELECT COUNT(*) AS "count" ${rows}`,
		params,
	);
	const count = Number(total.rows[0]!.count);
	if (count === 0) return { count, sampleIds: [] };

	const sample = await runner.query<{ id: IdValue }>(
		`SELECT t."id" AS "id" ${rows} ORDER BY t."id" LIMIT ${sampleSize}`,
		params,
	);
	return { count, sampleIds: sample.rows.map((row) => row.id) };
}

/** Columns as they are stored, ordered by id */
export async function readRows(
	runner: PgRunner,
	translator: PostgresQueryTranslator,
	tableName: string,
	columns: readonly string[],
	after: IdValue | undefined,
	limit: number,
): Promise<readonly Record<string, unknown>[]> {
	const names = [...new Set(["id", ...columns])]
		.map((name) => translator.escapeIdentifier(name))
		.join(", ");
	const { rows } = await runner.query<Record<string, unknown>>(
		`SELECT ${names} FROM ${translator.escapeIdentifier(tableName)}
		 ${after === undefined ? "" : `WHERE "id" > $1`} ORDER BY "id" LIMIT ${limit}`,
		after === undefined ? [] : [after],
	);
	return rows;
}

/** Condition on the table aliased as `t` */
function condition(
	translator: PostgresQueryTranslator,
	filter: RowFilter,
): string {
	switch (filter.kind) {
		case "all":
			return "TRUE";
		case "id":
			return `t."id" = $1`;
		case "null":
			return `t.${translator.escapeIdentifier(filter.column)} IS NULL`;
		case "notNull":
			return `t.${translator.escapeIdentifier(filter.column)} IS NOT NULL`;
		case "orphan":
			return buildUnmatchedCondition(
				translator,
				filter.column,
				filter.references,
				false,
			);
	}
}
