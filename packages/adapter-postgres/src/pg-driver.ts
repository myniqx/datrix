import { Client, Pool } from "pg";
import type { PoolClient, PoolConfig } from "pg";
import type {
	PostgresCoreConfig,
	PgRunner,
	PgConnection,
} from "@datrix/adapter-postgres-core";
import type { PostgresConfig } from "./index";

class PgConnectionWrapper implements PgConnection {
	constructor(private readonly client: PoolClient) {}

	async query<T = Record<string, unknown>>(
		sql: string,
		params?: readonly unknown[],
	) {
		const result = await this.client.query<T & Record<string, unknown>>(
			sql,
			params as unknown[],
		);
		return { rows: result.rows as T[], rowCount: result.rowCount };
	}

	release(discard = false) {
		this.client.release(discard);
	}
}

class PgRunnerWrapper implements PgRunner {
	constructor(private readonly pool: Pool) {}

	async query<T = Record<string, unknown>>(
		sql: string,
		params?: readonly unknown[],
	) {
		const result = await this.pool.query<T & Record<string, unknown>>(
			sql,
			params as unknown[],
		);
		return { rows: result.rows as T[], rowCount: result.rowCount };
	}
}

export function createPgDriver(config: PostgresConfig): PostgresCoreConfig {
	const { applicationName, ...connection } = config;
	const options: PoolConfig = {
		...connection,
		connectionTimeoutMillis: config.connectionTimeoutMillis ?? 5000,
		idleTimeoutMillis: config.idleTimeoutMillis ?? 30000,
		max: config.max ?? 10,
		min: config.min ?? 2,
		application_name: applicationName ?? "datrix",
	};
	const pool = new Pool(options);
	// Not connected: `pg` resolves the connection string in its constructor
	const { host, port, database } = new Client(options);

	// Without a listener, an idle connection closed by the server (a restart)
	// ends the process. The pool replaces it, and queries report their own errors.
	pool.on("error", () => {});

	const runner = new PgRunnerWrapper(pool);

	return {
		target: { host, port, ...(database && { database }) },
		runner,

		async connect(): Promise<PgConnection> {
			const client = await pool.connect();
			return new PgConnectionWrapper(client);
		},

		async ping(): Promise<void> {
			const client = await pool.connect();
			client.release();
		},

		async end(): Promise<void> {
			await pool.end();
		},
	};
}
