/**
 * Fields may have names of up to 63 characters. The names of indexes and
 * constraints are built from them and get longer than databases allow; that
 * must not matter to the user, on any database.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { Datrix, IndexDefinition, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";

/** Names that differ in the last character only */
const long = (end: string) => "field_".padEnd(62, "x") + end;
const [CODE, PIN, LOW, HIGH] = [long("a"), long("b"), long("c"), long("d")];

function thing(
	indexes: IndexDefinition[],
	highest = "high",
	extra: SchemaDefinition["fields"] = {},
): SchemaDefinition {
	return {
		name: "thing",
		tableName: "things_with_a_name_of_some_length",
		fields: {
			[CODE]: { type: "string", maxLength: 50, unique: true },
			[PIN]: { type: "string", maxLength: 50, unique: true },
			[LOW]: { type: "enum", values: ["low", "mid"] },
			[HIGH]: { type: "enum", values: ["mid", highest] },
			...extra,
		},
		indexes,
	};
}

describe("Long names", () => {
	const tmpDir = getTmpDir("long_names");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	async function migrate(schema: SchemaDefinition, fresh = false) {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, [schema], !fresh);
		if (fresh) await dropAllTables(datrix.getAdapter());
		await applyMigration(await datrix.beginMigrate());
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		return datrix;
	}

	it("of fields work with unique, enum and indexes", async () => {
		const byLevel: IndexDefinition = { fields: [LOW, HIGH] };
		const byCode: IndexDefinition = { fields: [LOW, CODE], unique: true };
		let instance = await migrate(thing([byLevel, byCode]), true);
		const row = { [CODE]: "1", [PIN]: "1", [LOW]: "low", [HIGH]: "high" };
		const created = await instance.create("thing", row);
		expect(created).toMatchObject(row);
		for (const same of [CODE, PIN]) {
			await expect(
				instance.create("thing", { [CODE]: "2", [PIN]: "2", [same]: "1" }),
			).rejects.toThrow();
		}
		expect((await instance.doctor()).problems).toEqual([]);

		// Existing indexes and constraints are found again
		instance = await migrate(thing([{ fields: [HIGH, LOW, PIN] }], "top"));
		await instance.create("thing", { [CODE]: "3", [PIN]: "3", [HIGH]: "top" });
		expect((await instance.doctor()).problems).toEqual([]);
		await migrate(thing([]));
	});

	it("of more than 63 characters are refused", async () => {
		const name = "x".repeat(64);
		await expect(
			migrate(thing([], "high", { [name]: { type: "string" } }), true),
		).rejects.toThrow();
	});
});
