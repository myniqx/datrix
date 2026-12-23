import type { DuplicateSummary, IdValue } from "@datrix/core";

import type { PgRunner } from "./driver";
import type { PostgresQueryTranslator } from "./query-translator";

/**
 * Rows a unique constraint on `columns` would reject.
 */
export async function findDuplicates(
	runner: PgRunner,
	translator: PostgresQueryTranslator,
	tableName: string,
	columns: readonly string[],
	sampleSize: number,
): Promise<DuplicateSummary> {
	const names = columns.map((c) => translator.escapeIdentifier(c));
	const result = await runner.query<
		Record<string, unknown> & {
			rowCount: string;
			valueCount: string;
			ids: IdValue[];
		}
	>(
		`SELECT ${names.map((name, i) => `${name} AS "v${i}"`).join(", ")},
		        COUNT(*) AS "rowCount",
		        COUNT(*) OVER () AS "valueCount",
		        (array_agg("id" ORDER BY "id"))[1:${sampleSize}] AS "ids"
		 FROM ${translator.escapeIdentifier(tableName)}
		 WHERE ${names.map((name) => `${name} IS NOT NULL`).join(" AND ")}
		 GROUP BY ${names.join(", ")}
		 HAVING COUNT(*) > 1
		 ORDER BY COUNT(*) DESC, ${names.join(", ")}
		 LIMIT ${sampleSize}`,
	);
	return {
		count: Number(result.rows[0]?.valueCount ?? 0),
		samples: result.rows.map((row) => ({
			values: columns.map((_, i) => row[`v${i}`]),
			rows: { count: Number(row.rowCount), sampleIds: row.ids },
		})),
	};
}
