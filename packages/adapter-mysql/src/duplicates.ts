import type { Pool, RowDataPacket } from "mysql2/promise";
import type { DuplicateSummary } from "@datrix/core";

import { escapeIdentifier } from "./helpers";

/**
 * Rows a unique index on `columns` would reject.
 *
 * @param compared - What the index would compare, when it is not the columns
 * as they are now
 */
export async function findDuplicates(
	pool: Pool,
	tableName: string,
	columns: readonly string[],
	sampleSize: number,
	compared: readonly string[] = columns.map(escapeIdentifier),
): Promise<DuplicateSummary> {
	const names = columns.map(escapeIdentifier);
	// GROUP BY compares with the collation of the column, as the index does: a
	// new index never changes it
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT ${names.map((name, i) => `MIN(${name}) AS v${i}`).join(", ")},
		        COUNT(*) AS rowTotal,
		        COUNT(*) OVER () AS valueTotal,
		        SUBSTRING_INDEX(GROUP_CONCAT(\`id\` ORDER BY \`id\`), ',', ${sampleSize}) AS ids
		 FROM ${escapeIdentifier(tableName)}
		 WHERE ${names.map((name) => `${name} IS NOT NULL`).join(" AND ")}
		 GROUP BY ${compared.join(", ")}
		 HAVING COUNT(*) > 1
		 ORDER BY COUNT(*) DESC, ${names.map((_, i) => `v${i}`).join(", ")}
		 LIMIT ${sampleSize}`,
	);
	return {
		count: Number(rows[0]?.["valueTotal"] ?? 0),
		samples: rows.map((row) => ({
			values: columns.map((_, i) => row[`v${i}`] as unknown),
			rows: {
				count: Number(row["rowTotal"]),
				sampleIds: String(row["ids"])
					.split(",")
					.map((id) => (/^\d+$/.test(id) ? Number(id) : id)),
			},
		})),
	};
}
