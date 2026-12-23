import type { Pool, RowDataPacket } from "mysql2/promise";
import type { IdValue, RowFilter, RowSummary } from "@datrix/core";

import { escapeIdentifier } from "./helpers";

/**
 * Rows of a table selected by the state of one column.
 */
export async function findRows(
	pool: Pool,
	tableName: string,
	filter: RowFilter,
	sampleSize: number,
): Promise<RowSummary> {
	const rows = `FROM ${escapeIdentifier(tableName)} t WHERE ${condition(filter)}`;
	const params = filter.kind === "id" ? [filter.id] : [];
	const [[total]] = await pool.execute<RowDataPacket[]>(
		`SELECT COUNT(*) AS total ${rows}`,
		params,
	);
	const count = Number(total!["total"]);
	if (count === 0) return { count, sampleIds: [] };

	const [sample] = await pool.execute<RowDataPacket[]>(
		`SELECT t.\`id\` AS id ${rows} ORDER BY t.\`id\` LIMIT ${sampleSize}`,
		params,
	);
	return { count, sampleIds: sample.map((row) => row["id"] as IdValue) };
}

/** Condition on the table aliased as `t` */
function condition(filter: RowFilter): string {
	switch (filter.kind) {
		case "all":
			return "TRUE";
		case "id":
			return "t.`id` = ?";
		case "null":
			return `t.${escapeIdentifier(filter.column)} IS NULL`;
		case "notNull":
			return `t.${escapeIdentifier(filter.column)} IS NOT NULL`;
		case "orphan": {
			const col = escapeIdentifier(filter.column);
			const refCol = escapeIdentifier(filter.references.column ?? "id");
			return `t.${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${escapeIdentifier(filter.references.table)} r WHERE r.${refCol} = t.${col})`;
		}
	}
}
