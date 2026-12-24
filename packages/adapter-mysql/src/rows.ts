import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type {
	ForeignKeyReference,
	IdValue,
	RowFilter,
	RowSummary,
} from "@datrix/core";

import { getColumnCollation } from "./collation";
import { escapeIdentifier } from "./helpers";

/**
 * Rows of a table selected by the state of one column.
 */
export async function findRows(
	runner: Pool | PoolConnection,
	database: string,
	tableName: string,
	filter: RowFilter,
	sampleSize: number,
): Promise<RowSummary> {
	const rows = `FROM ${escapeIdentifier(tableName)} t WHERE ${await condition(runner, database, filter)}`;
	const params = filter.kind === "id" ? [filter.id] : [];
	const [[total]] = await runner.execute<RowDataPacket[]>(
		`SELECT COUNT(*) AS total ${rows}`,
		params,
	);
	const count = Number(total!["total"]);
	if (count === 0) return { count, sampleIds: [] };

	const [sample] = await runner.execute<RowDataPacket[]>(
		`SELECT t.\`id\` AS id ${rows} ORDER BY t.\`id\` LIMIT ${sampleSize}`,
		params,
	);
	return { count, sampleIds: sample.map((row) => row["id"] as IdValue) };
}

/** Columns as they are stored, ordered by id */
export async function readRows(
	runner: Pool | PoolConnection,
	tableName: string,
	columns: readonly string[],
	after: IdValue | undefined,
	limit: number,
): Promise<readonly Record<string, unknown>[]> {
	const names = [...new Set(["id", ...columns])]
		.map(escapeIdentifier)
		.join(", ");
	const id = escapeIdentifier("id");
	const [rows] = await runner.execute<RowDataPacket[]>(
		`SELECT ${names} FROM ${escapeIdentifier(tableName)}
		 ${after === undefined ? "" : `WHERE ${id} > ?`} ORDER BY ${id} LIMIT ${limit}`,
		after === undefined ? [] : [after],
	);
	return rows;
}

/**
 * A foreign key column for a comparison with the column it refers to. The
 * server refuses to compare columns with different collations, which only an
 * interrupted conversion leaves behind.
 */
export async function buildComparableColumn(
	runner: Pool | PoolConnection,
	database: string,
	column: string,
	references: ForeignKeyReference,
): Promise<string> {
	const collation = await getColumnCollation(
		runner,
		database,
		references.table,
		references.column ?? "id",
	);
	return collation
		? `CONVERT(${column} USING ${collation.split("_")[0]}) COLLATE ${collation}`
		: column;
}

/** Condition on the table aliased as `t` */
async function condition(
	runner: Pool | PoolConnection,
	database: string,
	filter: RowFilter,
): Promise<string> {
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
			const value = await buildComparableColumn(
				runner,
				database,
				`t.${col}`,
				filter.references,
			);
			return `t.${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${escapeIdentifier(filter.references.table)} r WHERE r.${refCol} = ${value})`;
		}
	}
}
