/** A connection that may still have a transaction open must not be reused. */

import { describe, expect, it } from "vitest";
import { MySQLAdapter } from "@datrix/adapter-mysql";
import { PostgresCoreAdapter } from "@datrix/adapter-postgres-core";
import type { Transaction } from "@datrix/core";
import { MySQLImporter } from "../packages/adapter-mysql/src/export-import/importer";
import { PostgresImporter } from "../packages/adapter-postgres-core/src/export-import/importer";

interface FakeConnection {
	/** Statements sent, then "released" or "closed" */
	readonly log: string[];
	begin(): Promise<Transaction>;
	import(): Promise<void>;
}

const emptyReader = {
	async *readSchemas() {},
	getTables: async () => [],
	async *readChunks() {},
};

function createRunner(failing: readonly string[], log: string[]) {
	return async (sql: string) => {
		log.push(sql);
		if (failing.includes(sql)) throw new Error(`${sql} timed out`);
		return { rows: [], rowCount: 0 };
	};
}

async function createPostgres(...failing: string[]): Promise<FakeConnection> {
	const log: string[] = [];
	const query = createRunner(failing, log);
	const adapter = new PostgresCoreAdapter({
		runner: { query: query as never },
		connect: async () => ({
			query: query as never,
			release: (discard) => {
				log.push(discard ? "closed" : "released");
			},
		}),
		ping: async () => {},
		end: async () => {},
	});
	await adapter.connect();
	adapter.getManagedTables = async () => [];
	return {
		log,
		begin: () => adapter.beginTransaction(),
		import: () =>
			new PostgresImporter({ query: query as never }, adapter).import(
				emptyReader as never,
			),
	};
}

async function createMySQL(...failing: string[]): Promise<FakeConnection> {
	const log: string[] = [];
	const query = createRunner(failing, log);
	const pool = {
		getConnection: async () => ({
			query,
			beginTransaction: () => query("BEGIN"),
			commit: () => query("COMMIT"),
			rollback: () => query("ROLLBACK"),
			release: () => log.push("released"),
			destroy: () => log.push("closed"),
		}),
	};
	const adapter = new MySQLAdapter({
		host: "localhost",
		port: 3306,
		database: "test",
		user: "test",
		password: "test",
	});
	Object.assign(adapter, { pool });
	adapter.getManagedTables = async () => [];
	return {
		log,
		begin: () => adapter.beginTransaction(),
		import: () =>
			new MySQLImporter(pool as never, adapter).import(emptyReader as never),
	};
}

describe.each([
	["postgres", createPostgres],
	["mysql", createMySQL],
])("connections of %s transactions", (_name, create) => {
	it("go back to the pool after commit and rollback", async () => {
		const committed = await create();
		await (await committed.begin()).commit();
		expect(committed.log).toEqual(["BEGIN", "COMMIT", "released"]);

		const rolledBack = await create();
		await (await rolledBack.begin()).rollback();
		expect(rolledBack.log).toEqual(["BEGIN", "ROLLBACK", "released"]);
	});

	it("are closed when BEGIN fails", async () => {
		const { log, begin } = await create("BEGIN");
		await expect(begin()).rejects.toThrow("BEGIN timed out");
		expect(log).toEqual(["BEGIN", "closed"]);
	});

	it("are closed when COMMIT fails, and not used again", async () => {
		const { log, begin } = await create("COMMIT");
		const tx = await begin();
		await expect(tx.commit()).rejects.toThrow("COMMIT timed out");
		await tx.rollback();
		await expect(tx.commit()).rejects.toThrow("Transaction already failed");
		await expect(tx.executeRawQuery("SELECT 1", [])).rejects.toThrow("aborted");
		expect(log).toEqual(["BEGIN", "COMMIT", "closed"]);
	});

	it("are closed when ROLLBACK fails", async () => {
		const { log, begin } = await create("ROLLBACK");
		const tx = await begin();
		await expect(tx.rollback()).rejects.toThrow("ROLLBACK timed out");
		expect(log).toEqual(["BEGIN", "ROLLBACK", "closed"]);
	});
});

describe("connections of an import", () => {
	it("are closed on postgres when ROLLBACK fails", async () => {
		const failed = await createPostgres("COMMIT");
		await expect(failed.import()).rejects.toThrow("COMMIT timed out");
		expect(failed.log).toEqual(["BEGIN", "COMMIT", "ROLLBACK", "released"]);

		const stuck = await createPostgres("COMMIT", "ROLLBACK");
		await expect(stuck.import()).rejects.toThrow("COMMIT timed out");
		expect(stuck.log).toEqual(["BEGIN", "COMMIT", "ROLLBACK", "closed"]);
	});

	it("are closed on mysql when foreign key checks stay off", async () => {
		const off = "SET FOREIGN_KEY_CHECKS = 0";
		const on = "SET FOREIGN_KEY_CHECKS = 1";

		const done = await createMySQL();
		await done.import();
		expect(done.log).toEqual([off, on, "released"]);

		const stuck = await createMySQL(on);
		await expect(stuck.import()).rejects.toThrow("timed out");
		expect(stuck.log).toEqual([off, on, "closed"]);
	});
});
