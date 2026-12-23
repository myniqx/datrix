/** Record form: drafts, the data they make, hints and errors by field */

import type { Datrix } from "@datrix/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeError } from "../src/errors";
import { MediaFiles } from "../src/media";
import { Jobs } from "../src/jobs";
import { createRpcHandler } from "../src/rpc";
import {
	type PanelField,
	type PanelRelation,
	type PanelSchema,
	type RpcError,
	SENSITIVE_MASK,
} from "../src/shared/protocol";
import { ConnectionError, DatrixRpcError } from "../web/src/lib/client";
import { deleteEffects, describeEffect } from "../web/src/lib/delete";
import {
	changedFields,
	describeRules,
	type Draft,
	type Drafts,
	findProblem,
	formData,
	formFields,
	initialDraft,
	initialDrafts,
	NULL,
	parseDraft,
	sameDraft,
	textDraft,
	typedDraft,
} from "../web/src/lib/form";
import { constraintColumns, toFormErrors } from "../web/src/lib/form-errors";
import { pickerWhere, searchFields } from "../web/src/lib/picker";
import type { Row } from "../web/src/lib/schema";
import { createProject, type TestProject } from "./project";

function field(
	name: string,
	type: PanelField["type"],
	rest: Partial<PanelField> = {},
): PanelField {
	return {
		name,
		type,
		required: false,
		unique: false,
		generated: false,
		hidden: false,
		sensitive: false,
		hasDefault: false,
		...rest,
	};
}

const relation = (
	name: string,
	kind: PanelRelation["kind"],
	rest: Partial<PanelRelation> = {},
) =>
	field(name, "relation", {
		relation: {
			kind,
			model: "person",
			writable: true,
			unlinkable: true,
			...rest,
		},
	});

const schema: PanelSchema = {
	name: "item",
	tableName: "items",
	source: "user",
	readOnly: false,
	media: false,
	label: [{ field: "title" }],
	image: null,
	referencedBy: [],
	fields: [
		field("id", "number", { generated: true }),
		field("title", "string", { required: true }),
		field("note", "string"),
		field("count", "number"),
		field("active", "boolean"),
		field("day", "date"),
		field("state", "enum", { values: ["draft", "done"] }),
		field("data", "json"),
		field("list", "array", { items: { type: "string" } }),
		field("days", "array", { items: { type: "date" } }),
		field("ref", "uuid"),
		field("secret", "string", { sensitive: true }),
		field("ownerId", "number"),
		relation("owner", "belongsTo", { foreignKey: "ownerId" }),
		relation("detail", "hasOne"),
		relation("people", "manyToMany"),
		relation("login", "hasOne", { writable: false }),
		field("hiddenId", "number", { hidden: true }),
		field("updatedAt", "date", { generated: true }),
	],
};
const fields = formFields(schema);
const get = (name: string) => fields.find((item) => item.name === name)!;

const row: Row = {
	id: 1,
	title: "One",
	note: null,
	count: 5,
	active: false,
	day: new Date("2026-01-02T03:04:05.678Z"),
	state: "draft",
	data: { b: 1, a: [null] },
	list: ["x", ""],
	days: ["2026-01-02T03:04:05.000Z"],
	ref: null,
	secret: SENSITIVE_MASK,
	ownerId: 3,
	owner: { id: 3, name: "Ann" },
	detail: null,
};

/** Data for a changed form */
function dataOf(changes: Drafts, stored?: Row) {
	const initial = initialDrafts(fields, stored);
	return formData(fields, initial, { ...initial, ...changes });
}
const list = (...items: string[]): Draft => ({
	kind: "list",
	items: items.map(textDraft),
});

describe("fields of the form", () => {
	it("leaves out what cannot be written, and the columns of relations", () => {
		const names = fields.map((item) => item.name);
		for (const name of ["id", "updatedAt", "hiddenId", "login", "ownerId"]) {
			expect(names).not.toContain(name);
		}
		expect(names).toContain("owner");
	});
});

describe("data of the form", () => {
	it("sends nothing for an untouched form", () => {
		expect(dataOf({})).toEqual({ ok: true, data: {} });
		expect(dataOf({}, row)).toEqual({ ok: true, data: {} });
	});

	it.each<[string, Draft, unknown]>([
		["title", textDraft(" a "), " a "],
		["title", textDraft(""), ""],
		["note", NULL, null],
		["count", textDraft("-1.50"), -1.5],
		["count", textDraft("0"), 0],
		["active", { kind: "boolean", value: false }, false],
		["day", textDraft("2026-01-31T14:05"), new Date(2026, 0, 31, 14, 5)],
		["state", textDraft("done"), "done"],
		["data", textDraft('{"a":[1,null]}'), { a: [1, null] }],
		["data", textDraft('""'), ""],
		["list", list("a", ""), ["a", ""]],
		["list", list(), []],
		["days", list("2026-01-31T14:05"), [new Date(2026, 0, 31, 14, 5)]],
		[
			"ref",
			textDraft(" 0190a3f2-0000-7000-8000-000000000000 "),
			"0190a3f2-0000-7000-8000-000000000000",
		],
		["secret", textDraft("new"), "new"],
		["owner", { kind: "record", row: { id: 7, name: "Bo" } }, 7],
		["owner", NULL, null],
		["detail", { kind: "record", row: { id: "uuid" } }, "uuid"],
		[
			"people",
			{ kind: "links", connect: [{ id: 1 }, { id: 2 }], disconnect: [] },
			{ connect: [1, 2] },
		],
	])("new record: %s %j", (name, draft, expected) => {
		expect(dataOf({ [name]: draft })).toEqual({
			ok: true,
			data: { [name]: expected },
		});
	});

	it("sends only changed fields", () => {
		expect(
			dataOf({ title: textDraft("Two"), count: textDraft("5") }, row),
		).toEqual({ ok: true, data: { title: "Two" } });
	});

	it("tells unset, null and empty apart", () => {
		expect(dataOf({ note: { kind: "unset" } })).toEqual({ ok: true, data: {} });
		expect(dataOf({ note: NULL })).toEqual({ ok: true, data: { note: null } });
		expect(dataOf({ note: textDraft("") })).toEqual({
			ok: true,
			data: { note: "" },
		});
		expect(dataOf({ note: textDraft("") }, row)).toEqual({
			ok: true,
			data: { note: "" },
		});
		expect(dataOf({ title: NULL }, row)).toEqual({
			ok: true,
			data: { title: null },
		});
	});

	it("sends only the changes of links", () => {
		expect(
			dataOf(
				{
					people: {
						kind: "links",
						connect: [{ id: 9 }],
						disconnect: [{ id: 2 }],
					},
				},
				row,
			),
		).toEqual({
			ok: true,
			data: { people: { connect: [9], disconnect: [2] } },
		});
	});

	it("reports text that is no value", () => {
		const result = dataOf({
			count: textDraft("1e"),
			data: textDraft("{"),
			day: textDraft("soon"),
			days: list("2026-01-31T14:05", ""),
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && Object.keys(result.errors)).toEqual([
			"count",
			"day",
			"data",
			"days[1]",
		]);
	});

	it("refuses numbers that would lose digits", () => {
		expect(parseDraft(get("count"), textDraft("9007199254740993")).ok).toBe(
			false,
		);
		expect(parseDraft(get("count"), textDraft("9007199254740992"))).toEqual({
			ok: true,
			value: 9007199254740992,
		});
	});
});

describe("changes", () => {
	it("compares values, not their text", () => {
		const same = (name: string, a: Draft, b: Draft) =>
			sameDraft(get(name), a, b);
		expect(same("count", textDraft("5"), textDraft("5.0"))).toBe(true);
		expect(same("data", textDraft('{"a": 1}'), textDraft('{"a":1}'))).toBe(
			true,
		);
		expect(same("data", textDraft("null"), NULL)).toBe(true);
		expect(same("title", textDraft("null"), NULL)).toBe(false);
		expect(same("title", textDraft(""), NULL)).toBe(false);
		expect(same("list", list("a"), list("a"))).toBe(true);
		expect(same("list", list("a", "b"), list("b", "a"))).toBe(false);
		expect(same("list", list(), NULL)).toBe(false);
		expect(same("note", { kind: "unset" }, NULL)).toBe(false);
	});

	it("does not count unfinished text as unchanged", () => {
		const initial = initialDrafts(fields, row);
		const names = changedFields(fields, initial, {
			...initial,
			data: textDraft("{"),
		}).map((item) => item.name);
		expect(names).toEqual(["data"]);
	});

	it("keeps the milliseconds of a date", () => {
		const draft = initialDraft(get("day"), row);
		expect(parseDraft(get("day"), draft)).toEqual({
			ok: true,
			value: row["day"],
		});
	});

	it("goes back to no value when a typed text is removed", () => {
		expect(typedDraft(get("note"), NULL, "")).toBe(NULL);
		expect(typedDraft(get("note"), textDraft("a"), "")).toEqual(textDraft(""));
		expect(typedDraft(get("count"), textDraft("5"), "")).toEqual(NULL);
		const unset: Draft = { kind: "unset" };
		expect(typedDraft(get("count"), unset, "")).toBe(unset);
	});
});

describe("sensitive fields", () => {
	it("never start with the mask and are not sent unchanged", () => {
		const draft = initialDraft(get("secret"), row);
		expect(draft).toEqual({ kind: "masked" });
		expect(dataOf({ secret: draft }, row)).toEqual({ ok: true, data: {} });
		expect(typedDraft(get("secret"), draft, "")).toBe(draft);
	});

	it("can be replaced and cleared", () => {
		expect(dataOf({ secret: textDraft("new") }, row)).toEqual({
			ok: true,
			data: { secret: "new" },
		});
		expect(dataOf({ secret: NULL }, row)).toEqual({
			ok: true,
			data: { secret: null },
		});
	});

	it("are masked as a whole when they are lists or relations", () => {
		const keys = field("keys", "array", {
			sensitive: true,
			items: { type: "string" },
		});
		const boss = { ...relation("boss", "belongsTo"), sensitive: true };
		const stored = { keys: SENSITIVE_MASK, boss: SENSITIVE_MASK };
		expect(initialDraft(keys, stored)).toEqual({ kind: "masked" });
		expect(initialDraft(boss, stored)).toEqual({ kind: "masked" });
	});
});

describe("hints", () => {
	it.each<[Partial<PanelField> & { type: PanelField["type"] }, Draft, RegExp]>([
		[{ type: "string", minLength: 3 }, textDraft("ab"), /at least 3.*now 2/],
		[
			{ type: "string", minLength: 1, maxLength: 2 },
			textDraft("abc"),
			/1 to 2 characters/,
		],
		[{ type: "string", pattern: /^a/ }, textDraft("b"), /match/],
		[
			{ type: "string", pattern: /^a/, errorMessage: "Starts with a" },
			textDraft("b"),
			/^Starts with a$/,
		],
		[{ type: "number", integer: true }, textDraft("1.5"), /whole/],
		[{ type: "number", min: 0, max: 9 }, textDraft("10"), /0 to 9/],
		[
			{ type: "date", min: new Date(2026, 0, 1) },
			textDraft("2025-01-01T00:00"),
			/2026-01-01/,
		],
		[{ type: "enum", values: ["a"] }, textDraft("b"), /Not one of/],
		[
			{ type: "array", items: { type: "string" }, minItems: 2 },
			list("a"),
			/at least 2 items, now 1/,
		],
		[{ type: "json" }, textDraft("{"), /JSON/],
		[{ type: "string", required: true }, NULL, /required/],
		[{ type: "string", required: true }, { kind: "unset" }, /required/],
	])("%j %j", ({ type, ...rest }, draft, expected) => {
		expect(findProblem(field("x", type, rest), draft)).toMatch(expected);
	});

	it("accepts what a default will fill in", () => {
		expect(
			findProblem(field("x", "string", { required: true, hasDefault: true }), {
				kind: "unset",
			}),
		).toBeUndefined();
	});

	it("gives the same answer twice for a global pattern", () => {
		const global = field("x", "string", { pattern: /a/g });
		expect(findProblem(global, textDraft("a"))).toBeUndefined();
		expect(findProblem(global, textDraft("a"))).toBeUndefined();
	});

	it("puts rules into words", () => {
		expect(
			describeRules(
				field("x", "array", {
					unique: true,
					maxItems: 3,
					items: { type: "number", integer: true, min: 0 },
				}),
			),
		).toBe(
			"at most 3 items · each item whole number · at least 0 · no item twice",
		);
		expect(describeRules(field("x", "string"))).toBe("");
	});
});

describe("search for a relation", () => {
	const person: PanelSchema = {
		...schema,
		name: "person",
		label: [{ field: "name" }],
		fields: [
			field("id", "number", { generated: true }),
			field("email", "string"),
			field("name", "string"),
			field("password", "string", { sensitive: true }),
			field("mimeType", "string"),
			field("size", "number"),
		],
	};
	const link = relation("owner", "belongsTo").relation!;

	it("looks in the label first and never in secrets", () => {
		expect(searchFields(person).map((item) => item.name)).toEqual([
			"name",
			"email",
			"mimeType",
		]);
	});

	it("finds text and ids", () => {
		expect(pickerWhere(link, person, " ")).toBeUndefined();
		expect(pickerWhere(link, person, "#12")).toEqual({
			$or: [
				{ id: { $eq: 12 } },
				{ name: { $icontains: "#12" } },
				{ email: { $icontains: "#12" } },
				{ mimeType: { $icontains: "#12" } },
			],
		});
	});

	it("offers only files the field accepts", () => {
		const files = (allowedTypes: string[], maxSize?: number) =>
			pickerWhere(
				{
					...link,
					file: { allowedTypes, ...(maxSize !== undefined && { maxSize }) },
				},
				person,
				"",
			);
		expect(files(["image/*", "application/pdf"], 10)).toEqual({
			$and: [
				{
					$or: [
						{ mimeType: { $startsWith: "image/" } },
						{ mimeType: { $eq: "application/pdf" } },
					],
				},
				{ size: { $lte: 10 } },
			],
		});
		expect(files(["*/*"])).toBeUndefined();
	});
});

describe("effects of deleting", () => {
	const source = (name: string, kind: PanelSchema["source"]) => ({
		...schema,
		name,
		source: kind,
		fields: [field("itemId", "number", { hidden: true })],
	});
	const target: PanelSchema = {
		...schema,
		referencedBy: [
			{ schema: "item_tag", column: "itemId", onDelete: "cascade" },
			{ schema: "note", column: "itemId", onDelete: "setNull" },
			{ schema: "part", column: "itemId", onDelete: "cascade" },
			{ schema: "bill", column: "itemId", onDelete: "restrict" },
		],
	};
	const effects = deleteEffects(target, [
		source("item_tag", "junction"),
		source("note", "user"),
		source("part", "user"),
		source("bill", "user"),
	]);

	it("lists the worst first", () => {
		expect(effects.map((effect) => effect.schema)).toEqual([
			"bill",
			"part",
			"note",
			"item_tag",
		]);
		expect(effects.every((effect) => effect.countable)).toBe(true);
	});

	it("says what happens", () => {
		expect(effects.map((effect) => describeEffect(effect, 2))).toEqual([
			"2 bill records that refer to this through itemId prevent the deletion",
			"2 part records that refer to this through itemId are deleted too, with everything that depends on them",
			"2 note records that refer to this through itemId stay and lose their link",
			"2 links in item_tag are removed",
		]);
		expect(describeEffect(effects[1]!, undefined)).toBe(
			"Every part record that refers to this through itemId is deleted too, with everything that depends on it",
		);
	});
});

describe("errors by field", () => {
	const map = (details: Partial<RpcError>) =>
		toFormErrors(
			new DatrixRpcError(
				{ type: "Error", message: "Failed", code: "X", ...details },
				400,
			),
			schema,
			fields,
		);

	it("sorts validation errors", () => {
		expect(
			map({
				code: "VALIDATION_FAILED",
				model: "item",
				errors: [
					{ field: "title", message: "too short", code: "MIN_LENGTH" },
					{ field: "list[2]", message: "no text", code: "TYPE_MISMATCH" },
					{ field: "ownerId", message: "required", code: "REQUIRED" },
					{ field: "hiddenId", message: "not here", code: "REQUIRED" },
				],
			}),
		).toEqual({
			fields: {
				title: ["too short"],
				"list[2]": ["no text"],
				owner: ["required"],
			},
			form: ["not here"],
		});
	});

	it("shows errors of another schema at the top", () => {
		expect(
			map({
				message: "Validation failed for log",
				model: "log",
				errors: [{ field: "title", message: "too short" }],
			}),
		).toEqual({ fields: {}, form: ["Validation failed for log"] });
	});

	it("shows hook errors as they are", () => {
		expect(map({ message: "Not on Sundays" }).form).toEqual(["Not on Sundays"]);
		expect(
			map({
				message: "Plugin 'x' threw an error in onBeforeQuery hook.",
				cause: { name: "Error", message: "No user" },
			}).form,
		).toEqual(["Plugin 'x' threw an error in onBeforeQuery hook. No user"]);
		expect(
			toFormErrors(new ConnectionError("Gone"), schema, fields).form[0],
		).toMatch(/^Gone/);
	});

	const unique = (message: string, context: Record<string, unknown>) =>
		constraintColumns(
			{ type: "E", code: "ADAPTER_UNIQUE_CONSTRAINT", message, context },
			schema,
		);

	it("finds the column of a unique violation on every database", () => {
		expect(unique("", { field: "title", table: "items" })).toEqual(["title"]);
		expect(unique("", { fields: "title, note", table: "items" })).toEqual([
			"title",
			"note",
		]);
		expect(
			unique("", {
				sql: 'INSERT INTO "items" ("title") VALUES ($1)',
				pgDetail: "Key (title)=(a) already exists.",
			}),
		).toEqual(["title"]);
		expect(
			unique("", {
				sql: 'UPDATE "items" SET "a" = $1',
				pgDetail: 'Key ("ownerId", title)=(1, a) already exists.',
			}),
		).toEqual(["ownerId", "title"]);
		expect(
			unique("Query failed: Duplicate entry 'a' for key 'items.title'", {
				sql: "INSERT INTO `items` (`title`) VALUES (?)",
			}),
		).toEqual(["title"]);
		expect(
			unique(
				'Query failed: E11000 duplicate key error collection: db.items index: title_1 dup key: { title: "a" }',
				{},
			),
		).toEqual(["title"]);
	});

	it("does not blame a field for a violation in another table", () => {
		expect(unique("", { field: "title", table: "logs" })).toBeUndefined();
		expect(
			unique("", {
				sql: 'INSERT INTO "logs" ("title") VALUES ($1)',
				pgDetail: "Key (title)=(a) already exists.",
			}),
		).toBeUndefined();
		expect(
			unique(
				'E11000 duplicate key error collection: db.logs index: title_1 dup key: { title: "a" }',
				{},
			),
		).toBeUndefined();
	});
});

describe("against datrix", () => {
	let project: TestProject;
	let datrix: Datrix;
	let rpc: ReturnType<typeof createRpcHandler>;
	let post: PanelSchema;

	beforeAll(async () => {
		project = await createProject();
		datrix = project.datrix;
		rpc = createRpcHandler(datrix, new MediaFiles(datrix), new Jobs(), {
			secrets: [],
		});
		const all = (await call("meta.schemas")) as PanelSchema[];
		post = all.find((item) => item.name === "post")!;
	});
	afterAll(() => project.cleanup());

	const call = (method: string, ...args: unknown[]) => rpc({ method, args });
	const errorsOf = async (schemaName: PanelSchema, run: Promise<unknown>) => {
		const error = await run.then(
			() => undefined,
			(reason: unknown) => reason,
		);
		return toFormErrors(
			new DatrixRpcError(serializeError(error, []), 400),
			schemaName,
			formFields(schemaName),
		);
	};

	it("keeps the links that were not touched", async () => {
		const tags = await datrix.raw.createMany(
			"tag",
			Array.from({ length: 30 }, (_, index) => ({ label: `t${index}` })),
		);
		const created = (await call("create", "post", {
			title: "Links",
			tags: tags.slice(0, 29).map((tag) => tag.id),
		})) as { id: number };

		const inputs = formFields(post);
		const stored = (await call("findById", "post", created.id)) as Row;
		const initial = initialDrafts(inputs, stored);
		const result = formData(inputs, initial, {
			...initial,
			tags: { kind: "links", connect: [tags[29]!], disconnect: [tags[0]!] },
		});
		if (!result.ok) throw new Error("no data");
		await call("update", "post", created.id, result.data);

		const after = (await datrix.findById("post", created.id, {
			populate: { tags: { select: ["id"], limit: 100 } },
		})) as unknown as { title: string; tags: { id: number }[] };
		expect(after.title).toBe("Links");
		expect(after.tags.map((tag) => tag.id).sort((a, b) => a - b)).toEqual(
			tags.slice(1).map((tag) => tag.id),
		);
	});

	it("maps the errors of a real server", async () => {
		const all = (await call("meta.schemas")) as PanelSchema[];
		const user = all.find((item) => item.name === "user")!;
		expect(
			await errorsOf(post, call("create", "post", { title: "a" })),
		).toEqual({ fields: { title: [expect.any(String)] }, form: [] });

		await call("create", "user", { email: "twice@x.org" });
		expect(
			await errorsOf(user, call("create", "user", { email: "twice@x.org" })),
		).toEqual({
			fields: { email: ["Another record already has this value"] },
			form: [],
		});
		expect(
			await errorsOf(
				user,
				call("create", "user", { email: "a@x.org", password: SENSITIVE_MASK }),
			),
		).toEqual({ fields: { password: [expect.any(String)] }, form: [] });

		const comment = all.find((item) => item.name === "comment")!;
		expect(
			await errorsOf(comment, call("create", "comment", { text: "a" })),
		).toEqual({ fields: { writer: [expect.any(String)] }, form: [] });
	});
});
