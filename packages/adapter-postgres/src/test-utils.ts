/**
 * PostgreSQL Test Utilities
 *
 * Helper functions for test database setup.
 * Only for development/testing - not for production use.
 */

import { Client } from "pg";

export interface TestDatabaseConfig {
	readonly host?: string;
	readonly port?: number;
	readonly user?: string;
	readonly password?: string;
	/** Sort text by the rules of this language (PostgreSQL 15 or newer) */
	readonly icuLocale?: string;
}

/**
 * Create a test database, or empty it if it exists
 *
 * An existing database is not dropped: tests may still have a pool open on
 * it, whose connections the server would have to cut off.
 *
 * @param dbName - Database name to create
 * @param config - Connection config (defaults to localhost/postgres)
 *
 * @example
 * ```ts
 * await createTestDatabase("datrix_test_abc123", {
 *   host: "localhost",
 *   user: "postgres",
 *   password: "postgres"
 * });
 * ```
 */
export async function createTestDatabase(
	dbName: string,
	config: TestDatabaseConfig = {},
): Promise<void> {
	const connection = {
		host: config.host ?? "localhost",
		port: config.port ?? 5432,
		user: config.user ?? "postgres",
		password: config.password ?? "postgres",
	};

	try {
		const exists = await withClient("postgres", async (client) => {
			const { rowCount } = await client.query(
				"SELECT 1 FROM pg_database WHERE datname = $1",
				[dbName],
			);
			if (rowCount) return true;
			await client.query(
				`CREATE DATABASE "${dbName}"${config.icuLocale ? ` LOCALE_PROVIDER icu ICU_LOCALE '${config.icuLocale}'` : ""} LC_COLLATE = 'C' LC_CTYPE = 'C.UTF-8' TEMPLATE = template0`,
			);
			return false;
		});

		if (exists) {
			await withClient(dbName, async (client) => {
				// Fail instead of waiting for a transaction a test left open
				await client.query("SET lock_timeout = '10s'");
				await client.query("DROP SCHEMA public CASCADE");
				await client.query("CREATE SCHEMA public");
			});
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to create test database: ${message}`);
	}

	async function withClient<T>(
		database: string,
		run: (client: Client) => Promise<T>,
	): Promise<T> {
		const client = new Client({ ...connection, database });
		try {
			await client.connect();
			return await run(client);
		} finally {
			await client.end();
		}
	}
}
