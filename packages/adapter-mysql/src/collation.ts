import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { throwMigrationError } from "@datrix/core";

/** Collation of every table created by versions up to 0.3.2 */
export const LEGACY_COLLATION = "utf8mb4_unicode_ci";

/**
 * Case and accents count, sorting follows the Unicode rules. Trailing spaces
 * count as well (NO PAD).
 */
const DEFAULT_COLLATION = {
	mysql: "utf8mb4_0900_as_cs",
	mariadb: "utf8mb4_uca1400_nopad_as_cs",
};

const ER_UNKNOWN_COLLATION = 1273;

export async function getServer(
	runner: Pool | PoolConnection,
): Promise<{ readonly isMariaDB: boolean; readonly version: string }> {
	const [rows] = await runner.query<RowDataPacket[]>(
		"SELECT VERSION() AS version",
	);
	const version = String(rows[0]!["version"]);
	return { isMariaDB: /mariadb/i.test(version), version };
}

/**
 * The configured collation in the form information_schema uses. It goes into
 * DDL, so only plain names pass.
 */
function normalizeCollation(name: unknown): string {
	const lower = typeof name === "string" ? name.toLowerCase() : "";
	// MariaDB lists its uca1400 collations without the character set
	const full = lower.startsWith("uca1400_") ? `utf8mb4_${lower}` : lower;
	if (!/^utf8mb4_[a-z0-9_]+$/.test(full)) {
		throwMigrationError({
			adapter: "mysql",
			message: `Invalid collation ${JSON.stringify(name)}: expected the name of a utf8mb4 collation, e.g. "utf8mb4_tr_0900_as_cs"`,
		});
	}
	return full;
}

/**
 * Collation for new tables: the configured one, or the default of the server.
 * Fails when the server does not know it.
 */
export async function resolveCollation(
	pool: Pool,
	configured: string | undefined,
): Promise<string> {
	let name: string;
	let hint: string;
	if (configured !== undefined) {
		name = normalizeCollation(configured);
		hint =
			"'SHOW COLLATION LIKE \"%as_cs\"' lists the ones that respect case and accents";
	} else {
		const { isMariaDB, version } = await getServer(pool);
		name = isMariaDB ? DEFAULT_COLLATION.mariadb : DEFAULT_COLLATION.mysql;
		hint = `Datrix needs MySQL 8.0.16 or MariaDB 10.11 (this is ${version}). On a compatible server, set 'collation' in the adapter config`;
	}

	try {
		// MariaDB accepts some MySQL names and stores its own
		const [rows] = await pool.query<RowDataPacket[]>(
			`SELECT COLLATION(_utf8mb4'' COLLATE ${name}) AS name`,
		);
		return String(rows[0]!["name"]);
	} catch (error) {
		if ((error as { errno?: number }).errno !== ER_UNKNOWN_COLLATION) {
			throw error;
		}
		throwMigrationError({
			adapter: "mysql",
			message: `The database server does not know the collation '${name}'. ${hint}.`,
			cause: error as Error,
		});
	}
}

/** Collation of a text column; undefined for other types and missing columns */
export async function getColumnCollation(
	runner: Pool | PoolConnection,
	database: string,
	table: string,
	column: string,
): Promise<string | undefined> {
	const [rows] = await runner.execute<RowDataPacket[]>(
		`SELECT COLLATION_NAME AS name FROM information_schema.COLUMNS
		 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
		[database, table, column],
	);
	return (rows[0]?.["name"] as string | null | undefined) ?? undefined;
}

/** `CHARACTER SET ... COLLATE ...` of a column definition */
export function buildCollationClause(collation: string): string {
	return `CHARACTER SET ${collation.split("_")[0]} COLLATE ${collation}`;
}
