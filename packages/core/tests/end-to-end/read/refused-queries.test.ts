/**
 * Queries that are refused before they reach a database, with the same error
 * on every one of them, and without changing anything.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const schemas = [
	defineSchema({
		name: "author",
		fields: { name: { type: "string", required: true } },
	}),
	defineSchema({
		name: "book",
		fields: {
			title: { type: "string", required: true },
			pages: { type: "number" },
			author: { type: "relation", kind: "belongsTo", model: "author" },
		},
	}),
	defineSchema({
		name: "bridge",
		fields: {
			constructor: { type: "string", required: true },
			year: { type: "number" },
			toString: { type: "string" },
		},
	}),
];

/** As a request body has it: `{ __proto__: … }` in code would set the prototype */
const PROTO = JSON.parse('{ "__proto__": 1 }') as Record<string, unknown>;

describe("Refused queries", () => {
	const tmpDir = getTmpDir("refused_queries");
	let datrix: Datrix;
	let id: DatrixId;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
		const author = await datrix.create("author", { name: "Ada" });
		({ id } = await datrix.create("book", {
			title: "A",
			pages: 5,
			author: author.id,
		}));
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	type Run = (...args: unknown[]) => Promise<unknown>;

	it.each<[string, string, unknown[], RegExp]>([
		["a model that does not exist", "findMany", ["nope"], /nope/],
		[
			"a relation in select",
			"findMany",
			["book", { select: ["author"] }],
			/author/,
		],
		[
			"an unknown field in select",
			"findMany",
			["book", { select: ["nope"] }],
			/nope/,
		],
		[
			"an unknown field in where",
			"findMany",
			["book", { where: { nope: 1 } }],
			/nope/,
		],
		[
			"an unknown operator",
			"findMany",
			["book", { where: { pages: { $near: 1 } } }],
			/pages/,
		],
		[
			"a list operator without a list",
			"findMany",
			["book", { where: { pages: { $in: 5 } } }],
			/array/i,
		],
		[
			"an unknown field of a related record",
			"count",
			["book", { author: { nope: 1 } }],
			/nope/,
		],
		[
			"populate of a field",
			"findMany",
			["book", { populate: { title: true } }],
			/title/,
		],
		[
			"populate of an unknown relation",
			"findMany",
			["book", { populate: ["nope"] }],
			/nope/,
		],
		[
			"order by an unknown field",
			"findMany",
			["book", { orderBy: { nope: "asc" } }],
			/nope/,
		],
		["a negative limit", "findMany", ["book", { limit: -1 }], /limit/i],
		["a negative offset", "findMany", ["book", { offset: -1 }], /offset/i],
		[
			"groupBy of an unknown field",
			"countMany",
			["book", { groupBy: ["nope"] }],
			/nope/,
		],
		[
			"an unknown field in data",
			"create",
			["book", { title: "B", nope: 1 }],
			/nope/,
		],
		["deleting without a filter", "deleteMany", ["book"], /where/i],
		[
			"deleting with a wrong filter",
			"deleteMany",
			["book", { nope: 1 }],
			/nope/,
		],
		[
			"updating with a wrong filter",
			"updateMany",
			["book", { nope: 1 }, { pages: 1 }],
			/nope/,
		],
		...["", " "].flatMap((text): [string, string, unknown[], RegExp][] => [
			[
				`"${text}" as a number`,
				"findMany",
				["book", { where: { pages: text } }],
				/Cannot convert value '\s*' to number/,
			],
			[
				`"${text}" as a number in a list`,
				"deleteMany",
				["book", { pages: { $in: [5, text] } }],
				/Cannot convert value '\s*' to number/,
			],
			[
				`"${text}" as an id`,
				"findById",
				["book", text],
				/Cannot convert value '\s*' to (number|uuid)/,
			],
			[
				`"${text}" as a related id`,
				"count",
				["book", { author: text }],
				/Cannot convert value '\s*' to (number|uuid)/,
			],
		]),
		["an undefined id", "findById", ["book", undefined], /field 'id'/],
		[
			"an undefined value in where",
			"findMany",
			["book", { where: { pages: undefined } }],
			/field 'pages'/,
		],
		[
			"an undefined id of a related record",
			"count",
			["book", { author: { id: undefined } }],
			/field 'id'/,
		],
		[
			"updating without an id",
			"update",
			["book", undefined, { pages: 1 }],
			/field 'id'/,
		],
		["deleting without an id", "delete", ["book", undefined], /field 'id'/],
		[
			"deleting with an undefined value",
			"deleteMany",
			["book", { pages: undefined }],
			/field 'pages'/,
		],
		...["constructor", "toString", "__proto__"].flatMap(
			(name): [string, string, unknown[], RegExp][] => {
				const value =
					name === "__proto__" ? PROTO : ({ [name]: 1 } as typeof PROTO);
				const message = new RegExp(`Invalid field.*${name}`);
				return [
					[
						`${name} in data`,
						"create",
						["book", { title: "B", ...value }],
						message,
					],
					[`${name} in an update`, "updateMany", ["book", {}, value], message],
					[
						`${name} in data of a related record`,
						"create",
						["book", { title: "B", author: { create: value } }],
						message,
					],
					[`${name} in where`, "findMany", ["book", { where: value }], message],
					[
						`${name} in select`,
						"findMany",
						["book", { select: [name] }],
						message,
					],
					[
						`${name} in orderBy`,
						"findMany",
						["book", { orderBy: [name] }],
						message,
					],
					[
						`${name} in groupBy`,
						"countMany",
						["book", { groupBy: [name] }],
						message,
					],
					[
						`${name} in populate`,
						"findMany",
						["book", { populate: [name] }],
						message,
					],
					[
						`${name} as an option of populate`,
						"findMany",
						["book", { populate: value }],
						message,
					],
					[
						`${name} in conflictOn`,
						"upsert",
						["book", { title: "B" }, { conflictOn: [name] }],
						message,
					],
				];
			},
		),
	])("%s", async (_, method, args, message) => {
		const run = datrix[method as "findMany"] as unknown as Run;
		await expect(run.call(datrix, ...args)).rejects.toThrow(message);
		expect(await datrix.findMany("book")).toMatchObject([
			{ id, title: "A", pages: 5 },
		]);
	});

	it("does not refuse a field that is called constructor", async () => {
		const built = { constructor: "Ada", year: 1 };
		await datrix.create("bridge", built);
		await datrix.create("bridge", { constructor: "Bob", year: 2 });
		expect(
			await datrix.findMany("bridge", {
				where: { constructor: { $in: ["Ada", "Bob"] } },
				select: ["constructor", "year"],
				orderBy: ["-constructor"],
			} as never),
		).toMatchObject([{ constructor: "Bob", year: 2 }, built]);
		expect(await datrix.count("bridge", { constructor: "Ada" } as never)).toBe(
			1,
		);
	});

	it("finds no value in a field that is called toString and has none", async () => {
		await datrix.deleteMany("bridge", {});
		const { id: empty } = await datrix.create("bridge", { constructor: "Eve" });
		const { id: filled } = await datrix.create("bridge", {
			constructor: "Fay",
			toString: "x",
		});
		const select = ["id", "toString"];
		const dates = {
			createdAt: expect.any(Date),
			updatedAt: expect.any(Date),
		};
		const rows = [
			{ ...dates, id: empty, toString: null },
			{ ...dates, id: filled, toString: "x" },
		];
		const find = (options: object) =>
			datrix.findMany("bridge", { select, ...options } as never);

		expect(await find({ orderBy: ["toString"] })).toEqual(rows);
		expect(await find({ where: { toString: null } })).toEqual([rows[0]]);
		expect(await find({ where: { toString: { $notNull: true } } })).toEqual([
			rows[1],
		]);
		expect(
			await datrix.countMany("bridge", {
				groupBy: ["toString"],
				where: { constructor: "Eve" },
			} as never),
		).toEqual([{ toString: null, count: 1 }]);
	});
});
