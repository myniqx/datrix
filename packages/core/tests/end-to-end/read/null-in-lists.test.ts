/**
 * "Is null" on json and array fields means the field itself: a list that
 * contains null has a value.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, FallbackWhereClause } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const boxSchema = defineSchema({
	name: "box",
	fields: {
		name: { type: "string", required: true },
		data: { type: "json" },
		list: { type: "array", items: { type: "json" } },
		item: { type: "relation", kind: "belongsTo", model: "box" },
	},
} as const);

describe("null checks on json and array fields", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("null_in_lists");
	const all = [
		"empty",
		"missing",
		"mixed",
		"nested",
		"object",
		"only",
		"plain",
	];

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [boxSchema],
		}))();
		await setupTables(datrix);
		for (const [name, value] of Object.entries({
			missing: undefined,
			only: [null],
			mixed: [1, null],
			nested: [[null]],
			empty: [],
			plain: [1, 2],
		})) {
			await datrix.create("box", {
				name,
				...(value && { data: value, list: value }),
			} as never);
		}
		await datrix.create("box", {
			name: "object",
			data: { a: null },
			list: [{ a: null }],
		} as never);
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const names = async (where: FallbackWhereClause) =>
		(await datrix.findMany("box", { where }))
			.map((box) => box["name"] as string)
			.sort();
	const withValue = all.filter((name) => name !== "missing");

	it("stores the values", async () => {
		const mixed = await datrix.findOne("box", { name: "mixed" });
		expect(mixed).toMatchObject({ data: [1, null], list: [1, null] });
	});

	describe.each(["data", "list"])("%s", (field) => {
		it.each<[string, unknown]>([
			["null", null],
			["$eq", { $eq: null }],
			["$null", { $null: true }],
			["$notNull: false", { $notNull: false }],
			["$exists: false", { $exists: false }],
		])("%s matches records without a value only", async (_title, check) => {
			const where = { [field]: check } as FallbackWhereClause;
			expect(await names(where)).toEqual(["missing"]);
			expect(await names({ $not: where })).toEqual(withValue);
			expect(await names({ $or: [where, { name: "only" }] })).toEqual([
				"missing",
				"only",
			]);
			expect(await datrix.count("box", where)).toBe(1);
		});

		it.each<[string, unknown]>([
			["$ne", { $ne: null }],
			["$null: false", { $null: false }],
			["$notNull", { $notNull: true }],
			["$exists", { $exists: true }],
		])("%s matches all others", async (_title, check) => {
			const where = { [field]: check } as FallbackWhereClause;
			expect(await names(where)).toEqual(withValue);
			expect(await names({ $not: where })).toEqual(["missing"]);
		});

		it("can be combined on one field", async () => {
			expect(
				await names({ [field]: { $null: false, $notNull: true } } as never),
			).toEqual(withValue);
			expect(
				await names({ [field]: { $null: true, $notNull: true } } as never),
			).toEqual([]);
		});
	});

	it("works below a relation, and in update and delete", async () => {
		const only = await datrix.findOne("box", { name: "only" });
		const missing = await datrix.findOne("box", { name: "missing" });
		for (const item of [only!, missing!]) {
			await datrix.create("box", { name: "tmp", item: item.id } as never);
		}
		expect(
			await names({ item: { name: { $ne: "" }, data: { $null: true } } }),
		).toEqual(["tmp"]);
		await datrix.updateMany(
			"box",
			{ name: { $ne: "tmp" }, list: null },
			{ name: "changed" },
		);
		expect(await names({ name: "changed" })).toEqual(["changed"]);
		await datrix.deleteMany("box", { data: null } as never);
		expect(await names({})).toEqual(withValue);
	});
});
