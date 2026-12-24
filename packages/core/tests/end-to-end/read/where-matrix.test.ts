/**
 * Every where operator on every field type: the same records on every database.
 *
 * Each case names all records it finds, so a missing one fails as well. The
 * expected lists follow from two rules, not from the output of a database:
 *
 * - A filter finds records without a value only if it asks for null, and a
 *   negative one ($ne, $nin, $notContains) unless it excludes null.
 * - `$not` finds exactly the records its content does not find.
 *
 * A new operator in core has to be added here to every field type.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId, FallbackWhereClause } from "@datrix/core";
import fs from "node:fs/promises";
import { COMPARISON_OPERATORS } from "../../../src/query-builder/where";
import { LOGICAL_OPERATORS } from "../../../src/types/core/constants";
import { getTestEnv, getTestIdType, getTmpDir, setupTables } from "../setup";

const sampleSchema = defineSchema({
	name: "sample",
	fields: {
		name: { type: "string", required: true },
		text: { type: "string" },
		number: { type: "number" },
		flag: { type: "boolean" },
		date: { type: "date" },
		status: { type: "enum", values: ["draft", "live", "old"] },
		data: { type: "json" },
		list: { type: "array", items: { type: "string" } },
		/** Declared here, a generated foreign key cannot be named in a query */
		teamId: { type: getTestIdType() === "uuid" ? "uuid" : "number" },
		team: { type: "relation", kind: "belongsTo", model: "team" },
		badge: {
			type: "relation",
			kind: "hasOne",
			model: "badge",
			foreignKey: "sampleId",
		},
		notes: {
			type: "relation",
			kind: "hasMany",
			model: "note",
			foreignKey: "sampleId",
		},
		tags: { type: "relation", kind: "manyToMany", model: "tag" },
	},
} as const);

const named = { name: { type: "string", required: true } } as const;
const ofSample = {
	...named,
	sample: { type: "relation", kind: "belongsTo", model: "sample" },
} as const;

const schemas = [
	sampleSchema,
	defineSchema({ name: "team", fields: named }),
	defineSchema({ name: "tag", fields: named }),
	defineSchema({ name: "badge", fields: ofSample }),
	defineSchema({ name: "note", fields: ofSample }),
	/** Its name is the value under test, a line refers to each */
	defineSchema({
		name: "word",
		fields: { ...named, text: { type: "string" } },
	}),
	defineSchema({
		name: "line",
		fields: {
			...named,
			word: { type: "relation", kind: "belongsTo", model: "word" },
		},
	}),
	/** One for each sample, with its name, and "lone" without a sample */
	defineSchema({ name: "holder", fields: ofSample }),
];

/** All values set, all values set, values that are easily taken for none, none */
const ALL = ["empty", "none", "one", "two"];
const VALUED = ["empty", "one", "two"];

const D1 = "2024-01-01T10:00:00.000Z";
const D2 = "2025-06-15T12:30:00.000Z";
const EPOCH = "1970-01-01T00:00:00.000Z";

type Operator = (typeof COMPARISON_OPERATORS)[number];
type Ids = Record<string, DatrixId>;
type Case = readonly [
	operator: Operator,
	value: unknown | ((ids: Ids) => unknown),
	expected: readonly string[],
];

const TEXT_ONLY: readonly Operator[] = [
	"$like",
	"$ilike",
	"$startsWith",
	"$endsWith",
	"$istartsWith",
	"$iendsWith",
	"$contains",
	"$notContains",
	"$icontains",
	"$regex",
];
const NUMBER_AND_DATE_ONLY: readonly Operator[] = [
	"$gt",
	"$gte",
	"$lt",
	"$lte",
];
/** Lists of json values are not supported */
const NOT_ON_JSON: readonly Operator[] = ["$in", "$nin"];

const NULL_CASES: readonly Case[] = [
	["$eq", null, ["none"]],
	["$ne", null, VALUED],
	["$null", true, ["none"]],
	["$null", false, VALUED],
	["$notNull", true, VALUED],
	["$notNull", false, ["none"]],
	["$exists", true, VALUED],
	["$exists", false, ["none"]],
];

/** The operators in a list with null: null in the list is a value like others */
const LIST_CASES: readonly Case[] = [
	["$in", [], []],
	["$in", [null], ["none"]],
	["$nin", [], ALL],
	["$nin", [null], VALUED],
];

const FIELDS: Record<
	string,
	{ cases: readonly Case[]; notAllowed: readonly Operator[] }
> = {
	text: {
		notAllowed: NUMBER_AND_DATE_ONLY,
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", "Apple", ["one"]],
			["$eq", "", ["empty"]],
			["$eq", "null", []],
			["$ne", "Apple", ["empty", "none", "two"]],
			["$ne", "", ["none", "one", "two"]],
			["$ne", "other", ALL],
			["$in", ["Apple", "other"], ["one"]],
			["$in", ["Apple", null], ["none", "one"]],
			["$nin", ["Apple", "other"], ["empty", "none", "two"]],
			["$nin", ["Apple", null], ["empty", "two"]],
			["$like", "A%", ["one"]],
			["$like", "a%", []],
			["$like", "%", VALUED],
			["$ilike", "a%", ["one"]],
			["$ilike", "%", VALUED],
			["$startsWith", "App", ["one"]],
			["$startsWith", "app", []],
			["$startsWith", "", VALUED],
			["$endsWith", "ana", ["two"]],
			["$endsWith", "ANA", []],
			["$endsWith", "", VALUED],
			["$istartsWith", "app", ["one"]],
			["$istartsWith", "", VALUED],
			["$iendsWith", "ANA", ["two"]],
			["$iendsWith", "", VALUED],
			["$contains", "an", ["two"]],
			["$contains", "AN", []],
			["$contains", "", VALUED],
			["$notContains", "an", ["empty", "none", "one"]],
			["$notContains", "AN", ALL],
			["$notContains", "", ["none"]],
			["$icontains", "AN", ["two"]],
			["$icontains", "", VALUED],
			["$regex", "^[Ab]", ["one", "two"]],
			["$regex", "^a", []],
			["$regex", /^A/, ["one"]],
			["$regex", /^a/i, ["one"]],
			["$regex", "^.*$", VALUED],
		],
	},
	number: {
		notAllowed: TEXT_ONLY,
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", 1, ["one"]],
			["$eq", 0, ["empty"]],
			["$ne", 1, ["empty", "none", "two"]],
			["$ne", 0, ["none", "one", "two"]],
			["$gt", 1, ["two"]],
			["$gt", -1, VALUED],
			["$gte", 1, ["one", "two"]],
			["$gte", 0, VALUED],
			["$lt", 1, ["empty"]],
			["$lt", 3, VALUED],
			["$lte", 1, ["empty", "one"]],
			["$lte", 0, ["empty"]],
			["$in", [0, 1], ["empty", "one"]],
			["$in", [0, null], ["empty", "none"]],
			["$nin", [0, 1], ["none", "two"]],
			["$nin", [0, null], ["one", "two"]],
		],
	},
	flag: {
		notAllowed: [...TEXT_ONLY, ...NUMBER_AND_DATE_ONLY],
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", true, ["one", "two"]],
			["$eq", false, ["empty"]],
			["$ne", true, ["empty", "none"]],
			["$ne", false, ["none", "one", "two"]],
			["$in", [false], ["empty"]],
			["$in", [true, false], VALUED],
			["$in", [false, null], ["empty", "none"]],
			["$nin", [false], ["none", "one", "two"]],
			["$nin", [true, false], ["none"]],
			["$nin", [false, null], ["one", "two"]],
		],
	},
	date: {
		notAllowed: TEXT_ONLY,
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", new Date(D1), ["one"]],
			["$eq", D1, ["one"]],
			["$eq", new Date(EPOCH), ["empty"]],
			["$ne", new Date(D1), ["empty", "none", "two"]],
			["$ne", new Date(EPOCH), ["none", "one", "two"]],
			["$gt", new Date(D1), ["two"]],
			["$gte", new Date(D1), ["one", "two"]],
			["$gte", new Date(EPOCH), VALUED],
			["$lt", new Date(D1), ["empty"]],
			["$lte", new Date(D1), ["empty", "one"]],
			["$lte", new Date(D2), VALUED],
			["$in", [new Date(D1), new Date(EPOCH)], ["empty", "one"]],
			["$in", [new Date(D1), null], ["none", "one"]],
			["$nin", [new Date(D1), new Date(EPOCH)], ["none", "two"]],
			["$nin", [new Date(D1), null], ["empty", "two"]],
		],
	},
	status: {
		notAllowed: NUMBER_AND_DATE_ONLY,
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", "live", ["two"]],
			["$eq", "old", []],
			["$ne", "live", ["empty", "none", "one"]],
			["$ne", "old", ALL],
			["$in", ["live", "old"], ["two"]],
			["$in", ["live", null], ["none", "two"]],
			["$nin", ["live", "old"], ["empty", "none", "one"]],
			["$nin", ["live", null], ["empty", "one"]],
			["$like", "dr%", ["empty", "one"]],
			["$ilike", "DR%", ["empty", "one"]],
			["$startsWith", "li", ["two"]],
			["$endsWith", "ft", ["empty", "one"]],
			["$istartsWith", "LI", ["two"]],
			["$iendsWith", "FT", ["empty", "one"]],
			["$contains", "iv", ["two"]],
			["$notContains", "iv", ["empty", "none", "one"]],
			["$icontains", "IV", ["two"]],
			["$regex", "^l", ["two"]],
		],
	},
	data: {
		notAllowed: [...TEXT_ONLY, ...NUMBER_AND_DATE_ONLY, ...NOT_ON_JSON],
		cases: [
			...NULL_CASES,
			["$eq", '{"a":1}', ["one"]],
			["$eq", "{}", ["empty"]],
			["$ne", "{}", ["none", "one", "two"]],
			["$eq", '{"z":1}', []],
			["$ne", '{"z":1}', ALL],
			["$ne", '{"a":1}', ["empty", "none", "two"]],
		],
	},
	list: {
		notAllowed: [...TEXT_ONLY, ...NUMBER_AND_DATE_ONLY, ...NOT_ON_JSON],
		cases: [
			...NULL_CASES,
			["$eq", '["x"]', ["one"]],
			["$eq", "[]", ["empty"]],
			["$ne", '["x"]', ["empty", "none", "two"]],
		],
	},
	teamId: {
		notAllowed: [...TEXT_ONLY, ...NUMBER_AND_DATE_ONLY],
		cases: [
			...NULL_CASES,
			...LIST_CASES,
			["$eq", (ids: Ids) => ids["red"], ["empty", "one"]],
			["$ne", (ids: Ids) => ids["red"], ["none", "two"]],
			["$in", (ids: Ids) => [ids["red"]], ["empty", "one"]],
			["$in", (ids: Ids) => [ids["red"], null], ["empty", "none", "one"]],
			["$nin", (ids: Ids) => [ids["red"]], ["none", "two"]],
			["$nin", (ids: Ids) => [ids["red"], null], ["two"]],
		],
	},
	/** Required: no null handling, and the same results */
	name: {
		notAllowed: NUMBER_AND_DATE_ONLY,
		cases: [
			["$eq", "one", ["one"]],
			["$eq", null, []],
			["$ne", "one", ["empty", "none", "two"]],
			["$ne", null, ALL],
			["$in", ["one", null], ["one"]],
			["$in", [null], []],
			["$nin", ["one"], ["empty", "none", "two"]],
			["$nin", ["one", null], ["empty", "none", "two"]],
			["$nin", [null], ALL],
			["$like", "%o%", ["none", "one", "two"]],
			["$ilike", "O%", ["one"]],
			["$startsWith", "o", ["one"]],
			["$endsWith", "e", ["none", "one"]],
			["$istartsWith", "O", ["one"]],
			["$iendsWith", "E", ["none", "one"]],
			["$contains", "w", ["two"]],
			["$notContains", "o", ["empty"]],
			["$icontains", "W", ["two"]],
			["$regex", "e$", ["none", "one"]],
			["$exists", true, ALL],
			["$null", true, []],
			["$notNull", true, ALL],
		],
	},
};

type WhereCase = readonly [
	title: string,
	where: (ids: Ids) => object,
	expected: readonly string[],
];

const COMBINATIONS: readonly WhereCase[] = [
	["short form", () => ({ number: 0 }), ["empty"]],
	["short form of false", () => ({ flag: false }), ["empty"]],
	["short form of null", () => ({ number: null }), ["none"]],
	["no condition", () => ({}), ALL],
	["two fields", () => ({ flag: true, number: { $ne: 1 } }), ["two"]],
	[
		"two operators on a field",
		() => ({ number: { $ne: 1, $notNull: true } }),
		["empty", "two"],
	],
	[
		"two negative operators on a field",
		() => ({ text: { $ne: "Apple", $notContains: "an" } }),
		["empty", "none"],
	],
	[
		"two patterns next to $and",
		() => ({
			text: { $startsWith: "b", $endsWith: "x" },
			$and: [{ flag: true }],
		}),
		[],
	],
	["$and", () => ({ $and: [{ flag: true }, { number: { $gt: 1 } }] }), ["two"]],
	[
		"$and of negatives",
		() => ({ $and: [{ number: { $ne: 1 } }, { text: { $ne: "banana" } }] }),
		["empty", "none"],
	],
	[
		"$or",
		() => ({ $or: [{ number: 1 }, { text: { $null: true } }] }),
		["none", "one"],
	],
	[
		"$or of negatives",
		() => ({ $or: [{ number: { $ne: 1 } }, { flag: true }] }),
		ALL,
	],
	[
		"$or next to a field",
		() => ({ flag: { $ne: false }, $or: [{ number: 1 }, { number: null }] }),
		["none", "one"],
	],
	[
		"$not of two fields",
		() => ({ $not: { flag: true, number: 1 } }),
		["empty", "none", "two"],
	],
	[
		"$not of two operators",
		() => ({ $not: { number: { $gte: 1, $lt: 2 } } }),
		["empty", "none", "two"],
	],
	[
		"$not of $and",
		() => ({ $not: { $and: [{ flag: true }, { number: { $gt: 1 } }] } }),
		["empty", "none", "one"],
	],
	[
		"$not of $or",
		() => ({ $not: { $or: [{ number: 1 }, { text: "" }] } }),
		["none", "two"],
	],
	[
		"$not of $or with a negative",
		() => ({ $not: { $or: [{ number: { $nin: [0, 1] } }, { flag: true }] } }),
		["empty"],
	],
	[
		"$not twice",
		() => ({ $not: { $not: { number: { $gt: 0 } } } }),
		["one", "two"],
	],
	[
		"$not twice around a negative",
		() => ({ $not: { $not: { number: { $ne: 1 } } } }),
		["empty", "none", "two"],
	],
	[
		"$not in $not of $and",
		() => ({
			$not: { $and: [{ $not: { number: 1 } }, { $not: { text: "" } }] },
		}),
		["empty", "one"],
	],
	[
		"$not in $or",
		() => ({ $or: [{ $not: { number: { $gte: 0 } } }, { status: "live" }] }),
		["none", "two"],
	],
	[
		"$not next to a field and $and",
		() => ({
			$not: { text: "Apple" },
			status: { $ne: "live" },
			$and: [{ number: { $ne: 5 } }],
		}),
		["empty", "none"],
	],
	["$not of no condition", () => ({ $not: {} }), []],
	[
		"$not of a relation and a field",
		(ids) => ({ $not: { team: ids["red"], number: 1 } }),
		["empty", "none", "two"],
	],
];

/** Records without a related one: none and two have no badge, notes or tags */
const RELATIONS: readonly WhereCase[] = [
	// belongsTo and hasOne: the relation itself is missing
	["belongsTo, id null", () => ({ team: { id: null } }), ["none"]],
	["belongsTo, id $eq null", () => ({ team: { id: { $eq: null } } }), ["none"]],
	["belongsTo, id $null", () => ({ team: { id: { $null: true } } }), ["none"]],
	["belongsTo, id $ne null", () => ({ team: { id: { $ne: null } } }), VALUED],
	[
		"belongsTo, id $notNull",
		() => ({ team: { id: { $notNull: true } } }),
		VALUED,
	],
	["hasOne, id null", () => ({ badge: { id: null } }), ["none", "two"]],
	[
		"hasOne, id $null",
		() => ({ badge: { id: { $null: true } } }),
		["none", "two"],
	],
	[
		"hasOne, id $ne null",
		() => ({ badge: { id: { $ne: null } } }),
		["empty", "one"],
	],
	// hasMany and manyToMany ask for one of the records, and each has an id
	["hasMany, id null", () => ({ notes: { id: null } }), []],
	[
		"hasMany, id $ne null",
		() => ({ notes: { id: { $ne: null } } }),
		["empty", "one"],
	],
	["manyToMany, id null", () => ({ tags: { id: null } }), []],
	[
		"manyToMany, id $ne null",
		() => ({ tags: { id: { $ne: null } } }),
		["empty", "one"],
	],
	// Next to another condition there has to be a record
	[
		"belongsTo, id null and a name",
		() => ({ team: { id: null, name: "red" } }),
		[],
	],
	// Any other condition on the id needs a related record
	["belongsTo, id", (ids) => ({ team: { id: ids["red"] } }), ["empty", "one"]],
	[
		"belongsTo, id $ne",
		(ids) => ({ team: { id: { $ne: ids["red"] } } }),
		["two"],
	],
	[
		"belongsTo, id $in",
		(ids) => ({ team: { id: { $in: [ids["red"], null] } } }),
		["empty", "one"],
	],
	[
		"belongsTo, id $nin",
		(ids) => ({ team: { id: { $nin: [ids["red"]] } } }),
		["two"],
	],
	[
		"belongsTo, id $nin with null",
		(ids) => ({ team: { id: { $nin: [ids["red"], null] } } }),
		["two"],
	],
	[
		"belongsTo, id $nin of nothing",
		() => ({ team: { id: { $nin: [] } } }),
		VALUED,
	],
	[
		"belongsTo, id in $not",
		(ids) => ({ team: { $not: { id: ids["red"] } } }),
		["two"],
	],
	[
		"belongsTo, id and foreign key",
		(ids) => ({ team: ids["red"], teamId: { $ne: ids["blue"] } }),
		["empty", "one"],
	],
	[
		"belongsTo, foreign key and another id",
		(ids) => ({ teamId: { $ne: ids["red"] }, team: ids["red"] }),
		[],
	],
	[
		"belongsTo, id, foreign key and $and",
		(ids) => ({
			$and: [{ name: { $ne: "one" } }],
			team: ids["red"],
			teamId: ids["red"],
		}),
		["empty"],
	],
	[
		"belongsTo, null check and foreign key",
		(ids) => ({ teamId: { $ne: ids["red"] }, team: { $notNull: true } }),
		["two"],
	],
	["belongsTo, name $ne", () => ({ team: { name: { $ne: "red" } } }), ["two"]],
	[
		"hasOne, id $ne",
		(ids) => ({ badge: { id: { $ne: ids["badge one"] } } }),
		["empty"],
	],
	[
		"hasOne, id $nin",
		(ids) => ({ badge: { id: { $nin: [ids["badge one"]] } } }),
		["empty"],
	],
	[
		"hasMany, id $ne",
		(ids) => ({ notes: { id: { $ne: ids["note one"] } } }),
		["empty"],
	],
	[
		"manyToMany, id $ne",
		(ids) => ({ tags: { id: { $ne: ids["x"] } } }),
		["one"],
	],
];

/** Texts that differ only in case, accents or a space at the end */
const WORDS = ["ANN", "Ann", "Ann ", "Anna", "ann", "Änn", "änn"];

const WORD_CASES: readonly (readonly [Operator, unknown, readonly string[]])[] =
	[
		["$eq", "Ann", ["Ann"]],
		["$eq", "ann", ["ann"]],
		["$eq", "Änn", ["Änn"]],
		["$eq", "Ann ", ["Ann "]],
		["$eq", "aNN", []],
		["$ne", "Ann", ["ANN", "Ann ", "Anna", "ann", "Änn", "änn"]],
		["$ne", "aNN", WORDS],
		["$in", ["Ann", "änn", "ANNA"], ["Ann", "änn"]],
		["$nin", ["Ann", "änn"], ["ANN", "Ann ", "Anna", "ann", "Änn"]],
		["$like", "ann", ["ann"]],
		["$like", "_nn", ["Ann", "ann", "Änn", "änn"]],
		["$like", "Ä%", ["Änn"]],
		["$ilike", "ann", ["ANN", "Ann", "ann"]],
		["$ilike", "ÄNN", ["Änn", "änn"]],
		["$startsWith", "An", ["Ann", "Ann ", "Anna"]],
		["$startsWith", "Än", ["Änn"]],
		["$endsWith", "nn", ["Ann", "ann", "Änn", "änn"]],
		["$endsWith", "Änn", ["Änn"]],
		["$istartsWith", "an", ["ANN", "Ann", "Ann ", "Anna", "ann"]],
		["$istartsWith", "ÄN", ["Änn", "änn"]],
		["$iendsWith", "NN", ["ANN", "Ann", "ann", "Änn", "änn"]],
		["$iendsWith", "ÄNN", ["Änn", "änn"]],
		["$contains", "Ann", ["Ann", "Ann ", "Anna"]],
		["$contains", "än", ["änn"]],
		["$notContains", "Ann", ["ANN", "ann", "Änn", "änn"]],
		["$icontains", "ANN", ["ANN", "Ann", "Ann ", "Anna", "ann"]],
		["$icontains", "Än", ["Änn", "änn"]],
		["$regex", "^ann", ["ann"]],
		["$regex", /^Änn/, ["Änn"]],
		["$regex", /^ann$/i, ["ANN", "Ann", "ann"]],
		["$regex", /^ÄNN/i, ["Änn", "änn"]],
	];

describe("Where operators on every field type", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("where_matrix");
	const ids: Ids = {};

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);

		const add = async (model: string, key: string, data: object) => {
			ids[key] = (await datrix.create(model, data as never)).id;
		};
		for (const name of ["red", "blue"]) await add("team", name, { name });
		for (const name of ["x", "y"]) await add("tag", name, { name });
		await add("sample", "one", {
			name: "one",
			text: "Apple",
			number: 1,
			flag: true,
			date: new Date(D1),
			status: "draft",
			data: { a: 1 },
			list: ["x"],
			team: ids["red"],
			tags: [ids["x"], ids["y"]],
		});
		await add("sample", "two", {
			name: "two",
			text: "banana",
			number: 2,
			flag: true,
			date: new Date(D2),
			status: "live",
			data: [1, 2],
			list: ["x", "y"],
			team: ids["blue"],
		});
		await add("sample", "empty", {
			name: "empty",
			text: "",
			number: 0,
			flag: false,
			date: new Date(EPOCH),
			status: "draft",
			data: {},
			list: [],
			team: ids["red"],
			tags: [ids["x"]],
		});
		await add("sample", "none", { name: "none" });
		for (const name of ["one", "empty"]) {
			for (const model of ["badge", "note"]) {
				await add(model, `${model} ${name}`, { name, sample: ids[name] });
			}
		}
		for (const name of ALL) {
			await add("holder", `holder ${name}`, { name, sample: ids[name] });
		}
		await add("holder", "lone", { name: "lone" });
		for (const name of WORDS) {
			await add("word", `word ${name}`, { name, text: name });
			await add("line", `line ${name}`, { name, word: ids[`word ${name}`] });
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const names = async (where: object, model = "sample") =>
		(await datrix.findMany(model, { where: where as FallbackWhereClause }))
			.map((record) => record["name"] as string)
			.sort();

	const others = (expected: readonly string[], all: readonly string[]) =>
		all.filter((name) => !expected.includes(name));

	/** The filter as it is, inside `$not`, and both below a relation */
	const check = async (where: object, expected: readonly string[]) => {
		const rest = others(expected, ALL);
		const all = [...ALL, "lone"].sort();
		expect(await names(where)).toEqual(expected);
		expect(await names({ $not: where }), "$not").toEqual(rest);
		expect(await names({ $not: { $not: where } }), "$not twice").toEqual(
			expected,
		);
		expect(await datrix.count("sample", where as never)).toBe(expected.length);

		const below = { sample: where };
		// { sample: {} } and { sample: { id } } have their own meaning
		if (Object.keys(where).length === 0) return;
		expect(await names(below, "holder"), "relation").toEqual(expected);
		expect(await names({ $not: below }, "holder"), "$not relation").toEqual(
			others(expected, all),
		);
		expect(
			await names({ sample: { $not: where } }, "holder"),
			"relation $not",
		).toEqual(rest);
	};

	describe.each(Object.entries(FIELDS))(
		"%s",
		(field, { cases, notAllowed }) => {
			it("has cases for every operator of core", () => {
				const operators = new Set(cases.map(([operator]) => operator));
				expect([...operators, ...notAllowed].sort()).toEqual(
					[...COMPARISON_OPERATORS].sort(),
				);
			});

			it.each(cases)("%s %j finds %j", async (operator, value, expected) => {
				const operand = typeof value === "function" ? value(ids) : value;
				await check({ [field]: { [operator]: operand } }, expected);
			});
		},
	);

	describe("combinations", () => {
		it("cover every logical operator of core", () => {
			const text = JSON.stringify(COMBINATIONS.map(([, where]) => where(ids)));
			for (const operator of LOGICAL_OPERATORS) {
				expect(text).toContain(`"${operator}"`);
			}
		});

		it.each(COMBINATIONS)("%s", async (_title, where, expected) => {
			await check(where(ids), expected);
		});
	});

	describe("relations", () => {
		it.each(RELATIONS)("%s", async (_title, where, expected) => {
			await check(where(ids), expected);
		});
	});

	describe("case, accents and spaces at the end", () => {
		it("has cases for every operator on text", () => {
			const operators = new Set(WORD_CASES.map(([operator]) => operator));
			expect([...operators].sort()).toEqual(
				[...TEXT_ONLY, "$eq", "$ne", "$in", "$nin"].sort(),
			);
		});

		// Required and optional fields take different paths
		it.each(WORD_CASES)("%s %j finds %j", async (operator, value, expected) => {
			for (const field of ["name", "text"]) {
				const where = { [field]: { [operator]: value } };
				expect(await names(where, "word")).toEqual(expected);
				expect(await names({ $not: where }, "word"), "$not").toEqual(
					others(expected, WORDS),
				);
				expect(await names({ word: where }, "line"), "relation").toEqual(
					expected,
				);
			}
		});

		it("groups by the exact value", async () => {
			const groups = await datrix.countMany("word", {
				groupBy: ["text"],
			} as never);
			expect(groups).toHaveLength(WORDS.length);
		});
	});

	it("applies to update and delete", async () => {
		const add = (name: string, number?: number) =>
			datrix.create("sample", {
				name,
				text: "tmp",
				...(number && { number }),
			} as never);
		await add("tmp1", 1);
		await add("tmp2", 2);
		await add("tmp3");
		await datrix.updateMany(
			"sample",
			{ text: "tmp", number: { $ne: 1 } } as never,
			{ text: "changed" } as never,
		);
		expect(await names({ text: "changed" })).toEqual(["tmp2", "tmp3"]);
		await datrix.deleteMany("sample", {
			$not: { number: { $gte: 0 } },
			text: "changed",
		} as never);
		expect(await names({ text: { $in: ["tmp", "changed"] } })).toEqual([
			"tmp1",
			"tmp2",
		]);
		await datrix.deleteMany("sample", {
			text: { $in: ["tmp", "changed"] },
		} as never);
		expect(await names({})).toEqual(ALL);
	});
});
