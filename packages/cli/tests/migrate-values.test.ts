/**
 * `datrix migrate` for fields that become required, with a real session. Runs
 * against the database selected with `ADAPTER` / `ID_TYPE`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Datrix, FieldDefinition, SchemaDefinition } from "@datrix/core";
import {
	createDatrixWithSchemas,
	getTmpDir,
} from "../../core/tests/migration/e2e/setup/config";
import { dropAllTables } from "../../core/tests/migration/e2e/setup/helpers";
import { migrateCommand } from "../src/commands/migrate";
import type { MigrateCommandOptions } from "../src/types";
import { ask, isInteractive } from "../src/utils/prompt";

vi.mock("../src/utils/prompt", () => ({
	ask: vi.fn(),
	isInteractive: vi.fn(),
}));

const item = (fields: Record<string, object> = {}): SchemaDefinition => ({
	name: "item",
	fields: {
		no: { type: "number" },
		...(fields as Record<string, FieldDefinition>),
	},
});
const text = { type: "string", maxLength: 20 };

describe("datrix migrate with rows without a value", () => {
	const tmpDir = getTmpDir("cli_migrate_values");
	let datrix: Datrix;
	let output: string[];

	beforeEach(() => {
		vi.mocked(ask).mockReset();
		vi.mocked(isInteractive).mockReturnValue(false);
		output = [];
		for (const method of ["log", "warn", "info"] as const) {
			vi.spyOn(console, method).mockImplementation((...args) => {
				output.push(args.join(" "));
			});
		}
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix.shutdown();
	});

	async function setup(
		before: SchemaDefinition,
		rows: object[],
		after: SchemaDefinition,
	): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, [before]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
		for (const row of rows) await datrix.create("item", row as never);
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, [after], true);
	}

	const run = async (options: MigrateCommandOptions) =>
		migrateCommand(options, await datrix.beginMigrate());

	async function preview(...resolve: string[]) {
		let json = "";
		const spy = vi.spyOn(process.stdout, "write").mockImplementation(((
			chunk: string,
			done?: () => void,
		) => {
			json += chunk;
			if (typeof done === "function") done();
			return true;
		}) as typeof process.stdout.write);
		await run({ dryRun: true, json: true, resolve });
		spy.mockRestore();
		return JSON.parse(json);
	}

	const values = async (field: string) =>
		(
			await datrix.findMany("item", {
				orderBy: [{ field: "no", direction: "asc" }],
			} as never)
		).map((row) => (row as Record<string, unknown>)[field]);

	it("takes values with --resolve", async () => {
		await setup(
			item(),
			[{ no: 1 }, { no: 2 }],
			item({
				status: { ...text, required: true },
				rank: { type: "number", required: true, min: 1 },
			}),
		);
		const open = await preview();
		expect(open).toMatchObject({
			ready: false,
			questions: [
				{
					id: "items.status",
					rows: { count: 2 },
					field: { name: "status", type: "string" },
					options: [{ resolve: "items.status=value:<value>" }],
				},
				{ id: "items.rank", field: { type: "number" } },
			],
		});
		await expect(run({ yes: true })).rejects.toThrow(
			/--resolve "items\.status=value:<value>"/,
		);
		for (const [bad, reason] of [
			["value:many", /expected a number/],
			["value:0", /does not accept this value/],
			["set_null", /Invalid answer 'set_null'/],
		] as const) {
			await expect(
				run({ yes: true, resolve: [`items.rank=${bad}`] }),
			).rejects.toThrow(reason);
		}

		const answers = ["items.status=value:in stock ", "items.rank=value:3"];
		const ready = await preview(...answers);
		expect(ready).toMatchObject({
			ready: true,
			questions: [],
			unusedAnswers: [],
		});
		expect(ready.operations).toContainEqual({
			type: "fillColumn",
			table: "items",
			column: "status",
			value: "in stock ",
		});
		await run({ yes: true, resolve: answers });
		expect(output.join("\n")).toContain('items.status = "in stock "');
		expect(await values("status")).toEqual(["in stock ", "in stock "]);
		expect(await values("rank")).toEqual([3, 3]);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
	});

	it("asks until the value fits", async () => {
		await setup(
			item({ rank: { type: "number" } }),
			[{ no: 1, rank: 5 }, { no: 2 }],
			item({ rank: { type: "number", required: true } }),
		);
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(ask)
			.mockResolvedValueOnce("1")
			.mockResolvedValueOnce("many")
			.mockResolvedValueOnce("7")
			.mockResolvedValueOnce("y");
		await run({});
		expect(ask).toHaveBeenCalledTimes(4);
		expect(output.join("\n")).toContain("expected a number");
		expect(await values("rank")).toEqual([5, 7]);
	});

	it("looks for conflicts again after an answer", async () => {
		const code = { ...text, unique: true };
		await setup(
			item({ code }),
			[{ no: 1, code: "x" }, { no: 2 }],
			item({ code: { ...code, required: true } }),
		);
		expect(await preview("items.code=value:x")).toMatchObject({
			ready: false,
			questions: [
				{
					id: "unique:items.code",
					options: [],
					filled: ["code"],
					duplicates: [{ values: ["x"], count: 2 }],
				},
			],
		});
		await expect(
			run({ yes: true, resolve: ["items.code=value:x"] }),
		).rejects.toThrow(
			/Correct the rows of unique:items\.code first.*Another value/,
		);
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(ask).mockResolvedValueOnce("1").mockResolvedValueOnce("x");
		await expect(run({})).rejects.toThrow(/Nothing was changed/);
		expect(await values("code")).toEqual(["x", null]);
	});

	it("clears values that do not fit a new type", async () => {
		await setup(
			item({ price: text }),
			[{ no: 1, price: "1.5" }, { no: 2, price: "free" }, { no: 3 }],
			item({ price: { type: "number" } }),
		);
		const [question] = (await preview()).questions;
		expect(question).toMatchObject({
			id: "values:items.price",
			rows: { count: 1 },
			options: [{ resolve: "values:items.price=set_null" }],
		});
		await expect(run({ yes: true })).rejects.toThrow(/Nothing was changed/);
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(ask).mockResolvedValueOnce("1").mockResolvedValueOnce("y");
		await run({});
		expect(output.join("\n")).toContain(question.message);
		expect(await values("price")).toEqual([1.5, null, null]);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
	});

	it("stops at values that do not fit a required field", async () => {
		const price = { ...text, required: true };
		await setup(
			item({ price }),
			[{ no: 1, price: "free" }],
			item({ price: { type: "number", required: true } }),
		);
		vi.mocked(isInteractive).mockReturnValue(true);
		await expect(run({})).rejects.toThrow(
			"Correct the rows of values:items.price first. Nothing was changed.",
		);
		expect(ask).not.toHaveBeenCalled();
	});

	it("does not show secret values", async () => {
		const secret = { ...text, sensitive: true };
		await setup(
			item({ code: secret }),
			[{ no: 1 }],
			item({ code: { ...secret, required: true, pattern: /^s3/ } }),
		);
		const fails = async (...resolve: string[]) =>
			run({ yes: true, resolve }).then(
				() => expect.unreachable(),
				(error: Error) => error.message,
			);
		const messages = [
			await fails("items.code=value:hidden"),
			await fails("items.code:value:hidden"),
			JSON.stringify(
				await preview("items.code=value:s3hidden", "items.cod=value:s3hidden"),
			),
		];
		await run({
			yes: true,
			resolve: ["items.code=value:s3hidden", "items.cod=value:s3hidden"],
		});
		expect([...messages, ...output].join("\n")).not.toContain("hidden");
		expect(messages[2]).toContain('"unusedAnswers":["items.cod=value:***"]');
		expect(await datrix.count("item", { no: 1 } as never)).toBe(1);
		expect(await values("code")).toEqual(["s3hidden"]);
	});
});
