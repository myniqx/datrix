/**
 * Every relation operation on every kind of relation: the same links on every
 * database.
 *
 * Three owners start with no link, one link and (if the kind allows it) two.
 * A case names the links of all of them after the write, so a link that is
 * lost, left over or taken from another owner fails as well:
 *
 *   ["connect", "one", (r) => ({ connect: r[0] }), "-|01|23"]
 *                                                    ^ links of none|one|many
 *
 * The expected values follow from the docs (core/relations), not from the
 * output of a database. A new operation in core has to be added here.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { RELATION_OPERATIONS } from "../../../src/query-builder/data";
import { getMissingId, getTestEnv, getTmpDir, setupTables } from "../setup";

const text = { type: "string" } as const;
const named = { name: { type: "string", required: true }, text } as const;
const key = { ...named, name: { ...named.name, unique: true } } as const;

const schemas = [
	defineSchema({
		name: "item",
		fields: {
			...key,
			team: { type: "relation", kind: "belongsTo", model: "team" },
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
			bolts: {
				type: "relation",
				kind: "hasMany",
				model: "bolt",
				foreignKey: "itemId",
			},
			seal: {
				type: "relation",
				kind: "hasOne",
				model: "seal",
				foreignKey: "itemId",
			},
		},
	}),
	defineSchema({
		name: "node",
		fields: {
			...key,
			boss: { type: "relation", kind: "belongsTo", model: "node" },
			mate: {
				type: "relation",
				kind: "hasOne",
				model: "node",
				foreignKey: "mateOfId",
			},
			parent: {
				type: "relation",
				kind: "belongsTo",
				model: "node",
				foreignKey: "parentId",
			},
			children: {
				type: "relation",
				kind: "hasMany",
				model: "node",
				foreignKey: "parentId",
			},
			friends: { type: "relation", kind: "manyToMany", model: "node" },
		},
	}),
	defineSchema({ name: "team", fields: named }),
	defineSchema({ name: "badge", fields: named }),
	defineSchema({ name: "note", fields: named }),
	defineSchema({ name: "tag", fields: named }),
	defineSchema({
		name: "trace",
		fields: {
			...named,
			item: {
				type: "relation",
				kind: "belongsTo",
				model: "item",
				onDelete: "cascade",
			},
		},
	}),
	defineSchema({
		name: "lock",
		fields: {
			...named,
			item: {
				type: "relation",
				kind: "belongsTo",
				model: "item",
				onDelete: "restrict",
			},
			bolt: { type: "relation", kind: "belongsTo", model: "bolt" },
		},
	}),
	defineSchema({
		name: "leaf",
		fields: {
			...named,
			up: {
				type: "relation",
				kind: "belongsTo",
				model: "leaf",
				onDelete: "cascade",
			},
			on: {
				type: "relation",
				kind: "belongsTo",
				model: "leaf",
				foreignKey: "onId",
			},
			parts: {
				type: "relation",
				kind: "hasMany",
				model: "leaf",
				foreignKey: "onId",
			},
		},
	}),
	...(["bolt", "seal"] as const).map((name) =>
		defineSchema({
			name,
			fields: {
				...named,
				serial: { type: "string", unique: true },
				item: {
					type: "relation",
					kind: "belongsTo",
					model: "item",
					required: true,
				},
			},
		}),
	),
];

type Kind = "belongsTo" | "hasOne" | "hasMany" | "manyToMany";
type Ids = Record<string, DatrixId>;
type Owner = "none" | "one" | "many";
type Case = readonly [
	title: string,
	owner: Owner,
	value: (ids: Ids) => unknown,
	/** Links of none|one|many afterwards, or the code of the error */
	expected: string,
	/** Related records afterwards; `*` marks a changed text */
	records?: string,
];

const OWNERS = ["none", "one", "many"] as const;
const RECORDS = "0123";
const NEW = { name: "n" };
const NEWER = { name: "m" };
const INVALID = "INVALID_VALUE";
const NOT_VALID = "VALIDATION_FAILED";
const FOREIGN_KEY = "ADAPTER_FOREIGN_KEY_CONSTRAINT";
/** The same for a record of another owner and one that does not exist */
const NOT_LINKED = "RECORD_NOT_FOUND";
const missing = () => getMissingId();
const changeWhere = (where: unknown) => ({ where, data: { text: "changed" } });
const change = (id: unknown) => changeWhere({ id });
/** Matches every record */
const ANY = { name: { $ne: "x" } };

/** Links before the write */
const BASE: Record<Kind, string> = {
	belongsTo: "-|1|2",
	hasOne: "-|1|2",
	hasMany: "-|1|23",
	manyToMany: "-|1|12",
};

/** Same for both kinds with a single related record */
const SINGLE: readonly Case[] = [
	["id", "none", (r) => r[0], "0|1|2"],
	["id in place of another", "one", (r) => r[0], "-|0|2"],
	["id already linked", "one", (r) => r[1], "-|1|2"],
	["{ id }", "one", (r) => ({ id: r[0] }), "-|0|2"],
	["[id]", "one", (r) => [r[0]], "-|0|2"],
	["null without a link", "none", () => null, "-|1|2"],
	["null", "one", () => null, "-|-|2"],
	["connect", "none", (r) => ({ connect: r[0] }), "0|1|2"],
	["connect { id }", "one", (r) => ({ connect: { id: r[0] } }), "-|0|2"],
	["connect already linked", "one", (r) => ({ connect: r[1] }), "-|1|2"],
	["connect two", "one", (r) => ({ connect: [r[0], r[3]] }), INVALID],
	["connect none", "one", () => ({ connect: [] }), "-|1|2"],
	["disconnect", "one", () => ({ disconnect: true }), "-|-|2"],
	["disconnect, no link", "none", () => ({ disconnect: true }), "-|1|2"],
	["disconnect [id]", "one", (r) => ({ disconnect: [r[1]] }), "-|-|2"],
	["set", "none", (r) => ({ set: r[0] }), "0|1|2"],
	["set another", "one", (r) => ({ set: [r[0]] }), "-|0|2"],
	["set already linked", "one", (r) => ({ set: r[1] }), "-|1|2"],
	["set none", "one", () => ({ set: [] }), "-|-|2"],
	["set two", "one", (r) => ({ set: [r[0], r[3]] }), INVALID],
	["create", "none", () => ({ create: NEW }), "n|1|2", "0123n"],
	["create, one linked", "one", () => ({ create: NEW }), "-|n|2", "0123n"],
	["create two", "none", () => ({ create: [NEW, NEWER] }), INVALID],
	["update", "one", (r) => ({ update: change(r[1]) }), "-|1|2", "01*23"],
	[
		"update { id: missing }",
		"one",
		() => ({ update: change(missing()) }),
		NOT_LINKED,
	],
	["update not linked", "one", (r) => ({ update: change(r[0]) }), NOT_LINKED],
	["update, no link", "none", (r) => ({ update: change(r[0]) }), NOT_LINKED],
	[
		"update of another owner",
		"one",
		(r) => ({ update: change(r[2]) }),
		NOT_LINKED,
	],
	[
		"update by filter",
		"one",
		() => ({ update: changeWhere(ANY) }),
		"-|1|2",
		"01*23",
	],
	[
		"update by filter, no link",
		"none",
		() => ({ update: changeWhere(ANY) }),
		"-|1|2",
	],
	[
		"update by id and filter without match",
		"one",
		(r) => ({ update: changeWhere({ id: r[1], name: "x" }) }),
		"-|1|2",
	],
	[
		"update of another owner by id and filter",
		"one",
		(r) => ({ update: changeWhere({ id: r[2], name: "x" }) }),
		NOT_LINKED,
	],
	["update without where", "one", () => ({ update: { data: NEW } }), INVALID],
	["delete", "one", (r) => ({ delete: r[1] }), "-|-|2", "023"],
	["delete true", "one", () => ({ delete: true }), "-|-|2", "023"],
	["delete true, no link", "none", () => ({ delete: true }), "-|1|2"],
	["delete missing", "one", () => ({ delete: missing() }), NOT_LINKED],
	["delete not linked", "one", (r) => ({ delete: r[0] }), NOT_LINKED],
	["delete, no link", "none", (r) => ({ delete: r[0] }), NOT_LINKED],
	["delete of another owner", "one", (r) => ({ delete: r[2] }), NOT_LINKED],
	[
		"connect, delete the same",
		"none",
		(r) => ({ connect: r[0], delete: r[0] }),
		"-|1|2",
		"123",
	],
	[
		"connect in place of another, delete the same",
		"one",
		(r) => ({ connect: r[0], delete: r[0] }),
		"-|-|2",
		"123",
	],
	[
		"update, delete the same",
		"one",
		(r) => ({ update: change(r[1]), delete: r[1] }),
		"-|-|2",
		"023",
	],
	[
		"connect and create",
		"one",
		(r) => ({ connect: r[0], create: NEW }),
		INVALID,
	],
	[
		"connect, disconnect",
		"one",
		(r) => ({ connect: r[0], disconnect: true }),
		"-|0|2",
	],
	[
		"connect, disconnect [id]",
		"one",
		(r) => ({ connect: r[0], disconnect: [r[1]] }),
		"-|0|2",
	],
	[
		"create, disconnect",
		"one",
		() => ({ create: NEW, disconnect: true }),
		"-|n|2",
		"0123n",
	],
	[
		"create, disconnect [id]",
		"one",
		(r) => ({ create: NEW, disconnect: [r[1]] }),
		"-|n|2",
		"0123n",
	],
	[
		"create, delete",
		"one",
		(r) => ({ create: NEW, delete: r[1] }),
		"-|n|2",
		"023n",
	],
	[
		"connect, delete",
		"one",
		(r) => ({ connect: r[0], delete: r[1] }),
		"-|0|2",
		"023",
	],
	[
		"connect, update",
		"one",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		"-|0|2",
		"0*123",
	],
	[
		"connect, update, no link",
		"none",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		"0|1|2",
		"0*123",
	],
	[
		"connect, update the old one",
		"one",
		(r) => ({ connect: r[0], update: change(r[1]) }),
		"-|0|2",
		"01*23",
	],
	[
		"set, update the old one",
		"one",
		(r) => ({ set: r[0], update: change(r[1]) }),
		"-|0|2",
		"01*23",
	],
	[
		"disconnect, update",
		"one",
		(r) => ({ disconnect: true, update: change(r[1]) }),
		"-|-|2",
		"01*23",
	],
	[
		"disconnect, delete",
		"one",
		(r) => ({ disconnect: true, delete: r[1] }),
		"-|-|2",
		"023",
	],
	[
		"connect, update not linked",
		"one",
		(r) => ({ connect: r[0], update: change(r[3]) }),
		NOT_LINKED,
	],
	[
		"create, update by filter",
		"none",
		() => ({ create: NEW, update: changeWhere({ name: "n" }) }),
		"n|1|2",
		"0123n*",
	],
	[
		"connect, disconnect [id], update",
		"one",
		(r) => ({ connect: r[0], disconnect: [r[1]], update: change(r[0]) }),
		"-|0|2",
		"0*123",
	],
	["unknown operation", "one", (r) => ({ conect: r[0] }), NOT_VALID],
	["empty object", "one", () => ({}), NOT_VALID],
	["true", "one", () => true, NOT_VALID],
	["text that is no id", "one", () => "abc", INVALID],
];

/** Same for both kinds with several related records; `L`: links of many */
const several = (L: string): readonly Case[] => [
	["id", "none", (r) => r[0], `0|1|${L}`],
	["{ id }", "one", (r) => ({ id: r[0] }), `-|0|${L}`],
	["ids", "none", (r) => [r[0]], `0|1|${L}`],
	["ids already linked", "one", (r) => [r[1], r[0]], `-|01|${L}`],
	["{ id }s", "one", (r) => [{ id: r[0] }], `-|0|${L}`],
	["the same id twice", "none", (r) => [r[0], r[0]], `0|1|${L}`],
	["[]", "many", () => [], "-|1|-"],
	["[] without links", "none", () => [], `-|1|${L}`],
	["null", "one", () => null, INVALID],
	["connect", "none", (r) => ({ connect: [r[0]] }), `0|1|${L}`],
	["connect one id", "one", (r) => ({ connect: r[0] }), `-|01|${L}`],
	[
		"connect already linked",
		"one",
		(r) => ({ connect: [r[1], r[0]] }),
		`-|01|${L}`,
	],
	[
		"connect the same twice",
		"one",
		(r) => ({ connect: [r[0], r[0]] }),
		`-|01|${L}`,
	],
	["connect []", "one", () => ({ connect: [] }), `-|1|${L}`],
	[
		"disconnect",
		"many",
		(r) => ({ disconnect: [r[2]] }),
		`-|1|${L.replace("2", "")}`,
	],
	["disconnect one id", "one", (r) => ({ disconnect: r[1] }), `-|-|${L}`],
	[
		"disconnect not linked",
		"one",
		(r) => ({ disconnect: [r[0], r[2]] }),
		`-|1|${L}`,
	],
	[
		"disconnect missing",
		"one",
		() => ({ disconnect: [missing()] }),
		`-|1|${L}`,
	],
	["disconnect []", "many", () => ({ disconnect: [] }), `-|1|${L}`],
	["disconnect true", "many", () => ({ disconnect: true }), INVALID],
	["set", "one", (r) => ({ set: [r[0]] }), `-|0|${L}`],
	["set, one stays", "one", (r) => ({ set: [r[0], r[1]] }), `-|01|${L}`],
	["set the same twice", "one", (r) => ({ set: [r[0], r[0]] }), `-|0|${L}`],
	["set []", "many", () => ({ set: [] }), "-|1|-"],
	["set [] without links", "none", () => ({ set: [] }), `-|1|${L}`],
	["create", "none", () => ({ create: NEW }), `n|1|${L}`, "0123n"],
	[
		"create two",
		"one",
		() => ({ create: [NEW, NEWER] }),
		`-|1mn|${L}`,
		"0123mn",
	],
	["create []", "one", () => ({ create: [] }), `-|1|${L}`],
	["update", "many", (r) => ({ update: change(r[2]) }), `-|1|${L}`, "012*3"],
	[
		"update two",
		"many",
		(r) => ({ update: [...L].map((name) => change(r[name])) }),
		`-|1|${L}`,
		[...RECORDS].map((name) => name + (L.includes(name) ? "*" : "")).join(""),
	],
	[
		"delete",
		"many",
		(r) => ({ delete: [r[2]] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	[
		"delete one id",
		"many",
		(r) => ({ delete: r[2] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	["delete []", "many", () => ({ delete: [] }), `-|1|${L}`],
	[
		"delete the same twice",
		"many",
		(r) => ({ delete: [r[2], r[2]] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	["delete missing", "many", () => ({ delete: [missing()] }), NOT_LINKED],
	[
		"delete, one missing",
		"many",
		(r) => ({ delete: [r[2], missing()] }),
		NOT_LINKED,
	],
	[
		"delete, one not linked",
		"many",
		(r) => ({ delete: [r[2], r[0]] }),
		NOT_LINKED,
	],
	["delete of another owner", "one", (r) => ({ delete: r[2] }), NOT_LINKED],
	["delete, no link", "none", (r) => ({ delete: r[1] }), NOT_LINKED],
	[
		"update { id: missing }",
		"many",
		() => ({ update: change(missing()) }),
		NOT_LINKED,
	],
	[
		"update of another owner",
		"one",
		(r) => ({ update: change(r[2]) }),
		NOT_LINKED,
	],
	["update, no link", "none", (r) => ({ update: change(r[1]) }), NOT_LINKED],
	[
		"update two, one not linked",
		"many",
		(r) => ({ update: [change(r[2]), change(r[0])] }),
		NOT_LINKED,
	],
	[
		"update the same twice",
		"many",
		(r) => ({ update: [change(r[2]), change(r[2])] }),
		`-|1|${L}`,
		"012*3",
	],
	[
		"update by list, one not linked",
		"many",
		(r) => ({ update: change({ $in: [r[2], r[0]] }) }),
		NOT_LINKED,
	],
	[
		"update by filter",
		"one",
		() => ({ update: changeWhere(ANY) }),
		`-|1|${L}`,
		"01*23",
	],
	[
		"update by filter, no link",
		"none",
		() => ({ update: changeWhere(ANY) }),
		`-|1|${L}`,
	],
	[
		"update by list and filter",
		"many",
		(r) => ({
			update: changeWhere({
				id: { $in: [...L].map((name) => r[name]) },
				name: "2",
			}),
		}),
		`-|1|${L}`,
		"012*3",
	],
	[
		"connect, update, no link",
		"none",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		`0|1|${L}`,
		"0*123",
	],
	[
		"set, update one that is left out",
		"one",
		(r) => ({ set: [r[0]], update: change(r[1]) }),
		`-|0|${L}`,
		"01*23",
	],
	[
		"disconnect, update",
		"one",
		(r) => ({ disconnect: r[1], update: change(r[1]) }),
		`-|-|${L}`,
		"01*23",
	],
	[
		"connect, delete the same",
		"none",
		(r) => ({ connect: r[0], delete: r[0] }),
		`-|1|${L}`,
		"123",
	],
	[
		"set, delete the same",
		"one",
		(r) => ({ set: [r[0], r[3]], delete: r[0] }),
		`-|3|${L.replace("3", "")}`,
		"123",
	],
	[
		"connect missing, delete the same",
		"one",
		() => ({ connect: missing(), delete: missing() }),
		NOT_LINKED,
	],
	[
		"update, delete the same",
		"one",
		(r) => ({ update: change(r[1]), delete: r[1] }),
		`-|-|${L.replace("1", "")}`,
		"023",
	],
	[
		"create, update by filter",
		"none",
		() => ({ create: NEW, update: changeWhere({ name: "n" }) }),
		`n|1|${L}`,
		"0123n*",
	],
	["delete true", "many", () => ({ delete: true }), INVALID],
	[
		"connect, disconnect",
		"one",
		(r) => ({ connect: [r[0]], disconnect: [r[1]] }),
		`-|0|${L}`,
	],
	[
		"connect, create",
		"one",
		(r) => ({ connect: [r[0]], create: NEW }),
		`-|01n|${L}`,
		"0123n",
	],
	[
		"set, connect",
		"one",
		(r) => ({ set: [r[0]], connect: [r[1]] }),
		`-|01|${L}`,
	],
	[
		"set, create",
		"one",
		(r) => ({ set: [r[0]], create: NEW }),
		`-|0n|${L}`,
		"0123n",
	],
	[
		"set [], create",
		"one",
		() => ({ set: [], create: NEW }),
		`-|n|${L}`,
		"0123n",
	],
	[
		"connect, update",
		"one",
		(r) => ({ connect: [r[0]], update: change(r[0]) }),
		`-|01|${L}`,
		"0*123",
	],
	[
		"create, delete",
		"one",
		(r) => ({ create: NEW, delete: [r[1]] }),
		`-|n|${L.replace("1", "")}`,
		"023n",
	],
	["unknown operation", "one", (r) => ({ conect: [r[0]] }), NOT_VALID],
	["operations in a list", "one", (r) => [{ connect: [r[0]] }], INVALID],
	["empty object", "one", () => ({}), NOT_VALID],
];

const CASES: Record<Kind, readonly Case[]> = {
	belongsTo: [
		...SINGLE,
		["id of another owner", "one", (r) => r[2], "-|2|2"],
		["connect of another owner", "none", (r) => ({ connect: r[2] }), "2|1|2"],
		["disconnect [other id]", "one", (r) => ({ disconnect: [r[3]] }), "-|-|2"],
		["missing id", "one", missing, FOREIGN_KEY],
		["connect missing", "one", () => ({ connect: missing() }), FOREIGN_KEY],
		["set missing", "one", () => ({ set: missing() }), FOREIGN_KEY],
		[
			"connect missing, delete the same",
			"one",
			() => ({ connect: missing(), delete: missing() }),
			FOREIGN_KEY,
		],
	],
	hasOne: [
		...SINGLE,
		[
			"connect missing, delete the same",
			"one",
			() => ({ connect: missing(), delete: missing() }),
			NOT_LINKED,
		],
		["missing id", "one", missing, FOREIGN_KEY],
		["connect missing", "one", () => ({ connect: missing() }), FOREIGN_KEY],
		["set missing", "one", () => ({ set: missing() }), FOREIGN_KEY],
		["missing id, no link", "none", missing, FOREIGN_KEY],
		["id of another owner", "one", (r) => r[2], "-|2|-"],
		["connect of another owner", "none", (r) => ({ connect: r[2] }), "2|1|-"],
		["set of another owner", "many", (r) => ({ set: r[1] }), "-|-|1"],
		["disconnect [other id]", "one", (r) => ({ disconnect: [r[2]] }), "-|1|2"],
	],
	hasMany: [
		...several("23"),
		["missing id", "one", () => [missing()], FOREIGN_KEY],
		["missing id, no link", "none", () => [missing()], FOREIGN_KEY],
		[
			"connect missing",
			"one",
			(r) => ({ connect: [r[0], missing()] }),
			FOREIGN_KEY,
		],
		["set missing", "one", (r) => ({ set: [r[0], missing()] }), FOREIGN_KEY],
		["ids of another owner", "none", (r) => [r[1], r[2]], "12|-|3"],
		["connect of others", "one", (r) => ({ connect: [r[2], r[0]] }), "-|012|3"],
		["set of others", "many", (r) => ({ set: [r[1], r[3]] }), "-|-|13"],
	],
	manyToMany: [
		...several("12"),
		["ids of another owner", "none", (r) => [r[1], r[2]], "12|1|12"],
		[
			"connect of others",
			"one",
			(r) => ({ connect: [r[2], r[0]] }),
			"-|012|12",
		],
		["disconnect shared", "one", (r) => ({ disconnect: [r[1]] }), "-|-|12"],
		["delete shared", "one", (r) => ({ delete: [r[1]] }), "-|-|2", "023"],
		["missing id", "one", () => [missing()], FOREIGN_KEY],
		[
			"connect missing",
			"one",
			(r) => ({ connect: [r[0], missing()] }),
			FOREIGN_KEY,
		],
		["set missing", "one", (r) => ({ set: [r[0], missing()] }), FOREIGN_KEY],
	],
};

/** Every kind once to another model and once to the same model */
const RELATIONS: readonly {
	kind: Kind;
	model: "item" | "node";
	field: string;
	target: string;
	foreignKey?: string;
}[] = [
	{
		kind: "belongsTo",
		model: "item",
		field: "team",
		target: "team",
		foreignKey: "teamId",
	},
	{
		kind: "belongsTo",
		model: "node",
		field: "boss",
		target: "node",
		foreignKey: "bossId",
	},
	{
		kind: "hasOne",
		model: "item",
		field: "badge",
		target: "badge",
		foreignKey: "itemId",
	},
	{
		kind: "hasOne",
		model: "node",
		field: "mate",
		target: "node",
		foreignKey: "mateOfId",
	},
	{
		kind: "hasMany",
		model: "item",
		field: "notes",
		target: "note",
		foreignKey: "itemId",
	},
	{
		kind: "hasMany",
		model: "node",
		field: "children",
		target: "node",
		foreignKey: "parentId",
	},
	{ kind: "manyToMany", model: "item", field: "tags", target: "tag" },
	{ kind: "manyToMany", model: "node", field: "friends", target: "node" },
];

type State = Record<string, string>;
type Row = Record<string, unknown>;

describe("Relation writes", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("relation_write_matrix");
	/** Ids by model and name */
	let ids: Record<string, Ids> = {};
	let dirty = true;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const table = (model: string) => datrix.getSchemas().get(model)!.tableName!;
	const through = (model: string, field: string) =>
		(datrix.getSchemas().get(model)!.fields[field] as { through: string })
			.through;

	/** Rows as they are stored, without the code that is tested here */
	const stored = async (model: string): Promise<Row[]> => {
		const schema = datrix.getSchemas().get(model)!;
		const select = Object.entries(schema.fields)
			.filter(([, field]) => field.type !== "relation")
			.map(([name]) => name);
		const { rows } = await datrix.getAdapter().executeQuery({
			type: "select",
			table: schema.tableName!,
			select,
		} as never);
		return rows as unknown as Row[];
	};

	const insert = async (model: string, rows: Row[]) => {
		const created = await datrix.raw.createMany(model, rows as never[]);
		ids[model] ??= {};
		for (const row of created as unknown as Row[]) {
			ids[model][row["name"] as string] = row["id"] as DatrixId;
		}
	};

	beforeEach(async () => {
		if (!dirty) return;
		ids = {};
		const adapter = datrix.getAdapter();
		for (const name of [
			through("item", "tags"),
			through("node", "friends"),
			...[
				"lock",
				"trace",
				"leaf",
				"bolt",
				"seal",
				"badge",
				"note",
				"item",
				"node",
				"team",
				"tag",
			].map(table),
		]) {
			await adapter.executeQuery({ type: "delete", table: name } as never);
		}
		const plain = [...RECORDS].map((name) => ({ name }));
		await insert("team", plain);
		await insert("tag", plain);
		await insert("item", [
			{ name: "none" },
			{ name: "one", team: ids["team"]![1] },
			{ name: "many", team: ids["team"]![2] },
		]);
		const item = ids["item"]!;
		const single = [
			{ name: "0" },
			{ name: "1", item: item["one"] },
			{ name: "2", item: item["many"] },
			{ name: "3" },
		];
		const multiple = [...single.slice(0, 3), { name: "3", item: item["many"] }];
		for (const [model, rows] of [
			["badge", single],
			["note", multiple],
		] as const) {
			await insert(model, plain);
			for (const { name, item: owner } of rows as Row[]) {
				if (owner === undefined) continue;
				await adapter.executeQuery({
					type: "update",
					table: table(model),
					where: { id: ids[model]![name as string] },
					data: { itemId: owner },
				} as never);
			}
		}
		await insert("bolt", multiple.slice(1));
		await insert("seal", single.slice(1, 3));

		await insert("node", plain);
		const node = ids["node"]!;
		await insert("node", [
			{ name: "none" },
			{ name: "one", boss: node[1] },
			{ name: "many", boss: node[2] },
		]);
		for (const [name, owner, data] of [
			["1", "one", ["mateOfId", "parentId"]],
			["2", "many", ["mateOfId", "parentId"]],
			["3", "many", ["parentId"]],
		] as const) {
			await adapter.executeQuery({
				type: "update",
				table: table("node"),
				where: { id: node[name] },
				data: Object.fromEntries(data.map((column) => [column, node[owner]])),
			} as never);
		}
		for (const [model, field, target] of [
			["item", "tags", "tag"],
			["node", "friends", "node"],
		] as const) {
			for (const [owner, name] of [
				["one", "1"],
				["many", "1"],
				["many", "2"],
			] as const) {
				await datrix.raw.update(model, ids[model]![owner]!, {
					[field]: { connect: [ids[target]![name]!] },
				} as never);
			}
		}
		dirty = false;
	});

	/** All links of all owners and all records, by relation field */
	const readState = async (): Promise<State> => {
		const rows: Record<string, Row[]> = {};
		for (const { name } of schemas) rows[name] = await stored(name);
		const name = (model: string, id: unknown) =>
			(rows[model]!.find((row) => row["id"] === id)?.["name"] as string) ??
			`missing ${String(id)}`;

		const state: State = {};
		const add = async (
			relation: Omit<(typeof RELATIONS)[number], "kind"> & { kind: string },
		) => {
			const { kind, model, field, target, foreignKey } = relation;
			let pairs: [owner: string, record: string][];
			if (foreignKey === undefined) {
				const links = await stored(through(model, field));
				const [source, end] =
					model === target
						? [`source${model}Id`, `target${model}Id`]
						: [`${model}Id`, `${target}Id`];
				pairs = links.map((link) => [
					name(model, link[source]),
					name(target, link[end]),
				]);
			} else if (kind === "belongsTo") {
				pairs = rows[model]!.filter((row) => row[foreignKey] != null).map(
					(row) => [row["name"] as string, name(target, row[foreignKey])],
				);
			} else {
				pairs = rows[target]!.filter((row) => row[foreignKey] != null).map(
					(row) => [name(model, row[foreignKey]), row["name"] as string],
				);
			}
			const all = [...OWNERS, "new", "newer"];
			const of = (owner: string) =>
				pairs
					.filter(([name]) => name === owner)
					.map(([, record]) => record)
					.sort()
					.join("") || "-";
			const owners = new Set(rows[model]!.map((row) => row["name"]));
			state[`${model}.${field}`] = all
				.filter((owner) => owners.has(owner))
				.map(of)
				.join("|");
			const others = pairs.filter(([owner]) => !all.includes(owner));
			if (others.length > 0) {
				state[`${model}.${field} of others`] = JSON.stringify(others);
			}
		};
		for (const relation of RELATIONS) await add(relation);
		for (const [field, target, kind] of [
			["bolts", "bolt", "hasMany"],
			["seal", "seal", "hasOne"],
		] as const) {
			await add({ kind, model: "item", field, target, foreignKey: "itemId" });
		}
		for (const model of [
			"team",
			"badge",
			"note",
			"tag",
			"bolt",
			"seal",
			"node",
		]) {
			state[model] = rows[model]!.filter(
				(row) => (row["name"] as string).length === 1,
			)
				.map((row) => `${row["name"]}${row["text"] === "changed" ? "*" : ""}`)
				.sort()
				.join("");
		}
		state["owners"] = [...rows["item"]!, ...rows["node"]!]
			.map((row) => row["name"] as string)
			.filter((name) => name.length > 1)
			.sort()
			.join(" ");
		return state;
	};

	/** What readState gives before a write */
	const START: State = {
		...Object.fromEntries(
			RELATIONS.map(({ kind, model, field }) => [
				`${model}.${field}`,
				BASE[kind],
			]),
		),
		"item.bolts": "-|1|23",
		"item.seal": "-|1|2",
		...Object.fromEntries(
			["team", "badge", "note", "tag", "node"].map((model) => [model, RECORDS]),
		),
		bolt: "123",
		seal: "12",
		owners: "many many none none one one",
	};

	/** Runs a write that has to fail, returns the code of the error */
	const codeOf = async (write: () => Promise<unknown>) => {
		try {
			await write();
		} catch (error) {
			return (error as { code?: string }).code;
		}
		return "no error";
	};

	const linked = (record: unknown, field: string) => {
		const value = (record as Row)[field];
		if (value === null) return "-";
		return (
			([value].flat() as Row[])
				.map((related) => related["name"])
				.sort()
				.join("") || "-"
		);
	};

	it("starts with the expected links", async () => {
		expect(await readState()).toEqual(START);
	});

	describe.each(RELATIONS)(
		"$kind: $field of $model",
		({ kind, model, field, target }) => {
			const isSelf = model === target;

			/** What a case expects: an error code or the complete state */
			const expectation = (
				value: unknown,
				links: string,
				records: string,
			): string | State => {
				// A circular chain is refused, see "nested create" in the docs
				const nests =
					typeof value === "object" &&
					value !== null &&
					["create", "update"].some(
						(key) => [(value as Row)[key] ?? []].flat().length > 0,
					);
				if (isSelf && nests) return INVALID;
				if (!links.includes("|")) return links;
				const state = {
					...START,
					[`${model}.${field}`]: links,
					[target]: records,
				};
				// Deleting a node removes its other links as well
				if (isSelf && records.length < RECORDS.length) {
					const gone = [...RECORDS].filter((name) => !records.includes(name));
					for (const relation of RELATIONS) {
						const key = `${relation.model}.${relation.field}`;
						if (relation.model !== "node" || relation.field === field) continue;
						state[key] = START[key]!.split("|")
							.map((list) => {
								const left = [...list].filter((name) => !gone.includes(name));
								return left.join("") || "-";
							})
							.join("|");
					}
				}
				return state;
			};

			const check = async (
				expected: string | State,
				write: () => Promise<unknown>,
				owner: number,
			) => {
				dirty = true;
				if (typeof expected === "string") {
					expect(await codeOf(write)).toBe(expected);
					expect(await readState(), "changed nothing").toEqual(START);
					dirty = false;
					return;
				}
				const result = await write();
				expect(await readState()).toEqual(expected);
				const record = Array.isArray(result) ? result[0] : result;
				expect(linked(record, field), "returned record").toBe(
					expected[`${model}.${field}`]!.split("|")[owner],
				);
			};

			const options = { populate: { [field]: true } } as never;

			it("has cases for every operation of core", () => {
				const used = new Set(
					CASES[kind].flatMap(([, , value]) => {
						const input = value({} as Ids);
						return typeof input === "object" && input !== null
							? Object.keys(input)
							: [];
					}),
				);
				for (const operation of RELATION_OPERATIONS) {
					expect([...used]).toContain(operation);
				}
			});

			describe.each(CASES[kind])(
				"%s on %s",
				(_title, owner, value, links, records = RECORDS) => {
					const index = OWNERS.indexOf(owner);

					it("update", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.update(
									model,
									ids[model]![owner]!,
									{ [field]: input } as never,
									options,
								),
							index,
						);
					});

					it("updateMany", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.updateMany(
									model,
									{ name: owner } as never,
									{ [field]: input } as never,
									options,
								),
							index,
						);
					});

					it("upsert of an existing record", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.upsert(
									model,
									{ name: owner, [field]: input } as never,
									{ conflictOn: ["name"], ...(options as object) } as never,
								),
							index,
						);
					});

					// A new record is like the one without links
					if (owner !== "none") return;
					const added = (state: string | State) => {
						if (typeof state === "string") return state;
						const result = { ...state };
						for (const key of Object.keys(result)) {
							if (key.startsWith(`${model}.`)) result[key] += "|-";
						}
						const [mine, ...rest] = links.split("|");
						result[`${model}.${field}`] = ["-", ...rest, mine].join("|");
						result["owners"] = "many many new none none one one";
						return result;
					};

					it.each(["create", "upsert"] as const)("%s", async (method) => {
						const input = value(ids[target]!);
						const data = { name: "new", [field]: input } as never;
						await check(
							added(expectation(input, links, records)),
							() =>
								method === "create"
									? datrix.create(model, data, options)
									: datrix.upsert(model, data, {
											conflictOn: ["name"],
											...(options as object),
										} as never),
							3,
						);
					});
				},
			);
		},
	);

	/** Runs a write and compares everything that is not the same as before */
	const expectChange = async (
		write: () => Promise<unknown>,
		changed: State | string,
	) => {
		dirty = true;
		if (typeof changed === "string") {
			expect(await codeOf(write)).toBe(changed);
			expect(await readState(), "changed nothing").toEqual(START);
		} else {
			await write();
			expect(await readState()).toEqual({ ...START, ...changed });
		}
	};
	const update = (owner: string, data: unknown, model = "item") =>
		datrix.update(model, ids[model]![owner]!, data as never);
	const create = async (model: string, data: Row) =>
		(await datrix.create(model, data as never)).id;

	describe("records that require their owner", () => {
		/** Bolts of the owners: -|1|23, seals: -|1|2 */
		const REQUIRED: readonly [
			title: string,
			owner: Owner,
			data: (bolts: Ids, seals: Ids) => unknown,
			changed: State | string,
		][] = [
			[
				"hasMany, disconnect",
				"many",
				(r) => ({ bolts: { disconnect: [r[2]] } }),
				NOT_VALID,
			],
			["hasMany, []", "many", () => ({ bolts: [] }), NOT_VALID],
			["hasMany, [] without links", "none", () => ({ bolts: [] }), {}],
			[
				"hasMany, set that leaves one out",
				"many",
				(r) => ({ bolts: [r[3]] }),
				NOT_VALID,
			],
			[
				"hasMany, set of the same",
				"many",
				(r) => ({ bolts: [r[3], r[2]] }),
				{},
			],
			[
				"hasMany, disconnect of another owner",
				"one",
				(r) => ({ bolts: { disconnect: [r[2]] } }),
				{},
			],
			[
				"hasMany, move",
				"none",
				(r) => ({ bolts: { connect: [r[1], r[2]] } }),
				{ "item.bolts": "12|-|3" },
			],
			[
				"hasMany, delete",
				"many",
				(r) => ({ bolts: { delete: [r[2]] } }),
				{ "item.bolts": "-|1|3", bolt: "13" },
			],
			[
				"hasMany, delete of another owner",
				"one",
				(r) => ({ bolts: { delete: [r[2]] } }),
				NOT_LINKED,
			],
			[
				"hasMany, connect missing",
				"one",
				() => ({ bolts: { connect: [getMissingId()] } }),
				FOREIGN_KEY,
			],
			["hasOne, null", "one", () => ({ seal: null }), NOT_VALID],
			["hasOne, null without link", "none", () => ({ seal: null }), {}],
			[
				"hasOne, disconnect",
				"one",
				() => ({ seal: { disconnect: true } }),
				NOT_VALID,
			],
			[
				"hasOne, in place of another",
				"one",
				(_, r) => ({ seal: r[2] }),
				NOT_VALID,
			],
			["hasOne, the same", "one", (_, r) => ({ seal: r[1] }), {}],
			[
				"hasOne, move",
				"none",
				(_, r) => ({ seal: r[1] }),
				{ "item.seal": "1|-|2" },
			],
			[
				"hasOne, delete",
				"one",
				() => ({ seal: { delete: true } }),
				{ "item.seal": "-|-|2", seal: "2" },
			],
			[
				"hasOne, delete and connect",
				"one",
				(_, r) => ({ seal: { delete: true, connect: r[2] } }),
				{ "item.seal": "-|2|-", seal: "2" },
			],
			[
				"hasOne, delete by id and connect",
				"one",
				(_, r) => ({ seal: { delete: r[1], connect: r[2] } }),
				{ "item.seal": "-|2|-", seal: "2" },
			],
			[
				"hasOne, delete and create",
				"one",
				() => ({ seal: { delete: true, create: NEW } }),
				{ "item.seal": "-|n|2", seal: "2n" },
			],
			[
				"hasOne, delete by id and create",
				"one",
				(_, r) => ({ seal: { delete: r[1], create: NEW } }),
				{ "item.seal": "-|n|2", seal: "2n" },
			],
			[
				"hasOne, create in place of another",
				"one",
				() => ({ seal: { create: NEW } }),
				NOT_VALID,
			],
			[
				"hasMany, create",
				"one",
				() => ({ bolts: { create: NEW } }),
				{ "item.bolts": "-|1n|23", bolt: "123n" },
			],
			[
				"hasOne, create",
				"none",
				() => ({ seal: { create: NEW } }),
				{ "item.seal": "n|1|2", seal: "12n" },
			],
		];

		it.each(REQUIRED)("%s", async (_title, owner, data, changed) => {
			await expectChange(
				() => update(owner, data(ids["bolt"]!, ids["seal"]!)),
				changed,
			);
		});

		it.each([
			["null", () => null],
			["disconnect", () => ({ disconnect: true })],
			["set none", () => ({ set: [] })],
			[
				"disconnect with update",
				() => ({ disconnect: true, update: change(ids["item"]!["one"]) }),
			],
		] as const)("belongsTo, %s is refused", async (_title, value) => {
			await expectChange(
				() => update("1", { item: value() }, "bolt"),
				NOT_VALID,
			);
		});

		it("belongsTo, missing on create", async () => {
			await expectChange(() => create("bolt", { name: "n" }), NOT_VALID);
			await expectChange(
				() => create("bolt", { name: "n", item: null }),
				NOT_VALID,
			);
		});

		it.each(["create", "upsert"] as const)(
			"belongsTo, linked and changed: %s",
			async (method) => {
				const data = () =>
					({
						name: "n",
						serial: "s",
						item: {
							connect: ids["item"]!["none"],
							update: {
								where: { id: ids["item"]!["none"] },
								data: { team: ids["team"]![0] },
							},
						},
					}) as never;
				await expectChange(
					() =>
						method === "create"
							? datrix.create("bolt", data())
							: datrix.upsert("bolt", data(), {
									conflictOn: ["serial"],
								} as never),
					{ "item.bolts": "n|1|23", "item.team": "0|1|2", bolt: "123n" },
				);
			},
		);

		it("belongsTo, created with the record", async () => {
			await expectChange(
				() => create("bolt", { name: "n", item: { create: { name: "new" } } }),
				{
					...added(""),
					"item.bolts": "-|1|23|n",
					bolt: "123n",
				},
			);
		});

		it("belongsTo, another owner in place of a deleted one", async () => {
			// The old owner would take the record along if it was deleted first
			await expectChange(
				() =>
					update(
						"1",
						{ item: { create: { name: "new" }, delete: ids["item"]!["one"] } },
						"bolt",
					),
				{
					...Object.fromEntries(
						Object.entries(withoutOne).map(([key, value]) => [
							key,
							key.startsWith("item.") ? `${value}|-` : value,
						]),
					),
					"item.bolts": "-|23|1",
					bolt: "123",
					owners: "many many new none none one",
				},
			);
		});
	});

	/** START after the owner "one" was deleted */
	const withoutOne: State = {
		"item.team": "-|2",
		"item.badge": "-|2",
		"item.notes": "-|23",
		"item.tags": "-|12",
		"item.bolts": "-|23",
		"item.seal": "-|2",
		bolt: "23",
		seal: "2",
		owners: "many many none none one",
	};
	/** START with an item "new" that is linked to `team` only */
	const added = (team: string): State => ({
		...Object.fromEntries(
			Object.entries(START)
				.filter(([key]) => key.startsWith("item."))
				.map(([key, value]) => [key, `${value}|-`]),
		),
		"item.team": `-|1|2|${team || "-"}`,
		owners: "many many new none none one one",
	});

	describe("onDelete", () => {
		const remove = (model: string, name: string) => () =>
			datrix.delete(model, ids[model]![name]!);

		it("setNull, cascade of required and junction rows", async () => {
			await expectChange(remove("item", "one"), withoutOne);
		});

		it("setNull on belongsTo", async () => {
			await expectChange(remove("team", "1"), {
				"item.team": "-|-|2",
				team: "023",
			});
		});

		it("junction rows from the other side", async () => {
			await expectChange(remove("tag", "1"), {
				"item.tags": "-|-|2",
				tag: "023",
			});
		});

		it("restrict refuses and changes nothing", async () => {
			await create("lock", { name: "l", item: ids["item"]!["one"] });
			await expectChange(remove("item", "one"), FOREIGN_KEY);
			await expectChange(
				() => datrix.deleteMany("item", { name: { $ne: "x" } } as never),
				FOREIGN_KEY,
			);
			expect((await stored("lock")).map((row) => row["itemId"])).toEqual([
				ids["item"]!["one"],
			]);
		});

		it("restrict without a link, cascade of an optional one", async () => {
			await create("lock", { name: "l" });
			await create("trace", { name: "a", item: ids["item"]!["one"] });
			await create("trace", { name: "b", item: ids["item"]!["many"] });
			await create("trace", { name: "c" });
			await expectChange(remove("item", "one"), withoutOne);
			expect((await stored("lock")).length).toBe(1);
			expect((await stored("trace")).map((row) => row["name"]).sort()).toEqual([
				"b",
				"c",
			]);
		});

		it("applies the rules of records that are deleted along", async () => {
			await create("lock", { name: "l", bolt: ids["bolt"]![1] });
			await create("lock", { name: "k", bolt: ids["bolt"]![2] });
			await expectChange(remove("item", "one"), withoutOne);
			const links = (await stored("lock")).map((row) => [
				row["name"],
				row["boltId"],
			]);
			expect(Object.fromEntries(links)).toEqual({
				l: null,
				k: ids["bolt"]![2],
			});
		});

		it.each(["chain", "circle"])("cascade in a %s", async (shape) => {
			dirty = true;
			const a = await create("leaf", { name: "a" });
			const b = await create("leaf", { name: "b", up: a });
			const c = await create("leaf", { name: "c", up: b });
			await create("leaf", { name: "d" });
			if (shape === "circle")
				await datrix.update("leaf", a, { up: c } as never);
			await datrix.delete("leaf", a);
			expect((await stored("leaf")).map((row) => row["name"])).toEqual(["d"]);
		});
	});

	describe("several owners at once", () => {
		const all = { name: { $in: ["none", "one"] } };
		const MANY: readonly [string, () => unknown, State | string][] = [
			[
				"belongsTo",
				() => ({ team: ids["team"]![2] }),
				{ "item.team": "2|2|2" },
			],
			["belongsTo, null", () => ({ team: null }), { "item.team": "-|-|2" }],
			[
				"belongsTo, create once",
				() => ({ team: { create: NEW } }),
				{ "item.team": "n|n|2", team: "0123n" },
			],
			[
				"belongsTo, delete",
				() => ({ team: { delete: true } }),
				{ "item.team": "-|-|2", team: "023" },
			],
			["hasOne, null", () => ({ badge: null }), { "item.badge": "-|-|2" }],
			["hasMany, []", () => ({ notes: [] }), { "item.notes": "-|-|23" }],
			[
				"hasMany, disconnect",
				() => ({ notes: { disconnect: [ids["note"]![1], ids["note"]![2]] } }),
				{ "item.notes": "-|-|23" },
			],
			[
				"belongsTo, update",
				() => ({ team: { update: change(ids["team"]![1]) } }),
				{ team: "01*23" },
			],
			[
				"belongsTo, update of another owner",
				() => ({ team: { update: change(ids["team"]![2]) } }),
				NOT_LINKED,
			],
			[
				"hasMany, update and delete",
				() => ({
					notes: { update: changeWhere(ANY), delete: [ids["note"]![1]] },
					badge: { update: change(ids["badge"]![1]) },
				}),
				{ "item.notes": "-|-|23", note: "023", badge: "01*23" },
			],
			[
				"hasMany, delete of another owner",
				() => ({ notes: { delete: [ids["note"]![1], ids["note"]![2]] } }),
				NOT_LINKED,
			],
			[
				"hasMany, connect missing",
				() => ({ notes: { connect: [ids["note"]![0], getMissingId()] } }),
				FOREIGN_KEY,
			],
			[
				"manyToMany, update",
				() => ({ tags: { update: changeWhere(ANY) } }),
				{ tag: "01*23" },
			],
			[
				"manyToMany, delete of another owner",
				() => ({ tags: { delete: [ids["tag"]![2]] } }),
				NOT_LINKED,
			],
			[
				"manyToMany",
				() => ({ tags: [ids["tag"]![3]] }),
				{ "item.tags": "3|3|12" },
			],
			[
				"manyToMany, connect",
				() => ({ tags: { connect: [ids["tag"]![1]] } }),
				{ "item.tags": "1|1|12" },
			],
			[
				"manyToMany, create once",
				() => ({ tags: { create: NEW } }),
				{ "item.tags": "n|1n|12", tag: "0123n" },
			],
			[
				"manyToMany, disconnect",
				() => ({ tags: { disconnect: [ids["tag"]![1]] } }),
				{ "item.tags": "-|-|12" },
			],
		];
		it.each(MANY)("%s", async (_title, data, changed) => {
			await expectChange(
				() => datrix.updateMany("item", all as never, data() as never),
				changed,
			);
		});

		it("writes nothing if no record matches", async () => {
			await expectChange(
				() =>
					datrix.updateMany(
						"item",
						{ name: "other" } as never,
						{
							team: { create: NEW },
							notes: {
								create: NEW,
								delete: [ids["note"]![1]],
								update: change(ids["note"]![2]),
							},
						} as never,
					),
				{},
			);
		});

		it.each([
			["of one of them", "1", { ...added(""), note: "01*23" }],
			["of another owner", "2", NOT_LINKED],
		] as const)(
			"upsertMany, update of a record %s",
			async (_title, name, changed) => {
				await expectChange(
					() =>
						datrix.upsertMany(
							"item",
							["new", "one"].map((owner) => ({
								name: owner,
								notes: { update: change(ids["note"]![name]) },
							})) as never[],
							{ conflictOn: ["name"] } as never,
						),
					changed,
				);
			},
		);

		it("upsertMany links new and existing records", async () => {
			await expectChange(
				() =>
					datrix.upsertMany(
						"item",
						["new", "one"].map((name) => ({
							name,
							tags: [ids["tag"]![3]!],
						})) as never[],
						{ conflictOn: ["name"] } as never,
					),
				{ ...added(""), "item.tags": "-|3|12|3" },
			);
		});

		it("upsertMany with an empty update leaves existing records", async () => {
			await expectChange(
				() =>
					datrix.upsertMany(
						"item",
						["new", "one"].map((name) => ({
							name,
							tags: [ids["tag"]![3]!],
						})) as never[],
						{ conflictOn: ["name"], update: [] } as never,
					),
				{ ...added(""), "item.tags": "-|1|12|3" },
			);
		});

		it("createMany links the same records to all", async () => {
			await expectChange(
				() =>
					datrix.createMany(
						"item",
						["new", "newer"].map((name) => ({
							name,
							team: ids["team"]![0]!,
							tags: [ids["tag"]![3]!],
						})) as never[],
					),
				{
					...Object.fromEntries(
						Object.entries(added("0")).map(([key, value]) => [
							key,
							key.startsWith("item.") ? `${value}|-` : value,
						]),
					),
					"item.team": "-|1|2|0|0",
					"item.tags": "-|1|12|3|3",
					owners: "many many new newer none none one one",
				},
			);
		});
	});

	describe("nested writes", () => {
		it("creates an item with all of its relations from a bolt", async () => {
			await expectChange(
				() =>
					update(
						"1",
						{
							item: {
								create: {
									name: "new",
									team: { create: NEW },
									badge: { create: NEW },
									notes: { create: [NEW, NEWER], connect: ids["note"]![2] },
									tags: { create: NEW, connect: [ids["tag"]![1]] },
								},
							},
						},
						"bolt",
					),
				{
					"item.team": "-|1|2|n",
					"item.badge": "-|1|2|n",
					"item.notes": "-|1|3|2mn",
					"item.tags": "-|1|12|1n",
					"item.bolts": "-|-|23|1",
					"item.seal": "-|1|2|-",
					team: "0123n",
					badge: "0123n",
					note: "0123mn",
					tag: "0123n",
					owners: "many many new none none one one",
				},
			);
		});

		it("updates relations of a related record", async () => {
			await expectChange(
				() =>
					update(
						"1",
						{
							item: {
								update: {
									where: { id: ids["item"]!["one"] },
									data: {
										team: ids["team"]![3],
										badge: null,
										notes: { connect: [ids["note"]![0]] },
										tags: { set: [] },
									},
								},
							},
						},
						"bolt",
					),
				{
					"item.team": "-|3|2",
					"item.badge": "-|-|2",
					"item.notes": "-|01|23",
					"item.tags": "-|-|12",
				},
			);
		});

		/** Updates the owner of bolt 1 through the bolt */
		const throughBolt = (data: () => unknown) => () =>
			update(
				"1",
				{
					text: "changed",
					item: {
						update: { where: { id: ids["item"]!["one"] }, data: data() },
					},
				},
				"bolt",
			);

		it("reaches only records of the related record", async () => {
			await expectChange(
				throughBolt(() => ({
					notes: { update: change(ids["note"]![1]) },
					tags: { update: changeWhere(ANY), delete: [ids["tag"]![1]] },
					team: { update: change(ids["team"]![1]) },
				})),
				{
					"item.tags": "-|-|2",
					bolt: "1*23",
					note: "01*23",
					tag: "023",
					team: "01*23",
				},
			);
		});

		it.each([
			["hasMany", "notes", "note"],
			["hasOne", "badge", "badge"],
			["manyToMany", "tags", "tag"],
			["belongsTo", "team", "team"],
		])("refuses records of others: %s", async (_kind, field, target) => {
			for (const id of [ids[target]![2], getMissingId()]) {
				for (const data of [{ update: change(id) }, { delete: [id] }]) {
					await expectChange(
						throughBolt(() => ({ text: "changed", [field]: data })),
						NOT_LINKED,
					);
				}
			}
		});

		it("undoes other operations of the same write", async () => {
			await expectChange(
				() =>
					update("one", {
						notes: { connect: ids["note"]![0] },
						team: { create: NEW },
						bolts: { create: NEW, delete: ids["bolt"]![2] },
					}),
				NOT_LINKED,
			);
		});

		it("has the same error for a foreign and a missing record", async () => {
			const errorOf = async (id: unknown, data: unknown) => {
				try {
					await update("one", { notes: data });
				} catch (error) {
					const { message, code, context, suggestion } = error as Row;
					return JSON.stringify({
						message,
						code,
						context,
						suggestion,
					}).replaceAll(String(id), "ID");
				}
				return "no error";
			};
			const missingId = getMissingId();
			for (const build of [
				(id: unknown) => ({ delete: [id] }),
				(id: unknown) => ({ update: change(id) }),
			]) {
				const foreign = ids["note"]![2];
				const error = await errorOf(foreign, build(foreign));
				expect(error).toContain(NOT_LINKED);
				expect(await errorOf(missingId, build(missingId))).toBe(error);
			}
		});

		it("undoes the fields of the record as well", async () => {
			dirty = true;
			for (const data of [
				{ notes: { delete: [ids["note"]![2]] } },
				{ notes: { connect: [getMissingId()] } },
				{ team: { update: change(ids["team"]![2]) } },
			]) {
				await codeOf(() => update("one", { text: "changed", ...data }));
			}
			const items = await stored("item");
			expect(items.map((row) => row["text"] ?? null)).toEqual([
				null,
				null,
				null,
			]);
			expect(await readState()).toEqual(START);
		});

		it("deletes records of which one takes the other along", async () => {
			dirty = true;
			const top = await create("leaf", { name: "top" });
			const a = await create("leaf", { name: "a", up: top, on: top });
			const b = await create("leaf", { name: "b", up: a, on: top });
			await create("leaf", { name: "c", up: top, on: top });
			await datrix.update("leaf", top, { parts: { delete: [a, b] } } as never);
			expect((await stored("leaf")).map((row) => row["name"]).sort()).toEqual([
				"c",
				"top",
			]);
		});

		it("undoes everything if a later step fails", async () => {
			await expectChange(
				() =>
					update("one", {
						text: "changed",
						team: { create: NEW },
						notes: { create: NEW, delete: ids["note"]![1] },
						tags: [getMissingId()],
					}),
				FOREIGN_KEY,
			);
		});
	});

	it.each(["upsert", "create"] as const)(
		"%s with a required relation that is created",
		async (method) => {
			await expectChange(
				() => {
					const data = {
						name: "n",
						serial: "s",
						item: { create: { name: "new", team: { create: NEW } } },
					} as never;
					return method === "create"
						? datrix.create("bolt", data)
						: datrix.upsert("bolt", data, {
								conflictOn: ["serial"],
							} as never);
				},
				{
					...added("n"),
					"item.bolts": "-|1|23|n",
					bolt: "123n",
					team: "0123n",
				},
			);
		},
	);

	it("refuses a link to a missing record", async () => {
		await expectChange(
			() => create("item", { name: "new", team: getMissingId() }),
			FOREIGN_KEY,
		);
	});
});
