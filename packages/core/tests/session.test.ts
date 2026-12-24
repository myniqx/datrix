/**
 * What happens to a transaction when its commit or rollback fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import { JsonAdapter } from "../../adapter-json/src/index";
import { AdapterSession } from "../src/session";
import type { DatabaseAdapter, Transaction } from "../src/types/adapter";
import { getTmpDir } from "./end-to-end/setup";

function fakeTransaction(failing: { commit?: Error; rollback?: Error } = {}) {
	const settle = (error?: Error) =>
		vi.fn(async () => {
			if (error) throw error;
		});
	return {
		commit: settle(failing.commit),
		rollback: settle(failing.rollback),
	};
}

const asTransaction = (tx: ReturnType<typeof fakeTransaction>) =>
	tx as unknown as Transaction;

const COMMIT_ERROR = new Error("commit failed");
const ROLLBACK_ERROR = new Error("rollback failed");
const WRITE_ERROR = new Error("write failed");

describe("AdapterSession.write", () => {
	const sessionOn = (tx: ReturnType<typeof fakeTransaction>) =>
		new AdapterSession(
			() =>
				({
					beginTransaction: async () => asTransaction(tx),
				}) as unknown as DatabaseAdapter,
			async () => {},
		);
	const fail = async () => {
		throw WRITE_ERROR;
	};

	it("commits once and returns the result", async () => {
		const tx = fakeTransaction();
		expect(await sessionOn(tx).write(async () => 7)).toBe(7);
		expect(tx.commit).toHaveBeenCalledTimes(1);
		expect(tx.rollback).not.toHaveBeenCalled();
	});

	it("does not roll back after a failed commit", async () => {
		const tx = fakeTransaction({ commit: COMMIT_ERROR });
		await expect(sessionOn(tx).write(async () => 7)).rejects.toBe(COMMIT_ERROR);
		expect(tx.commit).toHaveBeenCalledTimes(1);
		expect(tx.rollback).not.toHaveBeenCalled();
	});

	it("rolls back a failed write", async () => {
		const tx = fakeTransaction();
		await expect(sessionOn(tx).write(fail)).rejects.toBe(WRITE_ERROR);
		expect(tx.commit).not.toHaveBeenCalled();
		expect(tx.rollback).toHaveBeenCalledTimes(1);
	});

	it("keeps the error of the write if the rollback fails too", async () => {
		const tx = fakeTransaction({ rollback: ROLLBACK_ERROR });
		await expect(sessionOn(tx).write(fail)).rejects.toBe(WRITE_ERROR);
		expect(tx.rollback).toHaveBeenCalledTimes(1);
	});
});

describe("Failed commit with the json adapter", () => {
	const tmpDir = getTmpDir("failed_commit");
	let adapter: JsonAdapter;
	let datrix: Datrix;

	beforeEach(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		adapter = new JsonAdapter({ root: tmpDir });
		datrix = await defineConfig(() => ({
			adapter,
			schemas: ["first", "second"].map((name) =>
				defineSchema({
					name,
					tableName: name,
					fields: { name: { type: "string", required: true } },
				}),
			),
		}))();
		await (await datrix.beginMigrate()).apply();
		await datrix.create("first", { name: "a" });
		await datrix.create("second", { name: "b" });
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const readFiles = async () =>
		Object.fromEntries(
			await Promise.all(
				["first", "second", "_datrix"].map(async (name) => [
					name,
					await fs.readFile(path.join(tmpDir, `${name}.json`), "utf-8"),
				]),
			),
		) as Record<string, string>;

	/** The file of `second` cannot be replaced */
	const failSecond = () => {
		const rename = fs.rename;
		vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
			if (path.basename(String(to)) === "second.json") throw COMMIT_ERROR;
			return rename(from, to);
		});
	};

	const expectUsable = async () => {
		vi.restoreAllMocks();
		await datrix.create("first", { name: "later" });
		const names = async (model: string) =>
			(await datrix.findMany(model)).map((row) => row["name"]);
		expect(await names("first")).toEqual(["a", "later"]);
		expect(await names("second")).toEqual(["b"]);
	};

	it("datrix.transaction() does not roll back", async () => {
		const tx = fakeTransaction({ commit: COMMIT_ERROR });
		vi.spyOn(adapter, "beginTransaction").mockResolvedValue(asTransaction(tx));
		const afterCommit = vi.fn();
		await expect(
			datrix.transaction(async (tx) => tx.afterCommit(afterCommit)),
		).rejects.toBe(COMMIT_ERROR);
		expect(tx.commit).toHaveBeenCalledTimes(1);
		expect(tx.rollback).not.toHaveBeenCalled();
		expect(afterCommit).not.toHaveBeenCalled();
	});

	it("restores the files that were written already", async () => {
		const before = await readFiles();
		failSecond();
		await expect(
			datrix.transaction(async (tx) => {
				await tx.create("first", { name: "new" });
				await tx.create("second", { name: "new" });
			}),
		).rejects.toBe(COMMIT_ERROR);
		expect(await readFiles()).toEqual(before);
		await expectUsable();
	});

	it("restores a dropped table, a later rollback does nothing", async () => {
		const before = await readFiles();
		failSecond();
		const tx = await adapter.beginTransaction();
		await tx.dropTable("first");
		await tx.executeQuery({
			type: "insert",
			table: "second",
			data: [{ name: "new" }],
		} as never);
		await expect(tx.commit()).rejects.toBe(COMMIT_ERROR);
		await tx.rollback();
		expect(await readFiles()).toEqual(before);
		await expectUsable();
	});
});
