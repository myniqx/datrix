/**
 * What a migration reports about each of its operations, and whether the
 * database agrees when it stopped halfway.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MigrationFailedError, describeOperation } from "@datrix/core";
import type {
	Datrix,
	MigrationExecutionResult,
	SchemaDefinition,
	Transaction,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { dropAllTables } from "./setup/helpers";

const item: SchemaDefinition = {
	name: "item",
	fields: { title: { type: "string", maxLength: 80 } },
};
const extended: SchemaDefinition = {
	name: "item",
	fields: { ...item.fields, note: { type: "string" } },
	indexes: [{ fields: ["title"] }],
};
const old: SchemaDefinition = { name: "old", fields: item.fields };
const added: SchemaDefinition = {
	name: "added",
	fields: { amount: { type: "number" } },
};

describe("Results per operation", () => {
	const tmpDir = getTmpDir("operation_results");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	async function open(
		schemas: SchemaDefinition[],
		fresh = false,
	): Promise<Datrix> {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, !fresh);
		if (fresh) await dropAllTables(datrix.getAdapter());
		return datrix;
	}

	const statuses = (result: MigrationExecutionResult) =>
		Object.fromEntries(
			result.operations!.flatMap(({ operation, status }) =>
				describeOperation(operation).map((entry) => [
					`${entry.type} ${"column" in entry ? entry.column : "table" in entry ? entry.table : ""}`,
					status,
				]),
			),
		);

	async function start() {
		await (await (await open([item, old], true)).beginMigrate()).apply();
		const instance = await open([extended, added]);
		return { instance, session: await instance.beginMigrate() };
	}

	it("lists every operation as completed", async () => {
		const { session } = await start();
		for (const change of session.ambiguous) {
			session.resolveAmbiguous(change.id, "drop_and_add");
		}
		const planned = session.getPlan().operations.flatMap(describeOperation);
		const [result] = await session.apply();
		expect(result!.operations!.every((o) => o.status === "completed")).toBe(
			true,
		);
		expect(
			result!.operations!.flatMap((o) => describeOperation(o.operation)),
		).toHaveLength(planned.length);
		expect(statuses(result!)).toEqual({
			"createTable addeds": "completed",
			"addColumn note": "completed",
			"createIndex items": "completed",
			"dropTable olds": "completed",
		});
	});

	it("tells what is left after a failure", async () => {
		const { instance, session } = await start();
		for (const change of session.ambiguous) {
			session.resolveAmbiguous(change.id, "drop_and_add");
		}
		const adapter = instance.getAdapter();
		const begin = adapter.beginTransaction.bind(adapter);
		adapter.beginTransaction = async (): Promise<Transaction> => {
			const tx = await begin();
			tx.addIndex = async () => {
				throw new Error("no space left");
			};
			return tx;
		};

		const error = await session.apply().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(MigrationFailedError);
		const { result, message } = error as MigrationFailedError;
		expect(message).toMatch(/no space left/);
		const found = statuses(result);
		expect(found).toMatchObject({
			"createTable addeds": "completed",
			"createIndex items": "failed",
			"dropTable olds": "not_run",
		});
		expect(
			result.operations!.find((o) => o.status === "failed")!.error,
		).toMatch(/no space left/);

		expect(await adapter.tableExists("addeds")).toBe(true);
		expect(await adapter.tableExists("olds")).toBe(true);
		// Structure in the database, or as recorded where columns are not fixed
		const columns =
			(await adapter.inspector?.getColumns?.("items")) ??
			Object.keys((await adapter.getTableSchema("items"))!.fields);
		if (found["addColumn note"] === "rolled_back") {
			expect(columns).not.toContain("note");
		} else {
			// MySQL has committed it
			expect(found["addColumn note"]).toBe("uncertain");
			expect(columns).toContain("note");
		}
	});
});
