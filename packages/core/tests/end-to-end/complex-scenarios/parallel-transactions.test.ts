/**
 * Transactions that are open at the same time, on records of their own: each
 * one succeeds or fails alone, whatever the database locks.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const schemas = [
	defineSchema({
		name: "account",
		fields: {
			owner: { type: "string", required: true, maxLength: 50, unique: true },
			balance: { type: "number", required: true },
		},
	}),
	defineSchema({
		name: "booking",
		fields: {
			amount: { type: "number", required: true },
			account: { type: "relation", kind: "belongsTo", model: "account" },
		},
	}),
];

describe("Transactions in parallel", () => {
	const tmpDir = getTmpDir("parallel_transactions");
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

	it("commit or roll back on their own", async () => {
		const accounts = await datrix.createMany(
			"account",
			Array.from({ length: 6 }, (_, index) => ({
				owner: `o${index}`,
				balance: 0,
			})),
		);
		const results = await Promise.allSettled(
			accounts.map(({ id }, index) =>
				datrix.transaction(async (tx) => {
					await tx.create("booking", { amount: index, account: id });
					await tx.update("account", id, { balance: index });
					const seen = await tx.findMany("booking", { where: { account: id } });
					if (index % 2 === 1) throw new Error(`stop ${index}`);
					return seen.length;
				}),
			),
		);

		expect(
			results.map((result) =>
				result.status === "fulfilled"
					? result.value
					: (result.reason as Error).message,
			),
		).toEqual([1, "stop 1", 1, "stop 3", 1, "stop 5"]);
		const after = await datrix.findMany("account", {
			orderBy: { owner: "asc" },
		});
		expect(after.map((row) => row["balance"])).toEqual([0, 0, 2, 0, 4, 0]);
		const bookings = await datrix.findMany("booking", {
			orderBy: { amount: "asc" },
		});
		expect(bookings.map((row) => row["amount"])).toEqual([0, 2, 4]);
	});

	it("keep queries outside of them from seeing what is not committed", async () => {
		let inside: () => void = () => undefined;
		let finish: () => void = () => undefined;
		const written = new Promise<void>((resolve) => (inside = resolve));
		const released = new Promise<void>((resolve) => (finish = resolve));
		const transaction = datrix.transaction(async (tx) => {
			await tx.create("account", { owner: "new", balance: 1 });
			inside();
			await released;
		});
		await written;
		expect(await datrix.count("account", { owner: "new" })).toBe(0);
		finish();
		await transaction;
		expect(await datrix.count("account", { owner: "new" })).toBe(1);
	});
});
