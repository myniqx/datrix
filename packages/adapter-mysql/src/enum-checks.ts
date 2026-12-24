import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

import { getServer } from "./collation";

export interface EnumCheck {
	readonly name: string;
	/** In lower case */
	readonly column: string;
	readonly values: readonly string[];
}

/**
 * CHECK constraints of enum columns. Found by their condition: the name may be
 * from before a rename of the table or column.
 */
export async function findEnumChecks(
	runner: Pool | PoolConnection,
	database: string,
	tableName: string,
): Promise<readonly EnumCheck[]> {
	const [rows] = await runner.query<RowDataPacket[]>(
		`SELECT t.CONSTRAINT_NAME AS name, c.CHECK_CLAUSE AS clause
		 FROM information_schema.TABLE_CONSTRAINTS t
		 JOIN information_schema.CHECK_CONSTRAINTS c
		   ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA
		  AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME
		 WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ?
		   AND t.CONSTRAINT_TYPE = 'CHECK' AND t.CONSTRAINT_NAME LIKE 'chk\\_%'`,
		[database, tableName],
	);
	if (rows.length === 0) return [];
	const { isMariaDB } = await getServer(runner);
	return rows.flatMap((row) => {
		// MySQL escapes the whole condition once more
		const clause = isMariaDB
			? String(row["clause"])
			: unescape(decode(String(row["clause"])));
		// The server writes an IN with one value as =
		const match = /^\(*`((?:[^`]|``)+)` (?:in|=) (.*)$/is.exec(clause);
		if (!match) return [];
		return [
			{
				name: String(row["name"]),
				column: match[1]!.replace(/``/g, "`").toLowerCase(),
				values: [...match[2]!.matchAll(/'((?:[^'\\]|\\.|'')*)'/gs)].map(
					([, text]) => unescape(text!.replace(/''/g, "'")),
				),
			},
		];
	});
}

/** MySQL returns the UTF-8 bytes of the condition as if they were latin1 */
function decode(clause: string): string {
	if (/[^\0-\xff]/.test(clause)) return clause;
	const decoded = Buffer.from(clause, "latin1").toString("utf8");
	return decoded.includes("\ufffd") ? clause : decoded;
}

const ESCAPES: Readonly<Record<string, string>> = {
	n: "\n",
	r: "\r",
	t: "\t",
	"0": "\0",
};

const unescape = (text: string): string =>
	text.replace(/\\(.)/gs, (_, char: string) => ESCAPES[char] ?? char);
