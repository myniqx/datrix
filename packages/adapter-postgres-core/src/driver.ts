/**
 * Driver-agnostic PostgreSQL connection contracts
 *
 * This package never imports `pg`. Consumers provide a `PostgresCoreConfig`
 * implementation — typically a thin wrapper around `pg`, `postgres.js`,
 * the Neon serverless driver, etc.
 */

/**
 * Minimal query result shape we rely on (subset of pg's QueryResult).
 */
export interface PgQueryResult<T = Record<string, unknown>> {
	readonly rows: T[];
	readonly rowCount: number | null;
}

/**
 * Anything that can run a parameterized SQL query.
 * Satisfied by pg's Pool, PoolClient, or any compatible wrapper.
 * Values of `json` and `jsonb` columns must be parsed, as these drivers do.
 */
export interface PgRunner {
	query<T = Record<string, unknown>>(
		sql: string,
		params?: readonly unknown[],
	): Promise<PgQueryResult<T>>;
}

/**
 * A dedicated connection/session, required for transactions
 * (BEGIN/COMMIT/ROLLBACK/SAVEPOINT must run on the same session).
 */
export interface PgConnection extends PgRunner {
	/** With `discard`, close the connection instead of returning it to a pool. */
	release(discard?: boolean): void | Promise<void>;
}
