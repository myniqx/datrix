/**
 * Migrations and repairs through the RPC interface. Runs against the database
 * selected with `ADAPTER` / `ID_TYPE`, like the tests of core.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
	Datrix,
	DatrixRecord,
	FieldDefinition,
	SchemaDefinition,
	Transaction,
} from "@datrix/core";
import {
	createDatrixWithSchemas,
	getTmpDir,
} from "../../core/tests/migration/e2e/setup/config";
import { getMissingId } from "../../core/tests/migration/e2e/setup/adapter";
import { dropAllTables } from "../../core/tests/migration/e2e/setup/helpers";
import {
	clearUnchecked,
	setUnchecked,
} from "../../core/tests/migration/e2e/setup/unchecked";
import { type PanelHandle, startPanel } from "../src/index";
import { decode, encode } from "../src/shared/codec";
import type {
	Diagnosis,
	FixOutcome,
	IdConversion,
	MigrationOutcome,
	MigrationPlanView,
	MigrationStatus,
	RpcResponse,
} from "../src/shared/protocol";

const text: FieldDefinition = { type: "string", maxLength: 80 };
const item = (
	fields: Record<string, FieldDefinition> = { title: text },
	extra: Partial<SchemaDefinition> = {},
): SchemaDefinition => ({ name: "item", fields, ...extra });
const owner: SchemaDefinition = { name: "owner", fields: { name: text } };
const belongsTo = (required = false): FieldDefinition => ({
	type: "relation",
	kind: "belongsTo",
	model: "owner",
	required,
});

let datrix: Datrix | undefined;
let panel: PanelHandle | undefined;
let tmpDir: string;

beforeAll(() => {
	tmpDir = getTmpDir("panel_migrate");
});

afterEach(async () => {
	await panel?.close();
	await datrix?.shutdown();
	panel = undefined;
	datrix = undefined;
});

async function open(
	schemas: SchemaDefinition[],
	options: Parameters<typeof startPanel>[1] = {},
	fresh = false,
): Promise<Datrix> {
	await panel?.close();
	await datrix?.shutdown();
	const instance = await createDatrixWithSchemas(tmpDir, schemas, !fresh);
	if (fresh) await dropAllTables(instance.getAdapter());
	panel = await startPanel(instance, {
		port: 0,
		webRoot: "/nonexistent",
		...options,
	});
	datrix = instance;
	return instance;
}

/** An empty database with these schemas, migrated */
async function setup(...schemas: SchemaDefinition[]): Promise<Datrix> {
	const instance = await open(schemas, {}, true);
	await (await instance.beginMigrate()).apply();
	return instance;
}

async function rpc(method: string, ...args: unknown[]): Promise<RpcResponse> {
	const response = await fetch(`http://127.0.0.1:${panel!.port}/rpc`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${panel!.token}`,
			"content-type": "application/json",
		},
		body: encode({ method, args }),
	});
	return decode(await response.text()) as RpcResponse;
}

async function call<T>(method: string, ...args: unknown[]): Promise<T> {
	const response = await rpc(method, ...args);
	if (!response.ok) throw new Error(JSON.stringify(response.error));
	return response.result as T;
}

async function errorCode(method: string, ...args: unknown[]): Promise<string> {
	const response = await rpc(method, ...args);
	return response.ok ? "no error" : response.error.code;
}

const status = () => call<MigrationStatus>("migrate.status");
const plan = () => call<MigrationPlanView>("migrate.plan");
const resolve = (id: string, answers: Record<string, string>) =>
	call<MigrationPlanView>("migrate.resolve", id, answers);
const apply = (id: string) => call<MigrationOutcome>("migrate.apply", id);
const create = async (model: string, data: object) =>
	((await datrix!.create(model, data as never)) as DatrixRecord).id;
const rows = async (model: string) =>
	(await datrix!.findMany(model, {
		orderBy: [{ field: "id", direction: "asc" }],
	})) as DatrixRecord[];

it("shows everything that follows from a renamed model", async () => {
	const models = (name: string): SchemaDefinition[] => [
		{
			name,
			fields: {
				title: text,
				email: text,
				phone: text,
				city: text,
				tags: { type: "relation", kind: "manyToMany", model: "tag" },
			},
		},
		{ name: "tag", fields: { label: text } },
	];
	await setup(...models("customer"));
	const tag = await create("tag", { label: "a" });
	await create("customer", { title: "ann", tags: [tag] });
	await open(models("client"));

	const first = await plan();
	const table = first.questions.find(({ id }) => id.startsWith("table:"))!;
	const junction = "junction_rename:customer_tag->client_tag";
	expect(first.questions.map(({ id }) => id)).toContain(junction);

	// The links follow without an answer of their own
	const second = await resolve(first.id, { [table.id]: "rename" });
	expect(second.questions.map(({ id }) => id)).toEqual([table.id]);
	expect(second.ready).toBe(true);
	expect(second.changes!.map(({ type }) => type)).toEqual(
		expect.arrayContaining(["renameTable", "renameColumn"]),
	);
	expect(second.changes!.map(({ type }) => type)).not.toContain("dropColumn");

	// Until the first answer changes
	const third = await resolve(second.id, { [table.id]: "drop_and_add" });
	expect(third.questions.map(({ id, answer }) => [id, answer])).toContainEqual([
		junction,
		null,
	]);

	const last = await resolve(third.id, { [table.id]: "rename" });
	expect((await apply(last.id)).ok).toBe(true);
	expect((await plan()).pending).toBe(false);
	expect(
		await datrix!.findMany("client", { populate: { tags: true } }),
	).toMatchObject([{ title: "ann", tags: [{ label: "a" }] }]);
});

describe("status", () => {
	it("knows a new database without writing to it", async () => {
		const instance = await open([item(), owner], {}, true);
		// dropAllTables may keep the tables of Datrix
		const adapter = instance.getAdapter();
		for (const table of await adapter.getTables())
			await adapter.dropTable(table);
		if (await adapter.tableExists("_datrix"))
			await adapter.dropTable("_datrix");

		const result = await status();
		expect(result.pending).toBe(true);
		expect([...result.outdated].sort()).toEqual(["item", "owner"]);
		expect(await adapter.tableExists("_datrix")).toBe(false);

		// The plan does write them, and creates everything
		const first = await plan();
		const outcome = await apply(first.id);
		expect(outcome.ok).toBe(true);
		expect(await status()).toEqual({ pending: false, outdated: [] });
	});

	it("names the schemas that cannot be used yet", async () => {
		await setup(item(), owner);
		expect(await status()).toEqual({ pending: false, outdated: [] });
		await open([
			item({ title: text, note: text }),
			{ ...owner, indexes: [{ fields: ["name"] }] },
			{ name: "extra", fields: { name: text } },
		]);
		const result = await status();
		expect(result.pending).toBe(true);
		expect([...result.outdated].sort()).toEqual(["extra", "item"]);
	});
});

describe("plan", () => {
	it("describes every change and marks what deletes data", async () => {
		await setup(item({ title: text, count: { type: "number" } }), owner);
		await create("owner", { name: "a" });
		await open([
			item({ title: { ...text, required: true } as FieldDefinition }),
			{ name: "zebra", fields: { stripes: { type: "number" } } },
		]);
		let current = await plan();
		current = await resolve(
			current.id,
			Object.fromEntries(
				current.questions.map(({ id }) => [id, "drop_and_add"]),
			),
		);
		expect(current.ready).toBe(true);
		const byText = Object.fromEntries(
			current.changes!.map((change) => [change.text, change]),
		);
		expect(byText["Delete column count"]).toMatchObject({
			table: "items",
			destructive: true,
		});
		expect(byText["Delete table owners"]).toMatchObject({
			destructive: true,
			records: 1,
		});
		expect(byText["Create table zebras"]).toMatchObject({ destructive: false });
		expect(byText["Change column title"]).toMatchObject({
			details: ["optional → required"],
			destructive: false,
		});
	});

	it("masks the default of a secret field", async () => {
		await setup(item());
		await open([
			item({
				title: text,
				pin: { ...text, sensitive: true, default: "s3cret" } as FieldDefinition,
			}),
		]);
		const response = await rpc("migrate.plan");
		expect(JSON.stringify(response)).not.toContain("s3cret");
		expect(JSON.stringify(response)).toContain("***");
	});

	it("is empty when nothing changed", async () => {
		await setup(item());
		const current = await plan();
		expect(current).toMatchObject({ pending: false, ready: true, changes: [] });
		expect(await errorCode("migrate.apply", current.id)).toBe(
			"PANEL_INVALID_REQUEST",
		);
	});
});

describe("unique columns the database does not enforce", () => {
	it("are part of a plan without changes", async () => {
		const unique = item({
			title: { ...text, unique: true } as FieldDefinition,
		});
		const instance = await setup(unique);
		expect((await plan()).unenforcedUnique).toEqual([]);

		// What versions up to 0.3.2 left behind on some databases
		Object.defineProperty(instance.getAdapter(), "inspector", {
			value: { getIndexes: async () => [] },
		});
		expect(await plan()).toMatchObject({
			pending: false,
			unenforcedUnique: [{ table: "items", columns: ["title"] }],
		});
		// The badge only tells whether there is something to migrate
		expect(await status()).toEqual({ pending: false, outdated: [] });
	});

	it("are listed next to indexes that do not help with sorting", async () => {
		const instance = await setup({
			...item(),
			indexes: [{ fields: ["title"] }],
		});
		expect((await plan()).outdatedIndexes).toEqual([]);

		const old = {
			name: "old_index",
			fields: ["title"],
			unique: false,
			lacksId: true,
		};
		const inspect = (getSortIndexes: () => Promise<unknown>) =>
			Object.defineProperty(instance.getAdapter(), "inspector", {
				configurable: true,
				value: { getIndexes: async () => [old], getSortIndexes },
			});
		inspect(async () => new Map([["items", [old]]]));
		expect(await plan()).toMatchObject({
			pending: false,
			outdatedIndexes: [{ table: "items", name: "old_index" }],
		});

		// Only a hint
		inspect(async () => {
			throw new Error("not allowed");
		});
		expect((await plan()).outdatedIndexes).toEqual([]);
	});

	it("are not looked for while there are changes", async () => {
		await setup(item());
		await open([item({ title: text, note: text })]);
		expect(await plan()).toMatchObject({
			unenforcedUnique: null,
			outdatedIndexes: null,
		});
	});
});

describe("answers", () => {
	const renamed = item({ headline: text });
	const question = "items.title->headline";

	async function start() {
		await setup(item());
		await create("item", { title: "kept" });
		await open([renamed]);
		return plan();
	}

	it("refuses to apply open questions", async () => {
		const current = await start();
		expect(current).toMatchObject({
			ready: false,
			changes: null,
			questions: [
				{
					id: question,
					schema: "item",
					answer: null,
					options: [{ answer: "rename" }, { answer: "drop_and_add" }],
				},
			],
		});
		expect(await errorCode("migrate.apply", current.id)).toBe(
			"PANEL_UNANSWERED",
		);
		// The plan can still be answered
		expect((await resolve(current.id, { [question]: "rename" })).ready).toBe(
			true,
		);
	});

	it("keeps the data of a rename", async () => {
		const current = await resolve((await start()).id, { [question]: "rename" });
		expect(current.changes).toMatchObject([
			{ text: "Rename column title to headline", destructive: false },
		]);
		const outcome = await apply(current.id);
		expect(outcome).toMatchObject({
			ok: true,
			error: null,
			changes: [{ status: "completed" }],
		});
		expect(await rows("item")).toMatchObject([{ headline: "kept" }]);
	});

	it("takes an answer back", async () => {
		const first = await resolve((await start()).id, { [question]: "rename" });
		const second = await resolve(first.id, { [question]: "drop_and_add" });
		expect(second.changes!.map((change) => change.text).sort()).toEqual([
			"Add column headline",
			"Delete column title",
		]);
		const open = await resolve(second.id, {});
		expect(open.ready).toBe(false);
	});

	it("remembers answers while another page is open", async () => {
		await resolve((await start()).id, { [question]: "rename" });
		expect((await plan()).questions).toMatchObject([{ answer: "rename" }]);
	});

	it("refuses impossible answers and keeps the plan", async () => {
		const current = await start();
		for (const answers of [
			{ [question]: "nope" },
			{ [question]: 1 },
			null,
			"rename",
		]) {
			expect(await errorCode("migrate.resolve", current.id, answers)).toBe(
				"PANEL_INVALID_REQUEST",
			);
		}
		expect(
			(await resolve(current.id, { gone: "rename" })).questions,
		).toMatchObject([{ answer: null }]);
	});
});

describe("outdated plans", () => {
	async function pending() {
		await setup(item());
		await open([item({ title: text, note: text })]);
		return plan();
	}

	it("accepts only the latest plan", async () => {
		const first = await pending();
		const second = await plan();
		expect(await errorCode("migrate.apply", first.id)).toBe("PANEL_OUTDATED");
		expect(await errorCode("migrate.resolve", first.id, {})).toBe(
			"PANEL_OUTDATED",
		);
		for (const id of [undefined, null, "", 1]) {
			expect(await errorCode("migrate.apply", id)).toBe("PANEL_OUTDATED");
		}
		await status();
		expect((await apply(second.id)).ok).toBe(true);
		expect(await errorCode("migrate.apply", second.id)).toBe("PANEL_OUTDATED");
	});

	it("notices that the database was migrated by someone else", async () => {
		const current = await pending();
		await (await datrix!.beginMigrate()).apply();
		expect(await errorCode("migrate.apply", current.id)).toBe("PANEL_OUTDATED");
		expect((await plan()).pending).toBe(false);
	});

	it("runs only one of two simultaneous calls", async () => {
		const current = await pending();
		const history = () => datrix!.raw.count("_datrix_migration");
		const before = await history();
		const responses = await Promise.all([
			rpc("migrate.apply", current.id),
			rpc("migrate.plan"),
			rpc("migrate.apply", current.id),
			rpc("migrate.apply", current.id),
		]);
		const [, planned] = responses;
		const applied = responses.filter(
			(response) => response.ok && response !== planned,
		);
		expect(applied).toHaveLength(1);
		expect(await history()).toBe(before + 1);
	});

	it("does not write records during a migration", async () => {
		const current = await pending();
		const adapter = datrix!.getAdapter();
		const begin = adapter.beginTransaction.bind(adapter);
		let release = (): void => {};
		const blocked = new Promise<void>((done) => (release = done));
		const started = vi.fn();
		adapter.beginTransaction = async (): Promise<Transaction> => {
			started();
			await blocked;
			Reflect.deleteProperty(adapter, "beginTransaction");
			return begin();
		};
		const running = apply(current.id);
		await vi.waitFor(() => expect(started).toHaveBeenCalled());
		expect(panel!.busy).toBe(true);
		expect(await errorCode("create", "item", { title: "x" })).toBe(
			"PANEL_BUSY",
		);

		// Stopping the panel waits for the migration
		const closed = vi.fn();
		const closing = panel!.close().then(closed);
		await new Promise((done) => setTimeout(done, 50));
		expect(closed).not.toHaveBeenCalled();
		release();
		expect((await running).ok).toBe(true);
		await closing;
		panel = undefined;
		expect((await datrix!.beginMigrate()).hasChanges()).toBe(false);
	});
});

describe("data conflicts", () => {
	it("assigns a record to rows without one", async () => {
		await setup(item(), owner);
		const id = await create("owner", { name: "Ada" });
		const first = await create("item", { title: "a" });
		await open([item({ title: text, owner: belongsTo(true) }), owner]);

		const current = await plan();
		expect(current).toMatchObject({
			ready: false,
			questions: [
				{
					id: "items.ownerId",
					schema: "item",
					target: "owner",
					rows: { count: 1, sampleIds: [first] },
					options: [{ answer: "assign:<id>" }],
				},
			],
		});
		const missing = await rpc("migrate.resolve", current.id, {
			"items.ownerId": "assign:999999",
		});
		expect(missing).toMatchObject({
			ok: false,
			error: { message: expect.stringContaining("has no record") },
		});
		const ready = await resolve(current.id, {
			"items.ownerId": `assign:${id}`,
		});
		expect(
			ready.changes!.some((change) => change.type === "fillForeignKey"),
		).toBe(true);
		expect((await apply(ready.id)).ok).toBe(true);
		expect(await datrix!.count("item", { ownerId: id } as never)).toBe(1);
	});

	it("asks again when another answer makes this one impossible", async () => {
		const other: SchemaDefinition = { name: "other", fields: { name: text } };
		const link = (model: string): FieldDefinition => ({
			type: "relation",
			kind: "belongsTo",
			model,
			foreignKey: "linkId",
			required: model === "other",
		});
		await setup(item({ link: link("owner") }), owner, other);
		const target = await create("other", { name: "b" });
		// Integer ids of the two tables must not match by chance
		await create("owner", { name: "first" });
		await create("item", {
			link: { connect: await create("owner", { name: "a" }) },
		});
		await open([item({ link: link("other") }), owner, other]);
		const model = "fk_model_change:items.link";
		const kept = await resolve((await plan()).id, { [model]: "keep_column" });
		const answers = {
			[model]: "keep_column",
			"items.linkId": `assign:${target}`,
		};
		const ready = await resolve(kept.id, answers);
		expect(ready.ready).toBe(true);
		// The record of the earlier answer is gone in the meantime
		await call("delete", "other", target);
		const again = await resolve(ready.id, {
			...answers,
			[model]: "drop_and_recreate",
		});
		expect(
			again.questions.find(({ id }) => id === "items.linkId")?.answer,
		).toBeNull();
		expect(again.ready).toBe(false);
	});

	it("sets links to missing records to null", async () => {
		const other: SchemaDefinition = { name: "other", fields: { name: text } };
		const link = (model: string): FieldDefinition => ({
			type: "relation",
			kind: "belongsTo",
			model,
			foreignKey: "linkId",
		});
		await setup(item({ link: link("owner") }), owner, other);
		const id = await create("owner", { name: "a" });
		await create("item", { link: { connect: id } });
		await open([item({ link: link("other") }), owner, other]);

		let current = await plan();
		const keep = Object.fromEntries(
			current.questions.map(({ id }) => [id, "keep_column"]),
		);
		if (current.changes === null) current = await resolve(current.id, keep);
		const conflict = current.questions.find(
			(entry) => entry.id === "items.linkId",
		);
		expect(conflict).toMatchObject({
			rows: { count: 1 },
			options: [{ answer: "set_null" }],
		});
		const ready = await resolve(current.id, {
			...Object.fromEntries(
				current.questions.map(({ id, answer }) => [id, answer ?? "set_null"]),
			),
		});
		expect(
			ready.changes!.find((change) => change.type === "fillForeignKey"),
		).toMatchObject({ destructive: true });
		expect((await apply(ready.id)).ok).toBe(true);
		expect(
			await datrix!.count("item", { linkId: { $null: true } } as never),
		).toBe(1);
	});

	it("lists duplicates that have to be corrected first", async () => {
		await setup(item());
		const ids = [
			await create("item", { title: "same" }),
			await create("item", { title: "same" }),
		];
		await create("item", { title: "other" });
		await open([item({ title: { ...text, unique: true } as FieldDefinition })]);

		const current = await plan();
		expect(current).toMatchObject({
			ready: false,
			outdated: [],
			questions: [
				{
					id: "unique:items.title",
					schema: "item",
					options: [],
					duplicates: [{ values: ["same"], count: 2, sampleIds: ids }],
				},
			],
		});
		expect(await errorCode("migrate.apply", current.id)).toBe(
			"PANEL_UNANSWERED",
		);
		await call("update", "item", ids[1], { title: "changed" });
		const next = await plan();
		expect(next).toMatchObject({ ready: true, questions: [] });
		expect((await apply(next.id)).ok).toBe(true);
	});

	it("refuses a plan when duplicates appear before it is applied", async () => {
		await setup(item());
		await create("item", { title: "same" });
		await open([item({ title: { ...text, unique: true } as FieldDefinition })]);
		const current = await plan();
		expect(current.ready).toBe(true);
		await create("item", { title: "same" });
		expect(await errorCode("migrate.apply", current.id)).toBe("PANEL_OUTDATED");
		expect((await plan()).questions).toHaveLength(1);
	});
});

describe("rows without a value", () => {
	const required = (options: object = {}) =>
		item({
			title: text,
			code: { ...text, required: true, ...options } as FieldDefinition,
		});

	it("asks for a value and writes it", async () => {
		await setup(item());
		const ids = [
			await create("item", { title: "a" }),
			await create("item", { title: "b" }),
		];
		await open([required()]);
		const current = await plan();
		expect(current).toMatchObject({
			ready: false,
			questions: [
				{
					id: "items.code",
					schema: "item",
					field: "code",
					rows: { count: 2, sampleIds: ids },
					options: [{ answer: "value:<value>" }],
					answer: null,
				},
			],
		});
		const refused = await rpc("migrate.resolve", current.id, {
			"items.code": `value:${"x".repeat(81)}`,
		});
		expect(refused).toMatchObject({
			ok: false,
			error: { message: expect.stringContaining("does not accept") },
		});
		const ready = await resolve(current.id, { "items.code": "value:c: 1" });
		expect(ready).toMatchObject({
			ready: true,
			questions: [{ answer: "value:c: 1" }],
		});
		expect(ready.changes!.map(({ type, text }) => [type, text])).toEqual([
			["addColumn", "Add column code"],
			["fillColumn", 'Set code to "c: 1" where it has no value'],
			["modifyColumn", "Change column code"],
		]);
		expect((await apply(ready.id)).ok).toBe(true);
		expect((await rows("item")).map((row) => row["code"])).toEqual([
			"c: 1",
			"c: 1",
		]);
	});

	it("raises a question about duplicates, which another value settles", async () => {
		const code = { ...text, unique: true } as FieldDefinition;
		await setup(item({ title: text, code }));
		const ids = [
			await create("item", { title: "a", code: "x" }),
			await create("item", { title: "b" }),
		];
		await open([required({ unique: true })]);
		const taken = await resolve((await plan()).id, { "items.code": "value:x" });
		expect(taken).toMatchObject({
			ready: false,
			questions: [
				{ id: "items.code", answer: "value:x" },
				{
					id: "unique:items.code",
					filled: ["code"],
					options: [],
					duplicates: [{ values: ["x"], count: 2, sampleIds: ids }],
				},
			],
		});
		const ready = await resolve(taken.id, { "items.code": "value:y" });
		expect(ready.questions).toHaveLength(1);
		expect((await apply(ready.id)).ok).toBe(true);
	});

	it("keeps a secret value on the server", async () => {
		await setup(item());
		await create("item", { title: "a" });
		await open([
			required({ sensitive: true }),
			{ name: "extra", fields: { title: text } },
		]);
		const first = await resolve((await plan()).id, {
			"items.code": "value:s3cret",
		});
		// The browser sends back all answers it was shown
		const shown = Object.fromEntries(
			first.questions.map(({ id, answer }) => [id, answer!]),
		);
		const ready = await resolve(first.id, shown);
		expect(ready.ready).toBe(true);
		const outcome = await apply(ready.id);
		expect(outcome.ok).toBe(true);
		expect(JSON.stringify([first, ready, outcome])).not.toContain("s3cret");
		expect(await datrix!.count("item", { code: "s3cret" } as never)).toBe(1);
	});
});

describe("failures", () => {
	it("reports what was applied and what was not", async () => {
		await setup(item(), owner);
		await open([
			item({ title: text, note: text }, { indexes: [{ fields: ["title"] }] }),
			{ name: "zebra", fields: { stripes: { type: "number" } } },
		]);
		let current = await plan();
		if (!current.ready) {
			current = await resolve(
				current.id,
				Object.fromEntries(
					current.questions.map(({ id }) => [id, "drop_and_add"]),
				),
			);
		}
		const adapter = datrix!.getAdapter();
		const begin = adapter.beginTransaction.bind(adapter);
		adapter.beginTransaction = async (): Promise<Transaction> => {
			const tx = await begin();
			tx.addIndex = async () => {
				throw new Error("cannot reach postgres://u:hunter22@db/x");
			};
			return tx;
		};
		const outcome = await apply(current.id);
		Reflect.deleteProperty(adapter, "beginTransaction");

		expect(outcome.ok).toBe(false);
		expect(JSON.stringify(outcome)).not.toContain("hunter22");
		const byText = Object.fromEntries(
			outcome.changes.map((change) => [change.text, change]),
		);
		expect(byText["Create table zebras"]!.status).toBe("completed");
		expect(["rolled_back", "uncertain"]).toContain(
			byText["Add column note"]!.status,
		);
		expect(byText["Create index on title"]).toMatchObject({
			status: "failed",
			error: expect.stringContaining("cannot reach"),
		});
		expect(byText["Delete table owners"]!.status).toBe("not_run");
		// What is left can be planned again
		expect((await plan()).pending).toBe(true);
	});
});

describe("id type", () => {
	const conversion: IdConversion = {
		from: "int",
		to: "uuid",
		backupPath: "/tmp/b.zip",
		mappingPath: "/tmp/m.json",
		tables: { items: 1 },
		nulledReferences: 0,
		droppedJunctionRows: 0,
	};

	/** The converter itself is tested with the CLI and core */
	async function switched(options: Parameters<typeof startPanel>[1]) {
		await setup(item());
		const instance = await open([item()], options);
		const begin = instance.beginMigrate.bind(instance);
		instance.beginMigrate = async () => {
			const session = await begin();
			Object.defineProperty(session, "_idTypeChange", {
				value: { from: "int", to: "uuid" },
			});
			return session;
		};
	}

	it("refers to the CLI without a converter", async () => {
		await switched({});
		const current = await plan();
		expect(current).toMatchObject({
			idTypeChange: { from: "int", to: "uuid", convertible: false },
			outdated: ["item"],
			changes: null,
		});
		expect(await errorCode("migrate.apply", current.id)).toBe(
			"PANEL_INVALID_REQUEST",
		);
	});

	it("uses the converter of the CLI", async () => {
		const convertIds = vi.fn().mockResolvedValue(conversion);
		await switched({ convertIds });
		const current = await plan();
		expect(current.idTypeChange?.convertible).toBe(true);
		expect(await apply(current.id)).toMatchObject({ ok: true, conversion });
		expect(convertIds).toHaveBeenCalledOnce();
	});
});

describe("doctor", () => {
	/** An index Datrix has recorded, but the database does not have */
	async function damage(): Promise<Diagnosis> {
		const instance = await setup(item({ title: text, no: { type: "number" } }));
		const adapter = instance.getAdapter();
		await adapter.alterTable("items", [
			{ type: "addMetaIndex", index: { fields: ["no"] } },
		]);
		if (adapter.inspector === undefined) {
			Object.defineProperty(adapter, "inspector", {
				value: { getIndexes: async () => [] },
			});
		}
		return call("doctor.diagnose");
	}
	const issuesOf = (diagnosis: Diagnosis) =>
		diagnosis.checks.flatMap((check) => check.issues);

	it("lists every check and no problems on a healthy database", async () => {
		await setup(item());
		const diagnosis = await call<Diagnosis>("doctor.diagnose");
		expect(diagnosis.checks.length).toBeGreaterThan(3);
		expect(issuesOf(diagnosis)).toEqual([]);
	});

	it("repairs a problem once", async () => {
		const diagnosis = await damage();
		const [issue, ...others] = issuesOf(diagnosis);
		expect(others).toEqual([]);
		expect(issue).toMatchObject({
			table: "items",
			schema: "item",
			needsNullOrphans: false,
			fix: expect.any(String),
		});
		const responses = await Promise.all([
			rpc("doctor.fix", diagnosis.id, [issue!.key], { nullOrphans: false }),
			rpc("doctor.fix", diagnosis.id, [issue!.key], { nullOrphans: false }),
		]);
		expect(responses.filter((response) => response.ok)).toMatchObject([
			{ result: [{ key: issue!.key, status: "fixed", reason: null }] },
		]);
		expect(issuesOf(await call("doctor.diagnose"))).toEqual([]);
	});

	it("refuses outdated and invalid requests", async () => {
		const diagnosis = await damage();
		const [issue] = issuesOf(diagnosis);
		const fix = (id: unknown, keys: unknown) =>
			errorCode("doctor.fix", id, keys, {});
		expect(await fix(undefined, [issue!.key])).toBe("PANEL_OUTDATED");
		expect(await fix("other", [issue!.key])).toBe("PANEL_OUTDATED");
		expect(await fix(diagnosis.id, [])).toBe("PANEL_INVALID_REQUEST");
		expect(await fix(diagnosis.id, "all")).toBe("PANEL_INVALID_REQUEST");

		// Repaired from outside in the meantime
		await datrix!
			.getAdapter()
			.alterTable("items", [
				{ type: "dropMetaIndex", indexName: "idx_items_no" },
			]);
		expect(await fix(diagnosis.id, [issue!.key])).toBe("PANEL_OUTDATED");
	});

	it("names the field of records without a required value", async () => {
		const instance = await setup(item({ owner: belongsTo(true) }), owner);
		const ownerId = await create("owner", { name: "a" });
		const id = await create("item", { owner: ownerId });
		await clearUnchecked(instance.getAdapter(), "items", id, "ownerId");

		const diagnosis = await call<Diagnosis>("doctor.diagnose");
		const found = issuesOf(diagnosis);
		expect(found).toMatchObject([
			{ schema: "item", emptyField: "owner", fix: null },
		]);
		expect(
			await call<FixOutcome[]>("doctor.fix", diagnosis.id, [found[0]!.key], {
				nullOrphans: true,
			}),
		).toMatchObject([{ status: "skipped", reason: "needs manual work" }]);
	});

	it("removes links to missing records only when allowed", async () => {
		const link: FieldDefinition = {
			type: "relation",
			kind: "belongsTo",
			model: "owner",
			onDelete: "setNull",
		};
		const instance = await setup(item({ owner: link }), owner);
		await setUnchecked(
			instance.getAdapter(),
			"items",
			await create("item", {}),
			"ownerId",
			getMissingId(),
		);

		let diagnosis = await call<Diagnosis>("doctor.diagnose");
		const [issue] = issuesOf(diagnosis);
		expect(issue).toMatchObject({ needsNullOrphans: true });
		expect(
			await call<FixOutcome[]>("doctor.fix", diagnosis.id, [issue!.key], {
				nullOrphans: false,
			}),
		).toMatchObject([{ status: "skipped" }]);

		diagnosis = await call("doctor.diagnose");
		expect(
			await call<FixOutcome[]>("doctor.fix", diagnosis.id, [issue!.key], {
				nullOrphans: true,
			}),
		).toMatchObject([{ status: "fixed" }]);
		expect(
			await datrix!.count("item", { ownerId: { $null: true } } as never),
		).toBe(1);
		expect(issuesOf(await call("doctor.diagnose"))).toEqual([]);
	});
});
