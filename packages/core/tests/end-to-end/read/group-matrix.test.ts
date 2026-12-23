/**
 * distinct, groupBy, having and countMany over every type of field that can be
 * grouped: the same groups on every database. Records without a value are a
 * group of their own, and `having` follows the rules of `where`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const schemas = [
	defineSchema({
		name: "sale",
		fields: {
			city: { type: "string", maxLength: 50 },
			size: { type: "number" },
			paid: { type: "boolean" },
			day: { type: "date" },
			level: { type: "enum", values: ["low", "high"] },
			shop: { type: "relation", kind: "belongsTo", model: "shop" },
		},
	}),
	defineSchema({
		name: "shop",
		fields: { name: { type: "string", required: true } },
	}),
];

type Row = Record<string, unknown>;
const D1 = new Date("2024-01-01T10:00:00.000Z");
const D2 = new Date("2024-02-01T10:00:00.000Z");

const SALES: readonly Row[] = [
	{ city: "Rome", size: 1.5, paid: true, day: D1, level: "low" },
	{ city: "Rome", size: 1.5, paid: true, day: D1, level: "low" },
	{ city: "rome", size: 2, paid: false, day: D2, level: "high" },
	{ city: "Oslo", size: 0, paid: false, day: D2, level: "low" },
	{ city: "", size: 2, paid: true, day: D1, level: "high" },
	{ city: null, size: null, paid: null, day: null, level: null },
	{ city: null, size: null, paid: null, day: null, level: null },
];

/** Groups with their number of records, for every field */
const GROUPS: Readonly<
	Record<string, readonly [value: unknown, count: number][]>
> = {
	city: [
		["Rome", 2],
		["rome", 1],
		["Oslo", 1],
		["", 1],
		[null, 2],
	],
	size: [
		[1.5, 2],
		[2, 2],
		[0, 1],
		[null, 2],
	],
	paid: [
		[true, 3],
		[false, 2],
		[null, 2],
	],
	day: [
		[D1, 3],
		[D2, 2],
		[null, 2],
	],
	level: [
		["low", 3],
		["high", 2],
		[null, 2],
	],
};

const HAVING: readonly (readonly [
	title: string,
	field: string,
	having: Row,
	expected: readonly unknown[],
])[] = [
	["a value", "city", { city: "Rome" }, ["Rome"]],
	[
		"$ne, also without a value",
		"city",
		{ city: { $ne: "Rome" } },
		["rome", "Oslo", "", null],
	],
	[
		"$in with a null",
		"city",
		{ city: { $in: ["Oslo", null] } },
		["Oslo", null],
	],
	[
		"$nin with a null",
		"city",
		{ city: { $nin: ["Oslo", null] } },
		["Rome", "rome", ""],
	],
	["$null", "level", { level: { $null: true } }, [null]],
	["$notNull", "level", { level: { $notNull: true } }, ["low", "high"]],
	["$startsWith", "city", { city: { $startsWith: "R" } }, ["Rome"]],
	["$icontains", "city", { city: { $icontains: "ROM" } }, ["Rome", "rome"]],
	["a range", "size", { size: { $gte: 0, $lt: 2 } }, [1.5, 0]],
	["a date", "day", { day: { $gt: D1 } }, [D2]],
	["false", "paid", { paid: false }, [false]],
	["$or", "city", { $or: [{ city: "Oslo" }, { city: "" }] }, ["Oslo", ""]],
	[
		"$and",
		"size",
		{ $and: [{ size: { $gt: 0 } }, { size: { $lt: 2 } }] },
		[1.5],
	],
	["$not", "city", { $not: { city: "Rome" } }, ["rome", "Oslo", "", null]],
	[
		"$or in $not",
		"level",
		{ $not: { $or: [{ level: "low" }, { level: null }] } },
		["high"],
	],
	["nothing that fits", "city", { city: "Paris" }, []],
];

/** Order of groups is not defined, so both sides are sorted by their text */
const sorted = (rows: readonly unknown[]) =>
	[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

describe("Groups", () => {
	const tmpDir = getTmpDir("group_matrix");
	let datrix: Datrix;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
		const shop = await datrix.create("shop", { name: "a" });
		for (const [index, sale] of SALES.entries()) {
			await datrix.create("sale", {
				...sale,
				...(index < 3 && { shop: shop.id }),
			});
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	/** Rows without the id some databases could add */
	const find = async (options: Row): Promise<Row[]> =>
		(await datrix.findMany("sale", options as never)) as Row[];

	describe.each(Object.entries(GROUPS))("of %s", (field, groups) => {
		const values = groups.map(([value]) => ({ [field]: value }));

		it("groupBy and distinct find every value once", async () => {
			expect(sorted(await find({ select: [field], groupBy: [field] }))).toEqual(
				sorted(values),
			);
			expect(sorted(await find({ select: [field], distinct: true }))).toEqual(
				sorted(values),
			);
		});

		it("countMany counts their records", async () => {
			expect(
				sorted(await datrix.countMany("sale", { groupBy: [field] } as never)),
			).toEqual(
				sorted(groups.map(([value, count]) => ({ [field]: value, count }))),
			);
		});
	});

	it.each(HAVING)("having %s", async (_, field, having, expected) => {
		const values = (rows: readonly unknown[]) =>
			sorted((rows as Row[]).map((row) => row[field]));
		expect(
			values(await find({ select: [field], groupBy: [field], having })),
		).toEqual(sorted(expected));
		const counted = await datrix.countMany("sale", {
			groupBy: [field],
			having,
		} as never);
		expect(values(counted)).toEqual(sorted(expected));
	});

	it("groups by two fields after a filter", async () => {
		expect(
			sorted(
				await datrix.countMany("sale", {
					groupBy: ["level", "paid"],
					where: { city: { $notNull: true } },
				} as never),
			),
		).toEqual(
			sorted([
				{ level: "low", paid: true, count: 2 },
				{ level: "high", paid: false, count: 1 },
				{ level: "low", paid: false, count: 1 },
				{ level: "high", paid: true, count: 1 },
			]),
		);
	});

	it("filters on a related record before grouping", async () => {
		expect(
			sorted(
				await datrix.countMany("sale", {
					groupBy: ["city"],
					where: { shop: { name: "a" } },
				} as never),
			),
		).toEqual(
			sorted([
				{ city: "Rome", count: 2 },
				{ city: "rome", count: 1 },
			]),
		);
	});

	it("orders and limits groups", async () => {
		expect(
			await find({
				select: ["size"],
				groupBy: ["size"],
				orderBy: { size: "desc" },
				limit: 2,
				offset: 1,
			}),
		).toEqual([{ size: 1.5 }, { size: 0 }]);
		expect(
			await find({
				select: ["size"],
				distinct: true,
				orderBy: { size: "asc" },
				limit: 2,
			}),
		).toEqual([{ size: null }, { size: 0 }]);
	});

	it.each<[string, Row]>([
		[
			"a selected field without a group",
			{ select: ["city", "size"], groupBy: ["city"] },
		],
		["groupBy without select", { groupBy: ["city"] }],
		["having without groupBy", { select: ["city"], having: { city: "Rome" } }],
		["groupBy of a relation", { select: ["shop"], groupBy: ["shop"] }],
		[
			"orderBy of a field without a group",
			{ select: ["city"], groupBy: ["city"], orderBy: { size: "asc" } },
		],
		[
			"having of a field without a group",
			{
				select: ["city"],
				groupBy: ["city"],
				having: { $or: [{ city: "Rome" }, { size: 2 }] },
			},
		],
		[
			"orderBy of a field that distinct does not select",
			{ select: ["city"], distinct: true, orderBy: { size: "asc" } },
		],
	])("refuses %s", async (_, options) => {
		await expect(find(options)).rejects.toThrow();
	});
});
