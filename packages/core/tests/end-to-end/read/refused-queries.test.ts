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
];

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
	])("%s", async (_, method, args, message) => {
		const run = datrix[method as "findMany"] as unknown as Run;
		await expect(run.call(datrix, ...args)).rejects.toThrow(message);
		expect(await datrix.findMany("book")).toMatchObject([
			{ id, title: "A", pages: 5 },
		]);
	});
});
