/**
 * Fields that become required on tables with rows: asked about before anything
 * is changed, with the same result on every database.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	answerConflict,
	conflictQuestion,
	describeOperation,
	diagnose,
	maskAnswer,
} from "@datrix/core";
import type {
	DataConflict,
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

type Fields = Record<string, FieldDefinition>;

const item = (
	fields: Fields = {},
	extra: Partial<SchemaDefinition> = {},
): SchemaDefinition => ({
	name: "item",
	fields: { no: { type: "number" }, ...fields },
	...extra,
});

const status = (options: object = {}): Fields => ({
	status: { type: "string", maxLength: 40, ...options } as FieldDefinition,
});

describe("Missing values", () => {
	const tmpDir = getTmpDir("missing_values");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(...schemas: SchemaDefinition[]): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, schemas);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	async function change(
		...schemas: SchemaDefinition[]
	): Promise<MigrationSession> {
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, true);
		const session = await datrix.beginMigrate();
		autoResolveAmbiguous(session, "rename");
		return session;
	}

	const create = async (data: Record<string, unknown>) =>
		(await datrix.create("item", data as never)).id;

	const values = async (field = "status", model = "item") =>
		(
			await datrix.findMany(model, {
				orderBy: [{ field: "no", direction: "asc" }],
			} as never)
		).map((row) => (row as Record<string, unknown>)[field]);

	const steps = (session: MigrationSession) =>
		session
			.getPlan()
			.operations.flatMap(describeOperation)
			.map((step) => step.type);

	async function answer(
		session: MigrationSession,
		text: string,
	): Promise<readonly DataConflict[]> {
		const [conflict] = await session.findDataConflicts();
		expect(await answerConflict(session, conflict!, text)).toBe(true);
		return session.findDataConflicts();
	}

	async function applied(session: MigrationSession): Promise<void> {
		await session.apply();
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect((await diagnose(datrix)).flatMap((r) => r.issues)).toEqual([]);
	}

	/** Nothing was changed: the column is not there, or still optional */
	async function expectUnchanged(field = "status"): Promise<void> {
		const { fields } = (await datrix.getAdapter().getTableSchema("items"))!;
		expect(fields[field]?.required ?? false).toBe(false);
	}

	it("asks for the value of a new required field", async () => {
		await setup(item());
		const ids = [await create({ no: 1 }), await create({ no: 2 })];
		const session = await change(item(status({ required: true })), {
			name: "extra",
			fields: { no: { type: "number" } },
		});

		const conflicts = await session.findDataConflicts();
		expect(conflicts).toMatchObject([
			{
				kind: "missing_value",
				id: "items.status",
				emptyRows: { count: 2, sampleIds: ids },
				possibleActions: ["fill"],
			},
		]);
		expect(conflictQuestion(conflicts[0]!)).toMatchObject({
			id: "items.status",
			rows: { count: 2 },
			field: { type: "string" },
			options: [{ answer: "value:<value>" }],
		});
		await expect(session.apply()).rejects.toThrow(
			/nothing was changed.*'status' is required, but 2 row/i,
		);
		expect(await datrix.getAdapter().tableExists("extras")).toBe(false);
		await expectUnchanged();

		expect(await answer(session, "value:a: b=c")).toEqual([]);
		expect(steps(session)).toEqual([
			"createTable",
			"addColumn",
			"fillColumn",
			"modifyColumn",
		]);
		await applied(session);
		expect(await values()).toEqual(["a: b=c", "a: b=c"]);
		await expect(create({ no: 3 })).rejects.toThrow();
	});

	it("asks for the empty rows of a field that becomes required", async () => {
		await setup(item(status()));
		await create({ no: 1, status: "x" });
		const id = await create({ no: 2 });
		const session = await change(item(status({ required: true })));
		expect(await session.findDataConflicts()).toMatchObject([
			{ id: "items.status", emptyRows: { count: 1, sampleIds: [id] } },
		]);
		expect(await answer(session, "value:y")).toEqual([]);
		// It is optional already
		expect(steps(session)).toEqual(["fillColumn", "modifyColumn"]);
		await applied(session);
		expect(await values()).toEqual(["x", "y"]);
	});

	it.each<[string, FieldDefinition, string, unknown, string]>([
		["number", { type: "number", min: 0 }, "0", 0, "-1"],
		["boolean", { type: "boolean" }, "false", false, "maybe"],
		[
			"date",
			{ type: "date" },
			"2026-01-31T12:00:00Z",
			new Date("2026-01-31T12:00:00Z"),
			"soon",
		],
		["enum", { type: "enum", values: ["a", "b"] }, "b", "b", "c"],
		["json", { type: "json" }, '{"a":[1,null]}', { a: [1, null] }, "{a"],
		[
			"array",
			{ type: "array", items: { type: "string" }, minItems: 1 },
			'["x","y"]',
			["x", "y"],
			"[]",
		],
		["empty text", { type: "string", maxLength: 3 }, "", "", "long"],
	])("takes a value for %s", async (_type, field, text, value, bad) => {
		const required = { ...field, required: true } as FieldDefinition;
		for (const before of [item(), item({ status: field })]) {
			await setup(before);
			await create({ no: 1 });
			await create({ no: 2 });
			const session = await change(item({ status: required }));
			await expect(answer(session, `value:${bad}`)).rejects.toMatchObject({
				code: "VALIDATION_ERROR",
			});
			expect(await answer(session, `value:${text}`)).toEqual([]);
			await applied(session);
			expect(await values()).toEqual([value, value]);
			await datrix.shutdown();
		}
	});

	it("does not ask when no row is empty", async () => {
		await setup(item(status()));
		const spy = async (session: MigrationSession) => {
			const find = vi.spyOn(datrix.getAdapter(), "findRows");
			expect(await session.findDataConflicts()).toEqual([]);
			return find.mock.calls.length;
		};
		const more: Fields = {
			a: { type: "string", required: true },
			b: { type: "string", required: true },
		};
		// An empty table: one look for all new fields, and one for the changed one
		expect(
			await spy(await change(item({ ...status({ required: true }), ...more }))),
		).toBe(2);
		await change(item(status()));
		await create({ no: 1, status: "x" });
		const session = await change(item(status({ required: true })));
		expect(await spy(session)).toBe(1);
		expect(steps(session)).toEqual(["modifyColumn"]);
		await applied(session);
	});

	it("does not look at rows when nothing becomes required", async () => {
		await setup(item());
		await create({ no: 1 });
		const session = await change(item(status()));
		const find = vi.spyOn(datrix.getAdapter(), "findRows");
		const query = vi.spyOn(datrix.getAdapter(), "executeQuery");
		expect(await session.findDataConflicts()).toEqual([]);
		expect(find).not.toHaveBeenCalled();
		expect(query).not.toHaveBeenCalled();
	});

	describe("defaults", () => {
		it("writes a default without asking", async () => {
			await setup(item(status()));
			await create({ no: 1, status: "x" });
			await create({ no: 2 });
			const session = await change(
				item({
					...status({ required: true, default: "new" }),
					rank: { type: "number", required: true, default: 0 },
				}),
			);
			expect(await session.findDataConflicts()).toEqual([]);
			expect(
				session.getPlan().operations.flatMap(describeOperation),
			).toContainEqual({
				type: "fillColumn",
				table: "items",
				column: "status",
				value: "new",
			});
			await applied(session);
			expect(await values()).toEqual(["x", "new"]);
			expect(await values("rank")).toEqual([0, 0]);
		});

		it("does so without a look at the conflicts first", async () => {
			await setup(item(status()));
			await create({ no: 1 });
			await applied(
				await change(item(status({ required: true, default: "new" }))),
			);
			expect(await values()).toEqual(["new"]);
		});

		it("asks when the default is a function", async () => {
			for (const before of [item(), item(status())]) {
				await setup(before);
				await create({ no: 1 });
				const session = await change(
					item(status({ required: true, default: () => "made" })),
				);
				expect(await session.findDataConflicts()).toHaveLength(1);
				expect(await answer(session, "value:old")).toEqual([]);
				await applied(session);
				await create({ no: 2 });
				expect(await values()).toEqual(["old", "made"]);
				await datrix.shutdown();
			}
		});
	});

	describe("unique fields", () => {
		const unique = status({ required: true, unique: true });

		it("offers no answer for several rows", async () => {
			await setup(item(status({ unique: true })));
			await create({ no: 1 });
			await create({ no: 2 });
			const session = await change(item(unique));
			const [conflict] = await session.findDataConflicts();
			expect(conflict).toMatchObject({
				kind: "missing_value",
				possibleActions: [],
				message: expect.stringMatching(/optional first.*its own value/),
			});
			expect(conflictQuestion(conflict!).options).toEqual([]);
			expect(await answerConflict(session, conflict!, "value:x")).toBe(false);
			await expect(
				session.resolveDataConflict(conflict!, "fill", "x"),
			).rejects.toThrow(/Invalid action/);
			await expect(session.apply()).rejects.toThrow(/nothing was changed/i);
		});

		it("accepts one for a single row, unless it is taken", async () => {
			await setup(item(status({ unique: true })));
			const taken = await create({ no: 1, status: "x" });
			const id = await create({ no: 2 });
			const session = await change(item(unique));
			expect(await answer(session, "value:x")).toMatchObject([
				{
					kind: "duplicate",
					id: "unique:items.status",
					possibleActions: [],
					duplicates: {
						count: 1,
						samples: [
							{ values: ["x"], rows: { count: 2, sampleIds: [taken, id] } },
						],
					},
				},
			]);
			await expect(session.apply()).rejects.toThrow(/nothing was changed/i);

			const again = await change(item(unique));
			expect(await answer(again, "value:y")).toEqual([]);
			await applied(again);
			expect(await values()).toEqual(["x", "y"]);
		});

		it("finds a default that several rows would get", async () => {
			await setup(item(status()));
			await create({ no: 1 });
			await create({ no: 2 });
			const session = await change(
				item(status({ required: true, unique: true, default: "x" })),
			);
			expect(await session.findDataConflicts()).toMatchObject([
				{
					kind: "duplicate",
					duplicates: { samples: [{ values: ["x"], rows: { count: 2 } }] },
				},
			]);
		});

		const pair = { indexes: [{ fields: ["no", "status"], unique: true }] };

		it("checks an index over several columns", async () => {
			await setup(item(status(), pair));
			await create({ no: 1, status: "x" });
			const id = await create({ no: 1 });
			await create({ no: 2 });
			const required = item(status({ required: true }), pair);
			const session = await change(required);
			expect(await answer(session, "value:x")).toMatchObject([
				{
					id: "unique:items.no+status",
					duplicates: {
						count: 1,
						samples: [{ values: [1, "x"], rows: { count: 2 } }],
					},
				},
			]);
			const again = await change(required);
			expect(await answer(again, "value:y")).toEqual([]);
			await applied(again);
			expect(await values()).toHaveLength(3);
			expect(await datrix.findById("item", id)).toMatchObject({ status: "y" });
			await expect(create({ no: 2, status: "y" })).rejects.toThrow();
		});

		it("checks a new column in an index", async () => {
			await setup(item());
			await create({ no: 1 });
			await create({ no: 1 });
			await create({ no: 2 });
			const expected = {
				id: "unique:items.no+status",
				duplicates: {
					count: 1,
					samples: [{ values: [1, "x"], rows: { count: 2 } }],
				},
			};
			const session = await change(item(status({ required: true }), pair));
			expect(await answer(session, "value:x")).toMatchObject([expected]);
			// Adapters write a default into optional columns, too
			const withDefault = await change(item(status({ default: "x" }), pair));
			expect(await withDefault.findDataConflicts()).toMatchObject([expected]);
		});

		it("checks two filled columns together", async () => {
			const two = (required: boolean) =>
				item(
					{
						a: { type: "string", maxLength: 9, required },
						b: { type: "string", maxLength: 9, required },
					},
					{ indexes: [{ fields: ["a", "b"], unique: true }] },
				);
			const run = async (rows: object[], expected: unknown[][]) => {
				await setup(two(false));
				for (const row of rows) await create(row as never);
				const session = await change(two(true));
				for (const conflict of await session.findDataConflicts()) {
					const { column } = conflict as { column: string };
					await answerConflict(session, conflict, `value:${column}0`);
				}
				const found = await session.findDataConflicts();
				expect(
					found.flatMap((conflict) =>
						conflict.kind === "duplicate"
							? conflict.duplicates.samples.map((sample) => sample.values)
							: [],
					),
				).toEqual(expected);
				if (expected.length === 0) await applied(session);
				await datrix.shutdown();
			};
			await run([{ a: "a0", b: "k" }, { b: "k" }, { a: "z" }], [["a0", "k"]]);
			await run([{}, { a: "a0" }, { b: "z" }], [["a0", "b0"]]);
			await run([{}, { a: "z" }, { b: "z" }, { a: "a0", b: "k" }], []);
		});

		it("respects a constraint that is removed, until it is", async () => {
			// MongoDB drops indexes at the end
			for (const [before, after] of [
				[item(status(), pair), item(status({ required: true }))],
				[item(status({ unique: true })), item(status({ required: true }))],
			] as const) {
				await setup(before);
				await create({ no: 1, status: "x" });
				await create({ no: 1 });
				const session = await change(after);
				expect(await answer(session, "value:x")).toMatchObject([
					{
						kind: "duplicate",
						message: expect.stringMatching(/migration of its own first/),
					},
				]);
				const again = await change(after);
				expect(await answer(again, "value:y")).toEqual([]);
				await applied(again);
				expect((await values()).sort()).toEqual(["x", "y"]);
				await create({ no: 1, status: "x" });
				await datrix.shutdown();
			}
		});
	});

	it("follows a table and a column renamed in the same migration", async () => {
		const fields = (code: string, required: boolean): Fields => ({
			[code]: { type: "string", maxLength: 9 },
			a: { type: "string" },
			b: { type: "string" },
			c: { type: "string" },
			d: { type: "string" },
			...status({ required }),
		});
		const index = (code: string) => ({
			indexes: [{ fields: [code, "status"], unique: true }],
		});
		await setup(item(fields("code", false), index("code")));
		await create({ no: 1, code: "k", status: "x" });
		await create({ no: 2, code: "k" });
		const thing = { ...item(fields("key", true), index("key")), name: "thing" };
		const session = await change(thing);
		autoResolveAmbiguous(session, "rename");
		const conflicts = await answer(session, "value:x");
		expect(conflicts).toMatchObject([
			{ id: "unique:things.key+status", duplicates: { count: 1 } },
		]);
		const again = await change(thing);
		autoResolveAmbiguous(again, "rename");
		expect(await answer(again, "value:y")).toEqual([]);
		await applied(again);
		expect(await values("status", "thing")).toEqual(["x", "y"]);
		expect(await values("key", "thing")).toEqual(["k", "k"]);
	});

	it("does not reveal the value of a sensitive field", async () => {
		await setup(item(status()));
		await create({ no: 1, status: "s3cret" });
		await create({ no: 2 });
		const session = await change(
			item(
				status({
					required: true,
					sensitive: true,
					unique: true,
					pattern: /^s3/,
				}),
			),
		);
		const [conflict] = await session.findDataConflicts();
		const question = conflictQuestion(conflict!);
		expect(question.field).toEqual({
			name: "status",
			type: "string",
			sensitive: true,
		});
		expect(maskAnswer("value:s3cret", question)).toBe("value:***");
		expect(maskAnswer("value:s3cret")).toBe("value:***");
		expect(
			maskAnswer("value:x", {
				...question,
				field: { name: "status", type: "string" },
			}),
		).toBe("value:x");

		const error: Error = await answer(session, "value:hidden").then(
			() => expect.unreachable(),
			(reason: Error) => reason,
		);
		expect(JSON.stringify(error) + error.message).not.toContain("hidden");
		const found = await answer(session, "value:s3cret");
		expect(found).toHaveLength(1);
		expect(JSON.stringify([found, session.getPlan().operations])).not.toContain(
			"s3cret",
		);
	});

	it("does not reveal it when the database refuses it", async () => {
		await setup(item(status()));
		await create({ no: 1 });
		const session = await change(
			item(status({ required: true, sensitive: true })),
		);
		expect(await answer(session, "value:s3cret")).toEqual([]);
		const fill = session
			.getPlan()
			.operations.find((operation) => operation.type === "dataTransfer")!;
		const runner = {
			executeQuery: () => Promise.reject(new Error("refused 's3cret'")),
		};
		await expect(
			fill.type === "dataTransfer" && fill.execute(runner as never),
		).rejects.toThrow(/^Could not write the value into 'items.status'$/);
	});
});
