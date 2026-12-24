/**
 * PostgreSQL Adapter
 *
 * Thin wrapper around @datrix/adapter-postgres-core that wires up
 * a pg.Pool-based driver from a plain PostgresConfig object.
 */

import { PostgresCoreAdapter } from "@datrix/adapter-postgres-core";
import { createPgDriver } from "./pg-driver";

export {
	type PgRunner,
	type PgConnection,
	type PgQueryResult,
	type PostgresCoreConfig,
} from "@datrix/adapter-postgres-core";

interface PostgresServer {
	readonly host: string;
	readonly port: number;
	readonly database: string;
	readonly user: string;
	readonly password: string;
}

interface PostgresUrl {
	/** `postgres://user:password@host:port/database`, wins over single fields */
	readonly connectionString: string;
}

interface PostgresOptions {
	readonly ssl?:
		| boolean
		| {
				readonly rejectUnauthorized?: boolean;
				readonly ca?: string;
				readonly cert?: string;
				readonly key?: string;
		  };
	readonly connectionTimeoutMillis?: number;
	readonly idleTimeoutMillis?: number;
	readonly max?: number;
	readonly min?: number;
	readonly applicationName?: string;
}

export type PostgresConfig = (PostgresServer | PostgresUrl) & PostgresOptions;

export class PostgresAdapter extends PostgresCoreAdapter {
	constructor(config: PostgresConfig) {
		super(createPgDriver(config));
	}
}

export function createPostgresAdapter(config: PostgresConfig): PostgresAdapter {
	return new PostgresAdapter(config);
}
