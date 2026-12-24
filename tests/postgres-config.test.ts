import { describe, expect, it } from "vitest";
import {
	createPostgresAdapter,
	PostgresAdapter,
	type PostgresConfig,
} from "@datrix/adapter-postgres";
import { PostgresCoreAdapter } from "@datrix/adapter-postgres-core";

const server = {
	host: "db.local",
	port: 5433,
	database: "shop",
	user: "admin",
	password: "p@ss/word",
};
const connectionString = `postgres://admin:${encodeURIComponent(server.password)}@db.local:5433/shop`;
const target = { host: "db.local", port: 5433, database: "shop" };

describe("PostgresAdapter config", () => {
	it.each<[string, PostgresConfig]>([
		["single fields", server],
		["a connection string", { connectionString }],
		[
			"a connection string over single fields",
			{ ...server, host: "other", connectionString },
		],
	])("takes %s", (_name, config) => {
		for (const adapter of [
			new PostgresAdapter(config),
			createPostgresAdapter(config),
		]) {
			expect(adapter).toBeInstanceOf(PostgresCoreAdapter);
			expect(adapter.config.target).toEqual(target);
		}
	});

	it.runIf(process.env["ADAPTER"] === "postgres")(
		"connects with a connection string and keeps the other options",
		async () => {
			const env = (name: string, fallback: string) =>
				encodeURIComponent(process.env[`POSTGRES_${name}`] ?? fallback);
			const user = env("USER", "datrix_test");
			const password = env("PASSWORD", "datrix_test");
			const host = env("HOST", "localhost");
			const port = env("PORT", "5432");

			const { config } = new PostgresAdapter({
				connectionString: `postgres://${user}:${password}@${host}:${port}/postgres`,
				applicationName: "connection-string",
			});
			try {
				const { rows } = await config.runner.query(
					"SELECT current_database() AS db, current_setting('application_name') AS app",
				);
				expect(rows).toEqual([{ db: "postgres", app: "connection-string" }]);
			} finally {
				await config.end();
			}
		},
	);
});
