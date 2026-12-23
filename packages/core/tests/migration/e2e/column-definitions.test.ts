/**
 * Changes of a field definition on a table with rows: values that fit are
 * kept, new records follow the new definition, and nothing is left to migrate.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { Datrix, FieldDefinition, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";

const LONG_TEXT = { type: "string" } as const;
const TEXT = { type: "string", maxLength: 50 } as const;
const JSON_FIELD = { type: "json" } as const;

const level = (...values: string[]): FieldDefinition => ({
	type: "enum",
	values,
});

const thing = (value: FieldDefinition): SchemaDefinition => ({
	name: "thing",
	fields: { no: { type: "number" }, value },
});

type Change = {
	readonly title: string;
	readonly from: FieldDefinition;
	readonly to: FieldDefinition;
	readonly rows: readonly unknown[];
	/** Accepted by the new definition */
	readonly accepts?: readonly unknown[];
	readonly refuses?: readonly unknown[];
	/** Value of a new record without one */
	readonly empty?: unknown;
};

const CHANGES: readonly Change[] = [
	{
		title: "a new enum value",
		from: level("low"),
		to: level("low", "high"),
		rows: ["low", null],
		accepts: ["low", "high"],
		refuses: ["other"],
	},
	{
		title: "an unused enum value replaced",
		from: level("low", "high"),
		to: level("low", "top"),
		rows: ["low", null],
		accepts: ["low", "top"],
		refuses: ["high"],
	},
	{
		title: "a string that becomes an enum",
		from: TEXT,
		to: level("low", "high"),
		rows: ["low"],
		accepts: ["high"],
		refuses: ["other"],
	},
	{
		title: "an enum that becomes a string",
		from: level("low", "high"),
		to: TEXT,
		rows: ["low"],
		accepts: ["other"],
	},
	{
		title: "a longer maxLength",
		from: { ...TEXT, maxLength: 3 },
		to: { ...TEXT, maxLength: 300 },
		rows: ["abc", null],
		accepts: ["x".repeat(300)],
		refuses: ["x".repeat(301)],
	},
	{
		title: "a shorter maxLength that fits",
		from: TEXT,
		to: { ...TEXT, maxLength: 3 },
		rows: ["abc", null],
		refuses: ["abcd"],
	},
	{
		title: "a new default",
		from: TEXT,
		to: { ...TEXT, default: "it's \\ new" },
		rows: ["a", null],
		empty: "it's \\ new",
	},
	{
		title: "another default",
		from: { ...TEXT, default: "old" },
		to: { ...TEXT, default: "new" },
		rows: ["a", null],
		empty: "new",
	},
	{
		title: "no default any more",
		from: { ...TEXT, default: "old" },
		to: TEXT,
		rows: ["a", null],
		empty: null,
	},
	{
		title: "a default for a string without maxLength",
		from: LONG_TEXT,
		to: { ...LONG_TEXT, default: "it's \\ new" },
		rows: ["a", null],
		empty: "it's \\ new",
	},
	{
		title: "a default for json",
		from: JSON_FIELD,
		to: { ...JSON_FIELD, default: { a: "it's" } },
		rows: [{ b: 1 }, null],
		empty: { a: "it's" },
	},
	{
		title: "a type together with its default",
		from: level("low", "high"),
		to: { ...LONG_TEXT, default: "x" },
		rows: ["low", null],
		empty: "x",
	},
];

describe("Changes of a field definition", () => {
	const tmpDir = getTmpDir("column_definitions");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	/** Creates the table with the rows, then opens it with the new definition */
	async function open(
		from: FieldDefinition,
		to: FieldDefinition,
		rows: readonly unknown[],
	): Promise<Datrix> {
		const before = await createDatrixWithSchemas(tmpDir, [thing(from)]);
		await dropAllTables(before.getAdapter());
		await applyMigration(await before.beginMigrate());
		for (const [no, value] of rows.entries()) {
			await before.create("thing", { no, value });
		}
		await before.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, [thing(to)], true);
		return datrix;
	}

	const values = async (instance: Datrix) =>
		(await instance.findMany("thing", { orderBy: { no: "asc" } })).map(
			(row) => row["value"],
		);

	it.each(CHANGES)(
		"$title",
		async ({ from, to, rows, accepts = [], refuses = [], ...rest }) => {
			const instance = await open(from, to, rows);
			await applyMigration(await instance.beginMigrate());
			expect(await values(instance)).toEqual(rows);

			for (const value of accepts) {
				const created = await instance.create("thing", { value });
				expect(created["value"]).toEqual(value);
			}
			for (const value of refuses) {
				await expect(instance.create("thing", { value })).rejects.toThrow();
			}
			if ("empty" in rest) {
				const created = await instance.create("thing", { no: 9 });
				expect(created["value"]).toEqual(rest.empty);
			}

			expect((await instance.beginMigrate()).hasChanges()).toBe(false);
		},
	);

	const migrate = async (
		schemas: SchemaDefinition[],
		strategy: "rename" | "drop_and_add",
	): Promise<Datrix> => {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, true);
		await applyMigration(await datrix.beginMigrate(), strategy);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		return datrix;
	};
	const withField = (
		name: string,
		tableName: string,
		field: string,
		definition: FieldDefinition,
	): SchemaDefinition => ({
		name,
		tableName,
		fields: { no: { type: "number" }, [field]: definition },
	});

	it("changes enum values after the field and the table were renamed", async () => {
		const low = level("low", "high");
		await open(low, low, ["low"]);
		await migrate([withField("thing", "things", "grade", low)], "rename");
		await migrate([withField("item", "items", "grade", low)], "rename");

		// The old names are free for another table
		const items = withField("item", "items", "grade", level("low", "top"));
		const instance = await migrate([items, thing(low)], "drop_and_add");
		await instance.create("thing", { value: "high" });
		await instance.create("item", { grade: "top" });
		const rows = await instance.findMany("item", { orderBy: { id: "asc" } });
		expect(rows.map((row) => row["grade"])).toEqual(["low", "top"]);
	});

	it("removes an enum field", async () => {
		const low = level("low");
		await open(low, low, ["low"]);
		const instance = await migrate(
			[{ name: "thing", fields: { no: { type: "number" } } }],
			"drop_and_add",
		);
		const [row] = await instance.findMany("thing");
		expect(row).not.toHaveProperty("value");
	});

	it("never cuts values that are too long", async () => {
		const short = { ...TEXT, maxLength: 2 };
		for (const [from, value] of [
			[TEXT, "abc"],
			[{ type: "number" }, 12345],
		] as const) {
			const instance = await open(from, short, [value]);
			// A database that checks the length refuses the change
			await applyMigration(await instance.beginMigrate()).catch(() => {});
			expect((await values(instance)).map(String)).toEqual([String(value)]);
		}
	});
});
