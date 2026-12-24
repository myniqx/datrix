/**
 * Fields that get another type on tables with rows: converted by the same rules
 * on every database, and refused before anything is changed.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
	answerConflict,
	conflictQuestion,
	describeOperation,
	diagnose,
} from "@datrix/core";
import type {
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { dropAllTables } from "./setup/helpers";

type Type = FieldDefinition["type"];

const item = (
	value: object,
	extra: Partial<SchemaDefinition> = {},
	fields: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name: "item",
	fields: {
		no: { type: "number" },
		value: value as FieldDefinition,
		...fields,
	},
	...extra,
});

const UUID = "0192d3a4-5b6c-7d8e-9f01-23456789abcd";
const DAY = new Date("2026-01-31T12:30:15.250Z");
const string = { type: "string", maxLength: 80 };
const letters = { type: "enum", values: ["a", "b"] };

describe("Type changes", () => {
	const tmpDir = getTmpDir("type_changes");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(schema: SchemaDefinition): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, [schema]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	async function change(schema: SchemaDefinition): Promise<MigrationSession> {
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, [schema], true);
		return datrix.beginMigrate();
	}

	async function insert(values: readonly unknown[], extra: object = {}) {
		const ids = [];
		for (const [no, value] of values.entries()) {
			const row = await datrix.create("item", { no, value, ...extra } as never);
			ids.push(row.id);
		}
		return ids;
	}

	const values = async () =>
		(
			await datrix.findMany("item", {
				orderBy: [{ field: "no", direction: "asc" }],
			} as never)
		).map((row) => (row as Record<string, unknown>)["value"]);

	async function expectSettled(): Promise<void> {
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect((await diagnose(datrix)).flatMap((result) => result.issues)).toEqual(
			[],
		);
	}

	const cases: {
		from: object;
		to: object;
		values: readonly (readonly [unknown, unknown])[];
	}[] = [
		{
			from: { type: "number" },
			to: string,
			values: [
				[1, "1"],
				[-2.5, "-2.5"],
			],
		},
		{
			from: { type: "boolean" },
			to: string,
			values: [
				[true, "true"],
				[false, "false"],
			],
		},
		{
			from: { type: "date" },
			to: string,
			values: [[DAY, "2026-01-31T12:30:15.250Z"]],
		},
		{
			from: { type: "json" },
			to: string,
			values: [
				[{ b: 1, a: [true, "x"] }, '{"a":[true,"x"],"b":1}'],
				["text", '"text"'],
			],
		},
		{
			from: { type: "array", items: { type: "string" } },
			to: string,
			values: [[["a", "b"], '["a","b"]']],
		},
		{ from: letters, to: string, values: [["a", "a"]] },
		{
			from: string,
			to: { type: "number" },
			values: [
				["12", 12],
				[" -1.50 ", -1.5],
				["1e3", 1000],
				["007", 7],
			],
		},
		{
			from: { type: "boolean" },
			to: { type: "number" },
			values: [
				[true, 1],
				[false, 0],
			],
		},
		{
			from: string,
			to: { type: "boolean" },
			values: [
				["true", true],
				["FALSE", false],
				["1", true],
				["0", false],
			],
		},
		{
			from: { type: "number" },
			to: { type: "boolean" },
			values: [
				[1, true],
				[0, false],
			],
		},
		{
			from: string,
			to: { type: "date" },
			values: [
				["2026-01-31", new Date("2026-01-31T00:00:00Z")],
				["2026-01-31 12:30", new Date("2026-01-31T12:30:00Z")],
				["2026-01-31T12:30:15.250+02:00", new Date("2026-01-31T10:30:15.250Z")],
			],
		},
		{
			from: string,
			to: { type: "uuid" },
			values: [[UUID.toUpperCase(), UUID]],
		},
		{ from: string, to: letters, values: [["b", "b"]] },
		{
			from: string,
			to: { type: "json" },
			values: [
				['{"a":1}', { a: 1 }],
				["12", 12],
				['"text"', "text"],
			],
		},
		{ from: { type: "number" }, to: { type: "json" }, values: [[1.5, 1.5]] },
		{ from: letters, to: { type: "json" }, values: [["a", "a"]] },
		{
			from: string,
			to: { type: "array", items: { type: "number" } },
			values: [["[1,2]", [1, 2]]],
		},
		{
			from: { type: "json" },
			to: { type: "array", items: { type: "number" } },
			values: [
				[
					[1, 2],
					[1, 2],
				],
			],
		},
	];

	it.each(
		cases.map((c) => ({
			...c,
			name: `${(c.from as { type: Type }).type} to ${(c.to as { type: Type }).type}`,
		})),
	)("converts $name", async ({ from, to, values: pairs }) => {
		await setup(item({ ...from, required: true }));
		await insert(pairs.map(([before]) => before));

		const session = await change(item({ ...to, required: true }));
		expect(await session.findDataConflicts()).toEqual([]);
		await session.apply();

		expect(await values()).toEqual(pairs.map(([, after]) => after));
		await expectSettled();
	});

	it("keeps empty rows, and the column can be written afterwards", async () => {
		await setup(item({ type: "string" }));
		await insert(["1", null]);

		const session = await change(item({ type: "number", default: 5 }));
		await session.apply();
		expect(await values()).toEqual([1, null]);

		await datrix.create("item", { no: 2 } as never);
		expect(await values()).toEqual([1, null, 5]);
		await expectSettled();
	});

	it("converts an empty table and more rows than one page", async () => {
		await setup(item({ type: "boolean" }));
		await (await change(item({ type: "date" }))).apply();
		await expectSettled();

		await (await change(item({ type: "string" }))).apply();
		await datrix.createMany(
			"item",
			Array.from({ length: 2100 }, (_, no) => ({
				no,
				value: `${no}`,
			})) as never,
		);
		await (await change(item({ type: "number" }))).apply();
		expect(await values()).toEqual(Array.from({ length: 2100 }, (_, no) => no));
	}, 30_000);

	it.each([
		{
			title: "no numbers",
			from: string,
			to: { type: "number" },
			bad: ["", "12x", "0x10", "12345678901234567890"],
		},
		{
			title: "no dates",
			from: string,
			to: { type: "date" },
			bad: ["2026-02-30", "31.01.2026", "2026"],
		},
		{
			title: "no booleans",
			from: { type: "number" },
			to: { type: "boolean" },
			bad: [2, -1],
		},
		{
			title: "no JSON",
			from: string,
			to: { type: "json" },
			bad: ["text", "null"],
		},
		{
			title: "types without a common meaning",
			from: { type: "date" },
			to: { type: "number" },
			bad: [DAY],
		},
		{
			title: "removed enum values",
			from: { type: "enum", values: ["a", "b", "x"] },
			to: letters,
			bad: ["x"],
		},
		{
			title: "texts that are too long",
			from: string,
			to: { type: "string", maxLength: 3 },
			bad: ["long"],
		},
	])("refuses $title before anything is changed", async ({ from, to, bad }) => {
		await setup(item({ ...from, required: true }));
		const ids = await insert(bad);

		const session = await change(item({ ...to, required: true }));
		const conflicts = await session.findDataConflicts();
		expect(conflicts).toMatchObject([
			{
				kind: "unfit_value",
				id: "values:items.value",
				rows: { count: bad.length, sampleIds: ids },
				values: bad,
				possibleActions: [],
			},
		]);
		await expect(session.apply()).rejects.toThrow("nothing was changed");

		await change(item({ ...from, required: true }));
		expect(await values()).toEqual(bad);
		await expectSettled();
	});

	it.each([
		{
			from: string,
			to: { type: "number" },
			rows: ["1", "x", "x"],
			after: [1, null, null],
		},
		{
			from: { type: "enum", values: ["a", "b", "x"] },
			to: letters,
			rows: ["a", "x", "b"],
			after: ["a", null, "b"],
		},
	])(
		"clears values that do not fit if told so",
		async ({ from, to, rows, after }) => {
			await setup(item({ ...from, required: true }));
			const ids = await insert(rows);

			const session = await change(item(to));
			const [conflict] = await session.findDataConflicts();
			expect(conflictQuestion(conflict!).options.map((o) => o.answer)).toEqual([
				"set_null",
			]);
			expect(conflictQuestion(conflict!).rows!.sampleIds[0]).toBe(ids[1]);
			expect(await answerConflict(session, conflict!, "set_null")).toBe(true);
			expect(await session.findDataConflicts()).toEqual([]);
			await session.apply();

			expect(await values()).toEqual(after);
			await expectSettled();
		},
	);

	it("finds values that are equal once they are converted", async () => {
		await setup(item({ ...string, unique: true }));
		const ids = await insert(["1", "01", "2"]);

		const session = await change(item({ type: "number", unique: true }));
		expect(await session.findDataConflicts()).toMatchObject([
			{
				kind: "duplicate",
				id: "unique:items.value",
				duplicates: {
					count: 1,
					samples: [
						{ values: [1], rows: { count: 2, sampleIds: ids.slice(0, 2) } },
					],
				},
			},
		]);
		await expect(session.apply()).rejects.toThrow("nothing was changed");

		await change(item({ ...string, unique: true }));
		await datrix.update("item", ids[1]!, { value: "3" } as never);
		await (await change(item({ type: "number", unique: true }))).apply();
		expect(await values()).toEqual([1, 3, 2]);
		await expect(insert([3])).rejects.toThrow();
		await expectSettled();
	});

	it("keeps indexes over several fields", async () => {
		const indexes = [
			{ fields: ["value", "no"], unique: true },
			{ fields: ["no", "value"] },
		];
		await setup(item({ ...string, required: true }, { indexes }));
		await insert(["1", "2"]);

		await (
			await change(item({ type: "number", required: true }, { indexes }))
		).apply();
		expect(await values()).toEqual([1, 2]);
		await expect(insert([1])).rejects.toThrow();
		await expectSettled();
	});

	it("drops an index of the field in the same migration", async () => {
		await setup(item(string, { indexes: [{ fields: ["value"] }] }));
		await insert(["1"]);
		await (await change(item({ type: "number" }))).apply();
		expect(await values()).toEqual([1]);
		await expectSettled();
	});

	it("fills empty rows of a field that becomes required as well", async () => {
		await setup(item(string));
		await insert(["1", null]);

		const session = await change(item({ type: "number", required: true }));
		const [conflict] = await session.findDataConflicts();
		expect(conflict).toMatchObject({ kind: "missing_value" });
		expect(await answerConflict(session, conflict!, "value:9")).toBe(true);
		expect(await session.findDataConflicts()).toEqual([]);
		await session.apply();
		expect(await values()).toEqual([1, 9]);
		await expectSettled();
	});

	it("converts a field of a renamed model", async () => {
		await setup(item(string));
		await insert(["1"]);
		const session = await change({
			...item({ type: "number" }),
			name: "thing",
		});
		for (const { id } of session.ambiguous) {
			session.resolveAmbiguous(id, "rename");
		}
		await session.apply();
		expect(await datrix.findMany("thing")).toMatchObject([{ value: 1 }]);
		await expectSettled();
	});

	it("does not show values of sensitive fields", async () => {
		await setup(item({ ...string, sensitive: true }));
		await insert(["secret-1"]);
		const session = await change(item({ type: "number", sensitive: true }));
		const conflicts = await session.findDataConflicts();
		expect(conflicts).toMatchObject([{ values: ["***"] }]);
		expect(JSON.stringify(conflicts)).not.toContain("secret-1");
	});

	it("tells in the plan what is converted", async () => {
		await setup(item(string));
		const session = await change(item({ type: "number" }));
		expect(session.getPlan().operations.flatMap(describeOperation)).toEqual([
			{
				type: "dataTransfer",
				description: "Convert 'items.value' from string to number",
			},
			{ type: "modifyColumn", table: "items", column: "value" },
		]);
	});
});
