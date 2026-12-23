/**
 * A `json` field "stores any valid JSON value" (docs, core/schema): every value
 * comes back as it was written, on every database and through every way of
 * reading. A string that looks like another JSON value stays a string.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const DEFAULTS = {
	text: 'it\'s \\ "5"',
	one: 1,
	no: false,
	digits: "1",
	object: { a: "it's", b: ["\\"] },
};

const schemas = [
	defineSchema({
		name: "shelf",
		fields: {
			data: { type: "json" },
			boxes: {
				type: "relation",
				kind: "hasMany",
				model: "box",
				foreignKey: "shelfId",
			},
		},
	}),
	defineSchema({
		name: "box",
		fields: {
			data: { type: "json" },
			shelf: { type: "relation", kind: "belongsTo", model: "shelf" },
		},
	}),
	defineSchema({
		name: "preset",
		fields: {
			name: { type: "string" },
			...Object.fromEntries(
				Object.entries(DEFAULTS).map(([name, value]) => [
					name,
					{ type: "json" as const, default: value },
				]),
			),
			list: {
				type: "array",
				items: { type: "string" },
				default: ["it's", "\\"],
			},
		},
	}),
];

const VALUES: readonly unknown[] = [
	1,
	0,
	-1.5,
	true,
	false,
	"text",
	"it's",
	"",
	"1",
	"true",
	"null",
	'{"a":1}',
	'"quoted"',
	"2024-01-01T10:00:00.000Z",
	{},
	[],
	{ a: { b: [1, "1", true, "true", null] }, at: "2024-01-01T10:00:00.000Z" },
	[1, "1", [null], { a: "x" }],
];

describe("Values of json fields", () => {
	const tmpDir = getTmpDir("json_values");
	let datrix: Datrix;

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

	it.each(VALUES.map((value) => [JSON.stringify(value), value]))(
		"%s",
		async (_, value) => {
			const data = value as Record<string, unknown>;
			const shelf = await datrix.create("shelf", {
				data,
				boxes: { create: [{ data }] },
			});
			expect(shelf["data"]).toStrictEqual(value);
			expect((await datrix.findById("shelf", shelf.id))!["data"]).toStrictEqual(
				value,
			);

			// As a related record, one and two levels deep
			const [box] = await datrix.findMany("box", {
				where: { shelf: shelf.id },
				populate: { shelf: { populate: { boxes: true } } },
			});
			expect(box).toMatchObject({
				data: value,
				shelf: { data: value, boxes: [{ data: value }] },
			});
			const populated = await datrix.findById("shelf", shelf.id, {
				populate: ["boxes"],
			});
			expect(populated!["boxes"]).toMatchObject([{ data: value }]);

			await datrix.update("shelf", shelf.id, { data: null });
			const updated = await datrix.update("shelf", shelf.id, { data });
			expect(updated["data"]).toStrictEqual(value);
		},
	);

	it("uses fixed defaults", async () => {
		const { id } = await datrix.create("preset", { name: "a" });
		expect(await datrix.findById("preset", id)).toMatchObject({
			...DEFAULTS,
			list: ["it's", "\\"],
		});
	});
});
