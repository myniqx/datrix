/**
 * Indexes keep serving `orderBy` when a column becomes required or optional,
 * and `datrix doctor` creates those again that do not.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose, fixIssues, getIndexName } from "@datrix/core";
import type {
	Datrix,
	FieldDefinition,
	IndexDefinition,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

const box: SchemaDefinition = {
	name: "box",
	fields: { title: { type: "string" } },
};

const item = (required: {
	readonly code: boolean;
	readonly rank: boolean;
}): SchemaDefinition => ({
	name: "item",
	fields: {
		code: { type: "string", maxLength: 40, required: required.code },
		rank: { type: "number", required: required.rank },
		box: { type: "relation", kind: "belongsTo", model: "box" },
	} satisfies Record<string, FieldDefinition>,
	indexes: [
		{ fields: ["code"] },
		{ fields: ["rank", "code"] },
		{ fields: ["code", "box"], unique: true },
		{ fields: ["box"] },
		// Has to be another index than the next one
		{ fields: ["rank"] },
		{ fields: ["rank", "id"] },
	],
});

describe("Indexes for sorting", () => {
	const tmpDir = getTmpDir("sort_indexes");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(schema: SchemaDefinition): Promise<string> {
		datrix = await createDatrixWithSchemas(tmpDir, [schema, box]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
		return datrix.getSchemas().get("item")!.tableName!;
	}

	const issues = async () =>
		(await diagnose(datrix)).flatMap((result) => result.issues);

	async function expectSettled(): Promise<void> {
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect(await issues()).toEqual([]);
	}

	it("follow a column that becomes required or optional", async () => {
		await setup(item({ code: false, rank: true }));
		await expectSettled();
		await datrix.create("item", { code: "b", rank: 1 });
		await datrix.create("item", { code: "a", rank: 2 });

		await datrix.shutdown();
		const changed = item({ code: true, rank: false });
		datrix = await createDatrixWithSchemas(tmpDir, [changed, box], true);
		const session = await datrix.beginMigrate();
		autoResolveAmbiguous(session, "rename");
		await session.apply();

		await expectSettled();
		await datrix.create("item", { code: "c" });
		const sorted = async (field: string) =>
			(await datrix.findMany("item", { orderBy: [field] })).map(
				(row) => row["code"],
			);
		expect(await sorted("code")).toEqual(["a", "b", "c"]);
		expect(await sorted("rank")).toEqual(["c", "b", "a"]);
	});

	it("of older versions are named by migrate and repaired by the doctor", async () => {
		const table = await setup(item({ code: false, rank: false }));
		const adapter = datrix.getAdapter();
		const stored = (await adapter.getTableSchema(table))!;
		const index: IndexDefinition = stored.indexes![0]!;

		const name = getIndexName(table, index);
		const outdated = async () =>
			(await datrix.beginMigrate()).findOutdatedIndexes();
		expect(await outdated()).toEqual([]);

		await adapter.dropIndex(table, name);
		if (adapter.name === "mongodb") {
			await adapter.executeRawQuery(
				JSON.stringify({
					createIndexes: table,
					indexes: [{ key: { code: 1 }, name }],
				}),
				[],
			);
			await adapter.alterTable(table, [{ type: "addMetaIndex", index }]);
		} else {
			// As if the column was required when the index was created
			await adapter.addIndex(table, index, {
				...stored,
				fields: {
					...stored.fields,
					code: { ...stored.fields["code"]!, required: true },
				} as SchemaDefinition["fields"],
			});
		}

		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect(await outdated()).toEqual(
			["postgres", "mongodb"].includes(adapter.name) ? [{ table, name }] : [],
		);

		for (const result of await fixIssues(await issues())) {
			expect(result).toMatchObject({
				status: "fixed",
				issue: { check: "index-records" },
			});
		}
		await expectSettled();
		expect(await outdated()).toEqual([]);
	});
});
