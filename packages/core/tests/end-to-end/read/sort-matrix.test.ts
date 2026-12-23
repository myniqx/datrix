/**
 * Sorting on every field type: the same order on every database.
 *
 * The expected lists follow from three rules, not from the output of a
 * database:
 *
 * - No value counts as the lowest value, unless `nulls` says otherwise.
 * - Records with equal values are in the order of their ids, in the direction
 *   of the last field.
 * - So "desc" is exactly the reverse of "asc".
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, FallbackOrderByItem } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const values = {
	number: { type: "number" },
	price: { type: "number", precision: 10, scale: 2 },
	flag: { type: "boolean" },
	date: { type: "date" },
	/** Not declared in the order of the alphabet */
	status: { type: "enum", values: ["old", "live", "draft"] },
	text: { type: "string" },
} as const;

const itemSchema = defineSchema({
	name: "item",
	fields: {
		name: { type: "string", required: true },
		...values,
		rank: { type: "number", required: true },
		data: { type: "json" },
		list: { type: "array", items: { type: "string" } },
		box: { type: "relation", kind: "belongsTo", model: "box" },
	},
	indexes: [
		{ fields: ["number"] },
		{ fields: ["status"] },
		{ fields: ["rank"] },
		{ fields: ["flag", "number"] },
	],
} as const);

const boxSchema = defineSchema({
	name: "box",
	fields: {
		name: { type: "string", required: true },
		items: {
			type: "relation",
			kind: "hasMany",
			model: "item",
			foreignKey: "boxId",
		},
		marked: { type: "relation", kind: "manyToMany", model: "item" },
	},
} as const);

const EPOCH = "1970-01-01T00:00:00.000Z";

type Values = { readonly [K in keyof typeof values]: unknown };

const row = (
	number: number,
	price: number,
	flag: boolean,
	date: string,
	status: string,
	text: string,
): Values => ({ number, price, flag, date: new Date(date), status, text });

const D2024 = "2024-05-01T10:00:00.000Z";

/** In the order of their ids. b and d are equal, c and f have no values. */
const ITEMS: Readonly<Record<string, Partial<Values>>> = {
	a: row(10, 9.5, true, "2025-05-01T10:00:00.001Z", "live", "b"),
	b: row(9, 10.25, false, D2024, "draft", "a"),
	c: {},
	d: row(9, 10.25, false, D2024, "draft", "a"),
	e: row(-1, 100, true, "1969-12-31T00:00:00.000Z", "old", "c"),
	f: {},
	g: row(0, 0, false, EPOCH, "draft", ""),
};
const EMPTY = ["c", "f"];

/** The records with a value, ascending */
const ORDER: Readonly<Record<keyof typeof values, readonly string[]>> = {
	number: ["e", "g", "b", "d", "a"],
	price: ["g", "a", "b", "d", "e"],
	flag: ["b", "d", "g", "a", "e"],
	date: ["e", "g", "b", "d", "a"],
	status: ["b", "d", "g", "a", "e"],
	text: ["g", "b", "d", "a", "e"],
};

const reversed = (names: readonly string[]) => [...names].reverse();

const FIELD_CASES = Object.entries(ORDER).flatMap(([field, filled]) => {
	const up = { field, direction: "asc" } as const;
	const down = { field, direction: "desc" } as const;
	const falling = reversed(filled);
	const emptyFalling = reversed(EMPTY);
	return [
		[up, [...EMPTY, ...filled]],
		[{ ...up, nulls: "first" }, [...EMPTY, ...filled]],
		[{ ...up, nulls: "last" }, [...filled, ...EMPTY]],
		[down, [...falling, ...emptyFalling]],
		[{ ...down, nulls: "last" }, [...falling, ...emptyFalling]],
		[{ ...down, nulls: "first" }, [...emptyFalling, ...falling]],
	] as const;
});

const ALL = Object.keys(ITEMS);

const CASES: readonly (readonly [
	orderBy: readonly FallbackOrderByItem[],
	expected: readonly string[],
])[] = [
	...FIELD_CASES.map(([item, expected]) => [[item], expected] as const),
	// Several fields
	[
		[
			{ field: "flag", direction: "asc" },
			{ field: "number", direction: "desc" },
		],
		["f", "c", "d", "b", "g", "a", "e"],
	],
	[
		[
			{ field: "flag", direction: "desc", nulls: "first" },
			{ field: "number", direction: "asc", nulls: "last" },
		],
		["c", "f", "e", "a", "g", "b", "d"],
	],
	[
		[
			{ field: "status", direction: "asc", nulls: "last" },
			{ field: "price", direction: "desc" },
		],
		["d", "b", "g", "a", "e", "f", "c"],
	],
	// Never without a value
	[[{ field: "rank", direction: "asc" }], ["b", "d", "f", "a", "c", "e", "g"]],
	[
		[{ field: "rank", direction: "asc", nulls: "last" }],
		["b", "d", "f", "a", "c", "e", "g"],
	],
	[
		[{ field: "rank", direction: "desc", nulls: "first" }],
		["g", "e", "c", "a", "f", "d", "b"],
	],
	[[{ field: "id", direction: "asc" }], ALL],
	[[{ field: "id", direction: "desc", nulls: "first" }], reversed(ALL)],
	[[{ field: "createdAt", direction: "asc" }], ALL],
];

const title = (orderBy: readonly FallbackOrderByItem[]): string =>
	orderBy
		.map(({ field, direction, nulls }) =>
			[field, direction, ...(nulls ? [`nulls ${nulls}`] : [])].join(" "),
		)
		.join(", ");

const names = (records: unknown): string[] =>
	(records as { name: string }[]).map((record) => record.name);

describe("orderBy matrix", () => {
	const tmpDir = getTmpDir("sort_matrix");
	let datrix: Datrix;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [itemSchema, boxSchema],
		}))();
		await setupTables(datrix);

		// The second box has the same records linked in another order
		const [first, second] = [
			await datrix.create("box", { name: "first" }),
			await datrix.create("box", { name: "second" }),
		];
		const ids = new Map<string, unknown>();
		for (const [i, name] of ALL.entries()) {
			const item = await datrix.create("item", {
				name,
				...ITEMS[name],
				rank: i % 2 === 0 ? 2 : 1,
				box: first.id,
			});
			ids.set(name, item.id);
		}
		for (const name of ["d", "g", "a", "f", "c", "b", "e"]) {
			await datrix.update("box", second.id, {
				marked: { connect: [ids.get(name)] },
			} as never);
		}
		await datrix.update("box", first.id, {
			marked: { connect: [ids.get("e"), ids.get("b")] },
		} as never);
		// Databases store a changed record in another place
		await datrix.update("item", ids.get("b") as never, { list: ["changed"] });
	});

	afterAll(async () => {
		await datrix?.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	describe.each(CASES.map((c) => [title(c[0]), ...c] as const))(
		"%s",
		(_, orderBy, expected) => {
			it("findMany", async () => {
				expect(names(await datrix.findMany("item", { orderBy }))).toEqual(
					expected,
				);
			});

			it("findMany in pages", async () => {
				const pages: string[] = [];
				for (let offset = 0; offset < ALL.length; offset += 2) {
					const page = await datrix.findMany("item", {
						orderBy,
						offset,
						limit: 2,
						select: ["name"],
					});
					pages.push(...names(page));
				}
				expect(pages).toEqual(expected);
			});

			it("populate", async () => {
				const boxes = await datrix.findMany("box", {
					orderBy: ["id"],
					populate: { items: { orderBy }, marked: { orderBy } },
				});
				expect(boxes.map((box) => names(box["items"]))).toEqual([expected, []]);
				expect(boxes.map((box) => names(box["marked"]))).toEqual([
					expected.filter((name) => name === "e" || name === "b"),
					expected,
				]);
			});

			it("populate with limit and offset", async () => {
				const window = { orderBy, limit: 3, offset: 2 };
				const boxes = await datrix.findMany("box", {
					orderBy: ["id"],
					populate: { items: window, marked: window },
				});
				const page = expected.slice(2, 5);
				expect(boxes.map((box) => names(box["items"]))).toEqual([page, []]);
				expect(boxes.map((box) => names(box["marked"]))).toEqual([[], page]);
			});

			it("nested populate", async () => {
				const item = await datrix.findOne(
					"item",
					{ name: "a" },
					{
						populate: {
							box: {
								populate: {
									items: { orderBy, limit: 4, populate: { box: true } },
								},
							},
						},
					},
				);
				const box = item!["box"] as { items: unknown };
				expect(names(box.items)).toEqual(expected.slice(0, 4));
			});
		},
	);

	it("sorts the rows of distinct and groupBy, and limits them", async () => {
		const status = async (options: object) =>
			(await datrix.findMany("item", options)).map((row) => row["status"]);
		const select = ["status"];
		for (const grouping of [{ distinct: true }, { groupBy: ["status"] }]) {
			const options = { select, ...grouping };
			expect(await status({ ...options, orderBy: ["status"] })).toEqual([
				null,
				"draft",
				"live",
				"old",
			]);
			expect(
				await status({
					...options,
					orderBy: [{ field: "status", direction: "asc", nulls: "last" }],
					offset: 1,
					limit: 3,
				}),
			).toEqual(["live", "old", null]);
		}

		// Rows with an equal flag follow the other field
		const pairs = { select: ["flag", "number"], orderBy: ["flag"] };
		for (const grouping of [
			{ distinct: true },
			{ groupBy: ["flag", "number"] },
		]) {
			const rows = await datrix.findMany("item", { ...pairs, ...grouping });
			expect(rows.map((row) => [row["flag"], row["number"]])).toEqual([
				[null, null],
				[false, 0],
				[false, 9],
				[true, -1],
				[true, 10],
			]);
		}
	});

	it.each(["data", "list"])("refuses to sort by %s", async (field) => {
		const refused = { message: expect.stringContaining("single value") };
		await expect(
			datrix.findMany("item", { orderBy: [field] }),
		).rejects.toMatchObject(refused);
		await expect(
			datrix.findMany("box", { populate: { items: { orderBy: [field] } } }),
		).rejects.toMatchObject(refused);
	});
});
