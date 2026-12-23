/**
 * Unique text: values that differ only in case, accents or a space at the end
 * are different values on every database.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables, expectRefused } from "../setup";

const VALUES = ["Ann", "ann", "ANN", "Änn", "änn", "Ann "];

const schemas = [
	defineSchema({
		name: "account",
		fields: {
			login: { type: "string", required: true, maxLength: 50, unique: true },
			// Without a length MySQL needs another column type
			nick: { type: "string", unique: true },
			note: { type: "string" },
		},
	}),
	defineSchema({
		name: "slot",
		fields: {
			tenant: { type: "string", required: true, maxLength: 50 },
			slug: { type: "string", required: true, maxLength: 50 },
			note: { type: "string" },
		},
		indexes: [{ fields: ["tenant", "slug"], unique: true }],
	}),
];

describe("Unique text", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("unique_text");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
		for (const value of VALUES) {
			await datrix.create("account", { login: value, nick: value } as never);
			await datrix.create("slot", { tenant: "a", slug: value } as never);
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	it("inserts all of them, and refuses each a second time", async () => {
		expect(await datrix.count("account")).toBe(VALUES.length);
		expect(await datrix.count("slot")).toBe(VALUES.length);
		for (const value of VALUES) {
			for (const [model, data] of [
				["account", { login: value }],
				["account", { login: "new", nick: value }],
				["slot", { tenant: "a", slug: value }],
			] as const) {
				await expectRefused(
					datrix,
					() => datrix.create(model, data as never),
					"ADAPTER_UNIQUE_CONSTRAINT",
				);
			}
		}
	});

	it("updates to a value that differs only in case or accents", async () => {
		const { id } = await datrix.create("account", { login: "tmp" } as never);
		for (const login of ["aNN", "ÄNN", " Ann"]) {
			await datrix.update("account", id, { login } as never);
			expect(await datrix.findById("account", id)).toMatchObject({ login });
		}
		await expectRefused(
			datrix,
			() => datrix.update("account", id, { login: "ann" } as never),
			"ADAPTER_UNIQUE_CONSTRAINT",
		);
		await datrix.delete("account", id);

		const slot = await datrix.create("slot", {
			tenant: "a",
			slug: "tmp",
		} as never);
		await datrix.update("slot", slot.id, { slug: "aNN" } as never);
		await expectRefused(
			datrix,
			() => datrix.update("slot", slot.id, { slug: "ann" } as never),
			"ADAPTER_UNIQUE_CONSTRAINT",
		);
		await datrix.delete("slot", slot.id);
	});

	it("upserts the exact record", async () => {
		for (const login of VALUES) {
			await datrix.upsert(
				"account",
				{ login, note: login } as never,
				{
					conflictOn: ["login"],
				} as never,
			);
		}
		expect(await datrix.count("account")).toBe(VALUES.length);
		for (const login of VALUES) {
			expect(
				await datrix.findMany("account", { where: { login } as never }),
			).toMatchObject([{ login, note: login }]);
		}

		await datrix.upsertMany(
			"slot",
			["Ann", "ÄNN"].map((slug) => ({
				tenant: "a",
				slug,
				note: slug,
			})) as never,
			{ conflictOn: ["tenant", "slug"] } as never,
		);
		const slots = await datrix.findMany("slot", {
			where: { note: { $notNull: true } } as never,
		});
		expect(slots.map((slot) => slot["slug"]).sort()).toEqual(["Ann", "ÄNN"]);
		expect(await datrix.count("slot")).toBe(VALUES.length + 1);
	});
});
