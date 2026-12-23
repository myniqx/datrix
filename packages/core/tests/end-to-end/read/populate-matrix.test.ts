/**
 * Populate on every kind of relation: the same complete result on every
 * database.
 *
 * A case has the exact result for all three items, so a missing or additional
 * record, field or relation fails as well. No related record is `null` for
 * belongsTo / hasOne and `[]` for hasMany / manyToMany; a relation that was
 * not asked for has no key. The expected values follow from the docs
 * (core/query), not from the output of a database.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const name = { type: "string", required: true } as const;
const rank = { type: "number" } as const;
const belongsTo = <T extends string>(model: T) =>
	({ type: "relation", kind: "belongsTo", model }) as const;

const schemas = [
	defineSchema({
		name: "item",
		fields: {
			name,
			team: belongsTo("team"),
			badge: {
				type: "relation",
				kind: "hasOne",
				model: "badge",
				foreignKey: "itemId",
			},
			notes: {
				type: "relation",
				kind: "hasMany",
				model: "note",
				foreignKey: "itemId",
			},
			tags: { type: "relation", kind: "manyToMany", model: "tag" },
			parent: {
				type: "relation",
				kind: "belongsTo",
				model: "item",
				foreignKey: "parentId",
			},
			children: {
				type: "relation",
				kind: "hasMany",
				model: "item",
				foreignKey: "parentId",
			},
			friends: { type: "relation", kind: "manyToMany", model: "item" },
		},
	}),
	/** Every type of field, to compare the values of related records */
	defineSchema({
		name: "team",
		fields: {
			name,
			rank,
			since: { type: "date" },
			open: { type: "boolean" },
			level: { type: "enum", values: ["low", "high"] },
			info: { type: "json" },
			list: { type: "array", items: { type: "string" } },
			lead: belongsTo("person"),
		},
	}),
	defineSchema({
		name: "person",
		fields: {
			name,
			city: belongsTo("city"),
			notes: {
				type: "relation",
				kind: "hasMany",
				model: "note",
				foreignKey: "personId",
			},
		},
	}),
	defineSchema({ name: "city", fields: { name } }),
	defineSchema({
		name: "badge",
		fields: { name, item: belongsTo("item"), maker: belongsTo("person") },
	}),
	defineSchema({
		name: "note",
		fields: {
			name,
			rank,
			item: belongsTo("item"),
			person: belongsTo("person"),
		},
	}),
	defineSchema({
		name: "tag",
		fields: {
			name,
			rank,
			since: { type: "date" },
			items: { type: "relation", kind: "manyToMany", model: "item" },
			people: { type: "relation", kind: "manyToMany", model: "person" },
		},
	}),
];

type Row = Record<string, unknown>;
/** Results for the items none, one and many */
type Expected = readonly [none: Row, one: Row, many: Row];
type Case = readonly [title: string, populate: unknown, expected: Expected];

const D1 = "2024-01-01T10:00:00.000Z";
const RED = {
	name: "red",
	rank: 1.5,
	since: new Date(D1),
	open: false,
	level: "high",
	info: { a: [1, null, "x"], b: { c: false } },
	list: ["x", "y"],
};
/** No value in any field */
const BLUE = {
	name: "blue",
	rank: null,
	since: null,
	open: null,
	level: null,
	info: null,
	list: null,
};
const X = { name: "x", rank: 2, since: new Date(D1) };
const Y = { name: "y", rank: 1, since: null };
const Z = { name: "z", rank: 3, since: null };
const N1 = { name: "n1", rank: 1 };
const N2 = { name: "n2", rank: 3 };
const N3 = { name: "n3", rank: 2 };
const N4 = { name: "n4", rank: null };
const N5 = { name: "n5", rank: 1 };
const ANN = { name: "ann" };
const BOB = { name: "bob" };
const ROME = { name: "rome" };
const [NONE, ONE, MANY] = ["none", "one", "many"].map((name) => ({ name })) as [
	Row,
	Row,
	Row,
];

/** The items with these values for one relation */
const each = (field: string, none: unknown, one: unknown, many: unknown) =>
	[
		{ ...NONE, [field]: none },
		{ ...ONE, [field]: one },
		{ ...MANY, [field]: many },
	] as const;

const ALL_RELATIONS: Expected = [
	{
		...NONE,
		team: null,
		badge: null,
		notes: [],
		tags: [],
		parent: null,
		children: [],
		friends: [],
	},
	{
		...ONE,
		team: RED,
		badge: { name: "b1" },
		notes: [N1],
		tags: [X],
		parent: null,
		children: [MANY],
		friends: [MANY],
	},
	{
		...MANY,
		team: BLUE,
		badge: { name: "b2" },
		notes: [N2, N3, N4, N5],
		tags: [X, Y, Z],
		parent: ONE,
		children: [],
		friends: [MANY, ONE],
	},
];

const asc = [
	{ field: "rank", direction: "asc", nulls: "last" },
	{ field: "name", direction: "asc" },
];

const CASES: readonly Case[] = [
	["nothing", undefined, [NONE, ONE, MANY]],
	["false", { team: false, tags: true }, each("tags", [], [X], [X, Y, Z])],
	["true", true, ALL_RELATIONS],
	["*", "*", ALL_RELATIONS],

	// One level
	...["belongsTo", "hasOne", "hasMany", "manyToMany"].flatMap((kind) => {
		const [field, ...values] = {
			belongsTo: ["team", null, RED, BLUE],
			hasOne: ["badge", null, { name: "b1" }, { name: "b2" }],
			hasMany: ["notes", [], [N1], [N2, N3, N4, N5]],
			manyToMany: ["tags", [], [X], [X, Y, Z]],
		}[kind] as [string, unknown, unknown, unknown];
		const result = each(field, ...values);
		return [
			[`${kind}, true`, { [field]: true }, result],
			[`${kind}, "*"`, { [field]: "*" }, result],
			[`${kind}, {}`, { [field]: {} }, result],
			[`${kind}, list`, [field], result],
			[`${kind}, select "*"`, { [field]: { select: "*" } }, result],
		] as const;
	}),
	[
		"list of several",
		["team", "tags"],
		[
			{ ...NONE, team: null, tags: [] },
			{ ...ONE, team: RED, tags: [X] },
			{ ...MANY, team: BLUE, tags: [X, Y, Z] },
		],
	],

	// Relations of the model to itself
	["self belongsTo", ["parent"], each("parent", null, null, ONE)],
	["self hasMany", ["children"], each("children", [], [MANY], [])],
	["self manyToMany", ["friends"], each("friends", [], [MANY], [MANY, ONE])],
	[
		"self, three levels",
		["parent.children.friends"],
		each("parent", null, null, {
			...ONE,
			children: [{ ...MANY, friends: [MANY, ONE] }],
		}),
	],
	[
		"self manyToMany twice",
		["friends.friends"],
		each(
			"friends",
			[],
			[{ ...MANY, friends: [MANY, ONE] }],
			[
				{ ...MANY, friends: [MANY, ONE] },
				{ ...ONE, friends: [MANY] },
			],
		),
	],

	// Two and three levels
	[
		"belongsTo > belongsTo",
		["team.lead"],
		each("team", null, { ...RED, lead: ANN }, { ...BLUE, lead: null }),
	],
	[
		"belongsTo > belongsTo > belongsTo",
		["team.lead.city"],
		each(
			"team",
			null,
			{ ...RED, lead: { ...ANN, city: ROME } },
			{ ...BLUE, lead: null },
		),
	],
	[
		"belongsTo > belongsTo > hasMany",
		{ team: { populate: { lead: { populate: { notes: true } } } } },
		each(
			"team",
			null,
			{ ...RED, lead: { ...ANN, notes: [N1, N4, N5] } },
			{ ...BLUE, lead: null },
		),
	],
	[
		"hasOne > belongsTo",
		["badge.maker"],
		each(
			"badge",
			null,
			{ name: "b1", maker: BOB },
			{ name: "b2", maker: null },
		),
	],
	[
		"hasOne > belongsTo > belongsTo",
		["badge.maker.city"],
		each(
			"badge",
			null,
			{ name: "b1", maker: { ...BOB, city: null } },
			{ name: "b2", maker: null },
		),
	],
	[
		"hasMany > belongsTo > belongsTo",
		["notes.person.city"],
		each(
			"notes",
			[],
			[{ ...N1, person: { ...ANN, city: ROME } }],
			[
				{ ...N2, person: { ...BOB, city: null } },
				{ ...N3, person: null },
				{ ...N4, person: { ...ANN, city: ROME } },
				{ ...N5, person: { ...ANN, city: ROME } },
			],
		),
	],
	[
		"hasMany > belongsTo > hasMany",
		["notes.person.notes"],
		each(
			"notes",
			[],
			[{ ...N1, person: { ...ANN, notes: [N1, N4, N5] } }],
			[
				{ ...N2, person: { ...BOB, notes: [N2] } },
				{ ...N3, person: null },
				{ ...N4, person: { ...ANN, notes: [N1, N4, N5] } },
				{ ...N5, person: { ...ANN, notes: [N1, N4, N5] } },
			],
		),
	],
	[
		"manyToMany > manyToMany",
		["tags.people"],
		each(
			"tags",
			[],
			[{ ...X, people: [ANN, BOB] }],
			[
				{ ...X, people: [ANN, BOB] },
				{ ...Y, people: [ANN] },
				{ ...Z, people: [] },
			],
		),
	],
	[
		"manyToMany > manyToMany and back",
		["tags.items"],
		each(
			"tags",
			[],
			[{ ...X, items: [MANY, ONE] }],
			[
				{ ...X, items: [MANY, ONE] },
				{ ...Y, items: [MANY] },
				{ ...Z, items: [MANY] },
			],
		),
	],
	[
		"manyToMany > manyToMany > belongsTo",
		["tags.people.city"],
		each(
			"tags",
			[],
			[
				{
					...X,
					people: [
						{ ...ANN, city: ROME },
						{ ...BOB, city: null },
					],
				},
			],
			[
				{
					...X,
					people: [
						{ ...ANN, city: ROME },
						{ ...BOB, city: null },
					],
				},
				{ ...Y, people: [{ ...ANN, city: ROME }] },
				{ ...Z, people: [] },
			],
		),
	],
	[
		"dot forms of the same relation",
		["notes.person", "notes.item", "notes"],
		each(
			"notes",
			[],
			[{ ...N1, person: ANN, item: ONE }],
			[
				{ ...N2, person: BOB, item: MANY },
				{ ...N3, person: null, item: MANY },
				{ ...N4, person: ANN, item: MANY },
				{ ...N5, person: ANN, item: MANY },
			],
		),
	],
	[
		"dot forms with a common start",
		["notes.person.city", "notes.person.notes"],
		each(
			"notes",
			[],
			[{ ...N1, person: { ...ANN, city: ROME, notes: [N1, N4, N5] } }],
			[
				{ ...N2, person: { ...BOB, city: null, notes: [N2] } },
				{ ...N3, person: null },
				{ ...N4, person: { ...ANN, city: ROME, notes: [N1, N4, N5] } },
				{ ...N5, person: { ...ANN, city: ROME, notes: [N1, N4, N5] } },
			],
		),
	],
	[
		"true below a relation",
		{ badge: { populate: true } },
		each(
			"badge",
			null,
			{ name: "b1", item: ONE, maker: BOB },
			{ name: "b2", item: MANY, maker: null },
		),
	],
	[
		'"*" below a relation',
		{ badge: { populate: "*" } },
		each(
			"badge",
			null,
			{ name: "b1", item: ONE, maker: BOB },
			{ name: "b2", item: MANY, maker: null },
		),
	],

	// select
	[
		"belongsTo, select",
		{ team: { select: ["name", "since"] } },
		each(
			"team",
			null,
			{ name: "red", since: RED.since },
			{ name: "blue", since: null },
		),
	],
	[
		"belongsTo, select of one field",
		{ team: { select: "name" } },
		each("team", null, { name: "red" }, { name: "blue" }),
	],
	[
		"hasOne, select without a field of its own",
		{ badge: { select: ["id"] } },
		each("badge", null, {}, {}),
	],
	[
		"hasMany, select",
		{ notes: { select: ["rank"], orderBy: asc } },
		each(
			"notes",
			[],
			[{ rank: 1 }],
			[{ rank: 1 }, { rank: 2 }, { rank: 3 }, { rank: null }],
		),
	],
	[
		"manyToMany, select",
		{ tags: { select: ["since"], orderBy: asc } },
		each(
			"tags",
			[],
			[{ since: X.since }],
			[{ since: null }, { since: X.since }, { since: null }],
		),
	],
	[
		"select on two levels",
		{
			team: {
				select: ["name"],
				populate: { lead: { select: ["name"], populate: ["city"] } },
			},
		},
		each(
			"team",
			null,
			{ name: "red", lead: { ...ANN, city: ROME } },
			{ name: "blue", lead: null },
		),
	],
	[
		"hasMany > belongsTo, select without the foreign key",
		{ notes: { select: ["name"], populate: { person: { select: ["name"] } } } },
		each(
			"notes",
			[],
			[{ name: "n1", person: ANN }],
			[
				{ name: "n2", person: BOB },
				{ name: "n3", person: null },
				{ name: "n4", person: ANN },
				{ name: "n5", person: ANN },
			],
		),
	],

	// where
	[
		"belongsTo, where",
		{ team: { where: { rank: { $gt: 1 } } } },
		each("team", null, RED, null),
	],
	[
		"hasOne, where",
		{ badge: { where: { name: "b2" } } },
		each("badge", null, null, { name: "b2" }),
	],
	[
		"hasMany, where",
		{ notes: { where: { rank: 1 } } },
		each("notes", [], [N1], [N5]),
	],
	[
		"hasMany, where on null",
		{ notes: { where: { rank: { $ne: 1 } } } },
		each("notes", [], [], [N2, N3, N4]),
	],
	[
		"hasMany, where with $or",
		{ notes: { where: { $or: [{ rank: 2 }, { name: "n1" }] } } },
		each("notes", [], [N1], [N3]),
	],
	[
		"hasMany, where on a relation",
		{ notes: { where: { person: { name: "ann" } } } },
		each("notes", [], [N1], [N4, N5]),
	],
	[
		"hasMany, where without a relation",
		{ notes: { where: { person: null } } },
		each("notes", [], [], [N3]),
	],
	[
		"manyToMany, where",
		{ tags: { where: { rank: { $lte: 2 } } } },
		each("tags", [], [X], [X, Y]),
	],
	[
		"manyToMany, where on a date",
		{ tags: { where: { since: new Date(D1) } } },
		each("tags", [], [X], [X]),
	],
	[
		"manyToMany, where on a relation",
		{ tags: { where: { people: { name: "bob" } } } },
		each("tags", [], [X], [X]),
	],
	[
		"where on the second level",
		{ tags: { populate: { people: { where: { name: "bob" } } } } },
		each(
			"tags",
			[],
			[{ ...X, people: [BOB] }],
			[
				{ ...X, people: [BOB] },
				{ ...Y, people: [] },
				{ ...Z, people: [] },
			],
		),
	],
	[
		"belongsTo > belongsTo, where on the second level",
		{ team: { populate: { lead: { where: { name: "bob" } } } } },
		each("team", null, { ...RED, lead: null }, { ...BLUE, lead: null }),
	],

	// orderBy, limit and offset
	[
		"hasMany, orderBy",
		{ notes: { orderBy: asc } },
		each("notes", [], [N1], [N5, N3, N2, N4]),
	],
	[
		"hasMany, orderBy descending, nulls first",
		{
			notes: {
				orderBy: [{ field: "rank", direction: "desc", nulls: "first" }],
			},
		},
		each("notes", [], [N1], [N4, N2, N3, N5]),
	],
	[
		"hasMany, orderBy object",
		{ notes: { orderBy: { name: "desc" } } },
		each("notes", [], [N1], [N5, N4, N3, N2]),
	],
	[
		"hasMany, orderBy strings",
		{ notes: { orderBy: ["-name"] } },
		each("notes", [], [N1], [N5, N4, N3, N2]),
	],
	[
		"hasMany, limit",
		{ notes: { orderBy: asc, limit: 2 } },
		each("notes", [], [N1], [N5, N3]),
	],
	[
		"hasMany, limit and offset",
		{ notes: { orderBy: asc, limit: 2, offset: 1 } },
		each("notes", [], [], [N3, N2]),
	],
	[
		"hasMany, offset",
		{ notes: { orderBy: asc, offset: 1 } },
		each("notes", [], [], [N3, N2, N4]),
	],
	[
		"hasMany, limit 0",
		{ notes: { orderBy: asc, limit: 0 } },
		each("notes", [], [], []),
	],
	[
		"hasMany, where, limit and select",
		{
			notes: {
				where: { name: { $ne: "n5" } },
				orderBy: asc,
				limit: 1,
				select: ["name"],
			},
		},
		each("notes", [], [{ name: "n1" }], [{ name: "n3" }]),
	],
	[
		"hasMany, limit and nested populate",
		{ notes: { orderBy: asc, limit: 2, populate: { person: true } } },
		each(
			"notes",
			[],
			[{ ...N1, person: ANN }],
			[
				{ ...N5, person: ANN },
				{ ...N3, person: null },
			],
		),
	],
	[
		"manyToMany, orderBy",
		{ tags: { orderBy: { rank: "asc" } } },
		each("tags", [], [X], [Y, X, Z]),
	],
	[
		"manyToMany, limit",
		{ tags: { orderBy: { rank: "desc" }, limit: 1 } },
		each("tags", [], [X], [Z]),
	],
	[
		"manyToMany, limit and offset",
		{ tags: { orderBy: { rank: "asc" }, limit: 1, offset: 1 } },
		each("tags", [], [], [X]),
	],
	[
		"manyToMany, offset",
		{ tags: { orderBy: { rank: "asc" }, offset: 1 } },
		each("tags", [], [], [X, Z]),
	],
	[
		"manyToMany, limit 0",
		{ tags: { orderBy: { rank: "asc" }, limit: 0 } },
		each("tags", [], [], []),
	],
	[
		"self hasMany, limit",
		{ children: { orderBy: { name: "asc" }, limit: 1 } },
		each("children", [], [MANY], []),
	],
	[
		"self manyToMany, limit",
		{ friends: { orderBy: { name: "desc" }, limit: 1 } },
		each("friends", [], [MANY], [ONE]),
	],
	[
		"limit per parent on the second level",
		{
			tags: {
				orderBy: { rank: "asc" },
				populate: { items: { orderBy: { name: "desc" }, limit: 1 } },
			},
		},
		each(
			"tags",
			[],
			[{ ...X, items: [ONE] }],
			[
				{ ...Y, items: [MANY] },
				{ ...X, items: [ONE] },
				{ ...Z, items: [MANY] },
			],
		),
	],
	[
		"limit on two levels",
		{
			notes: {
				orderBy: asc,
				limit: 1,
				populate: {
					person: {
						populate: { notes: { orderBy: { name: "desc" }, limit: 2 } },
					},
				},
			},
		},
		each(
			"notes",
			[],
			[{ ...N1, person: { ...ANN, notes: [N5, N4] } }],
			[{ ...N5, person: { ...ANN, notes: [N5, N4] } }],
		),
	],
	[
		"options on several relations",
		{
			team: { select: ["name"] },
			badge: { select: ["name"], populate: ["maker"] },
			notes: { orderBy: asc, limit: 1 },
			tags: { where: { rank: { $gt: 1 } } },
		},
		[
			{ ...NONE, team: null, badge: null, notes: [], tags: [] },
			{
				...ONE,
				team: { name: "red" },
				badge: { name: "b1", maker: BOB },
				notes: [N1],
				tags: [X],
			},
			{
				...MANY,
				team: { name: "blue" },
				badge: { name: "b2", maker: null },
				notes: [N5],
				tags: [X, Z],
			},
		],
	],
];

const REFUSED: readonly [title: string, populate: unknown, code: string][] = [
	["unknown relation", { other: true }, "INVALID_FIELD"],
	["unknown relation in a list", ["other"], "INVALID_FIELD"],
	["unknown relation on the second level", ["team.other"], "INVALID_FIELD"],
	["plain field", { name: true }, "INVALID_VALUE"],
	["foreign key", ["teamId"], "INVALID_VALUE"],
	["unknown option", { team: { limits: 1 } }, "INVALID_FIELD"],
	["unknown field in select", { team: { select: ["x"] } }, "INVALID_FIELD"],
	["unknown field in where", { team: { where: { x: 1 } } }, "INVALID_FIELD"],
	["negative limit", { notes: { limit: -1 } }, "INVALID_VALUE"],
	["text as offset", { notes: { offset: "1" } }, "INVALID_VALUE"],
];

describe("Populate", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("populate_matrix");
	const ids: Record<string, DatrixId> = {};

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);

		const add = async (model: string, data: Row) => {
			const record = await datrix.create(model, data as never);
			ids[data["name"] as string] = record.id;
		};
		await add("city", ROME);
		await add("person", { ...ANN, city: ids["rome"] });
		await add("person", BOB);
		await add("team", { ...RED, lead: ids["ann"] });
		await add("team", { name: "blue" });
		await add("tag", { ...X, people: [ids["ann"], ids["bob"]] });
		await add("tag", { name: "y", rank: 1, people: [ids["ann"]] });
		await add("tag", { name: "z", rank: 3 });
		await add("item", NONE);
		await add("item", { ...ONE, team: ids["red"], tags: [ids["x"]] });
		await add("item", {
			...MANY,
			team: ids["blue"],
			tags: [ids["x"], ids["y"], ids["z"]],
			parent: ids["one"],
		});
		await datrix.update("item", ids["one"]!, {
			friends: [ids["many"]],
		} as never);
		await datrix.update("item", ids["many"]!, {
			friends: [ids["one"], ids["many"]],
		} as never);
		await add("badge", { name: "b1", item: ids["one"], maker: ids["bob"] });
		await add("badge", { name: "b2", item: ids["many"] });
		for (const [note, item, person] of [
			[N1, "one", "ann"],
			[N2, "many", "bob"],
			[N3, "many", undefined],
			[N4, "many", "ann"],
			[N5, "many", "ann"],
		] as const) {
			await add("note", {
				...note,
				item: ids[item],
				...(person && { person: ids[person] }),
			});
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	/**
	 * Records without id and timestamps, which every one has to have. Without
	 * `orderBy` the order of related records is open: they are sorted by name.
	 */
	const compact = (value: unknown, options: unknown): unknown => {
		if (Array.isArray(value)) {
			const rows = value.map((row) => compact(row, options)) as Row[];
			return (options as Row | undefined)?.["orderBy"]
				? rows
				: rows.sort((a, b) =>
						String(a["name"]).localeCompare(String(b["name"])),
					);
		}
		if (value === null || typeof value !== "object") return value;
		const { id, createdAt, updatedAt, ...record } = value as Row;
		expect(["number", "string"]).toContain(typeof id);
		expect(createdAt).toBeInstanceOf(Date);
		expect(updatedAt).toBeInstanceOf(Date);
		for (const [key, related] of Object.entries(record)) {
			if (key in RED && key !== "name") continue;
			const below = (options as Row | undefined)?.["populate"] as
				Row | undefined;
			record[key] = compact(related, below?.[key]);
		}
		return record;
	};

	describe.each(CASES)("%s", (_title, populate, expected) => {
		const options = { populate, orderBy: { id: "asc" } } as never;

		it("findMany", async () => {
			const rows = await datrix.findMany("item", options);
			expect(rows.map((row) => compact(row, { populate }))).toEqual(expected);
		});

		it("findById", async () => {
			for (const [index, item] of expected.entries()) {
				const row = await datrix.findById(
					"item",
					ids[["none", "one", "many"][index]!]!,
					{ populate } as never,
				);
				expect(compact(row, { populate })).toEqual(item);
			}
		});

		it("with a filter on relations, select, limit and offset", async () => {
			const rows = await datrix.findMany("item", {
				populate,
				select: ["id"],
				where: { $or: [{ team: { $notNull: true } }, { tags: { rank: 1 } }] },
				orderBy: { id: "asc" },
				limit: 1,
				offset: 1,
			} as never);
			const { name: _, ...many } = expected[2];
			expect(rows.map((row) => compact(row, { populate }))).toEqual([many]);
		});
	});

	it.each(REFUSED)("refuses %s", async (_title, populate, code) => {
		await expect(
			datrix.findMany("item", { populate } as never),
		).rejects.toMatchObject({ code });
	});

	// Without `nulls` the place of missing values differs between databases
	it.each([
		["asc", "first", ["n4", "n1", "n5", "n3", "n2"]],
		["asc", "last", ["n1", "n5", "n3", "n2", "n4"]],
		["desc", "first", ["n4", "n2", "n3", "n1", "n5"]],
		["desc", "last", ["n2", "n3", "n1", "n5", "n4"]],
	] as const)("orderBy %s, nulls %s", async (direction, nulls, expected) => {
		const orderBy = [
			{ field: "rank", direction, nulls },
			{ field: "name", direction: "asc" },
		];
		for (const populate of [undefined, ["person"], ["person.city"]]) {
			const find = async (options: object) =>
				(
					await datrix.findMany("note", {
						orderBy,
						populate,
						select: ["name"],
						...options,
					} as never)
				).map((row) => row["name"]);
			expect(await find({})).toEqual(expected);
			expect(await find({ limit: 2, offset: 1 })).toEqual(expected.slice(1, 3));
			expect(await find({ limit: 0 })).toEqual([]);
		}
	});

	it("keeps a foreign key that was selected", async () => {
		const rows = await datrix.findMany("note", {
			where: { name: { $in: ["n1", "n3"] } },
			orderBy: { name: "asc" },
			select: ["personId"],
			populate: {
				person: true,
				item: {
					select: ["teamId", "parentId"],
					populate: { team: { select: ["name"] }, parent: true },
				},
			},
		} as never);
		expect(rows.map((row) => compact(row, {}))).toEqual([
			{
				personId: ids["ann"],
				person: ANN,
				item: {
					teamId: ids["red"],
					team: { name: "red" },
					parentId: null,
					parent: null,
				},
			},
			{
				personId: null,
				person: null,
				item: {
					teamId: ids["blue"],
					team: { name: "blue" },
					parentId: ids["one"],
					parent: ONE,
				},
			},
		]);
	});

	it("select of one field without a list", async () => {
		const rows = await datrix.findMany("item", {
			select: "name",
			orderBy: { id: "asc" },
		} as never);
		expect(rows.map((row) => compact(row, {}))).toEqual([NONE, ONE, MANY]);
	});
});
