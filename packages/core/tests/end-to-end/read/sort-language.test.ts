/**
 * Text sorted by the rules of a language, while filters and `unique` still
 * tell all texts apart. Every database is set up for Turkish in its own way,
 * see getAdapter.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const wordSchema = defineSchema({
	name: "word",
	fields: {
		text: { type: "string", required: true, unique: true, maxLength: 50 },
		note: { type: "string", maxLength: 50 },
		list: { type: "relation", kind: "belongsTo", model: "list" },
	},
	indexes: [{ fields: ["note"] }],
} as const);

const listSchema = defineSchema({
	name: "list",
	fields: {
		name: { type: "string", required: true },
		words: {
			type: "relation",
			kind: "hasMany",
			model: "word",
			foreignKey: "listId",
		},
	},
} as const);

/** c ç d … g ğ h ı i j … o ö p … s ş t u ü v */
const TURKISH = [
	"cam",
	"çam",
	"dam",
	"hız",
	"ılık",
	"ışık",
	"iğne",
	"İpek",
	"jale",
	"oya",
	"öykü",
	"su",
	"sz",
	"şeker",
	"tuz",
	"uzun",
	"ünlü",
	"zil",
];

describe("orderBy in the order of a language", () => {
	const tmpDir = getTmpDir("sort_language");
	let datrix: Datrix;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		const { adapter, idType } = await getTestEnv(tmpDir, { language: "tr" });
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [wordSchema, listSchema],
		}))();
		await setupTables(datrix);
		const list = await datrix.create("list", { name: "all" });
		for (const text of [...TURKISH].sort()) {
			await datrix.create("word", { text, note: text, list: list.id });
		}
	});

	afterAll(async () => {
		await datrix?.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const texts = (records: unknown): string[] =>
		(records as { text: string }[]).map((record) => record.text);

	it.each(["text", "note"])("sorts by %s", async (field) => {
		expect(texts(await datrix.findMany("word", { orderBy: [field] }))).toEqual(
			TURKISH,
		);
		expect(
			texts(
				await datrix.findMany("word", {
					orderBy: [`-${field}`],
					limit: 6,
					offset: 1,
				}),
			),
		).toEqual([...TURKISH].reverse().slice(1, 7));
	});

	it("sorts related records", async () => {
		const [whole] = await datrix.findMany("list", {
			populate: { words: { orderBy: ["text"] } },
		});
		expect(texts(whole!["words"])).toEqual(TURKISH);
		const [part] = await datrix.findMany("list", {
			populate: { words: { orderBy: ["note"], offset: 3, limit: 4 } },
		});
		expect(texts(part!["words"])).toEqual(TURKISH.slice(3, 7));
	});

	it("sorts the rows of distinct", async () => {
		const rows = await datrix.findMany("word", {
			select: ["note"],
			distinct: true,
			orderBy: ["note"],
		});
		expect(rows.map((row) => row["note"])).toEqual(TURKISH);
	});

	it("still tells case and accents apart", async () => {
		const others = ["Işık", "ışik", "isik", "Su", "sü"];
		for (const text of others) await datrix.create("word", { text });
		for (const text of [...others, "ışık", "su"]) {
			const found = [text];
			expect(texts(await datrix.findMany("word", { where: { text } }))).toEqual(
				found,
			);
			expect(
				texts(
					await datrix.findMany("word", { where: { text: { $in: [text] } } }),
				),
			).toEqual(found);
			await expect(datrix.create("word", { text })).rejects.toMatchObject({
				code: "ADAPTER_UNIQUE_CONSTRAINT",
			});
		}
		expect(await datrix.count("word")).toBe(TURKISH.length + others.length);
		expect(await datrix.count("word", { text: { $nin: ["ışık", "su"] } })).toBe(
			TURKISH.length + others.length - 2,
		);
		await datrix.deleteMany("word", { text: { $in: others } });
		expect(await datrix.count("word")).toBe(TURKISH.length);
	});

	it("searches text without the rules of the language", async () => {
		const search = async (filter: object) =>
			texts(
				await datrix.findMany("word", {
					where: { text: filter },
					orderBy: ["text"],
				}),
			);
		expect(await search({ $startsWith: "ş" })).toEqual(["şeker"]);
		expect(await search({ $istartsWith: "S" })).toEqual(["su", "sz"]);
		expect(await search({ $icontains: "ŞE" })).toEqual(["şeker"]);
		expect(await search({ $like: "ı%" })).toEqual(["ılık", "ışık"]);
	});
});
