/**
 * `datrix migrate` after `idType` was changed in the config: nothing happens
 * without a yes, and then every link still leads to the same record. Runs
 * against the database selected with `ADAPTER`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineConfig } from "@datrix/core";
import type { Datrix, IdType, SchemaDefinition } from "@datrix/core";
import { getAdapter, getTestAdapterType } from "../../api/tests/data/adapter";
import { getTmpDir } from "../../core/tests/migration/e2e/setup/config";
import { dropAllTables } from "../../core/tests/migration/e2e/setup/helpers";
import { importCommand } from "../src/commands/import";
import { migrateCommand } from "../src/commands/migrate";
import { ask, isInteractive } from "../src/utils/prompt";

vi.mock("../src/utils/prompt", () => ({
	ask: vi.fn(),
	isInteractive: vi.fn(),
}));

const schemas: SchemaDefinition[] = [
	{ name: "tag", fields: { title: { type: "string" } } },
	{
		name: "note",
		fields: {
			title: { type: "string" },
			parent: { type: "relation", kind: "belongsTo", model: "note" },
			tags: { type: "relation", kind: "manyToMany", model: "tag" },
		},
	},
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/;

describe("datrix migrate with a changed idType", () => {
	const tmpDir = getTmpDir("cli_migrate_id_type");
	const filesDir = path.join(tmpDir, "files");
	let datrix: Datrix;

	async function open(idType: IdType, skipCreate = true): Promise<void> {
		await datrix?.shutdown();
		const adapter = await getAdapter(
			getTestAdapterType(),
			path.join(tmpDir, "db"),
			{ skipCreate },
		);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
	}

	beforeEach(async () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		vi.mocked(ask).mockReset();
		vi.mocked(isInteractive).mockReturnValue(false);
		await fs.rm(filesDir, { recursive: true, force: true });
		await fs.mkdir(filesDir, { recursive: true });
		await fs.mkdir(path.join(tmpDir, "db"), { recursive: true });

		await open("int", false);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
		const tag = await datrix.create("tag", { title: "t" });
		const parent = await datrix.create("note", { title: "a" });
		await datrix.create("note", {
			title: "b",
			parent: parent.id,
			tags: [tag.id],
		});
		await open("uuid");
		// The files are written to the current folder
		vi.spyOn(process, "cwd").mockReturnValue(filesDir);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix.shutdown();
	});

	const files = async () => (await fs.readdir(filesDir)).sort();
	const note = () =>
		datrix.findOne(
			"note",
			{ title: "b" },
			{ populate: { parent: true, tags: true } },
		);

	/** Nothing was written and the ids are as before */
	async function expectUnchanged(): Promise<void> {
		expect(await files()).toEqual([]);
		await open("int");
		expect(await note()).toMatchObject({ id: 2, parent: { id: 1 } });
	}

	it("changes nothing with --dry-run", async () => {
		await migrateCommand({ dryRun: true }, await datrix.beginMigrate());
		await expectUnchanged();
	});

	it("refuses to run without a yes or somebody to ask", async () => {
		await expect(
			migrateCommand({}, await datrix.beginMigrate()),
		).rejects.toThrow(/Use --yes/);
		await expectUnchanged();
	});

	it("changes nothing when the question is answered with no", async () => {
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(ask).mockResolvedValue("");
		await migrateCommand({}, await datrix.beginMigrate());
		expect(ask).toHaveBeenCalledOnce();
		await expectUnchanged();
	});

	it("converts the ids and writes a backup and the mapping", async () => {
		await migrateCommand({ yes: true }, await datrix.beginMigrate());

		const converted = (await note())!;
		expect(converted.id).toMatch(UUID);
		expect(converted).toMatchObject({
			parent: { title: "a" },
			tags: [{ title: "t" }],
		});
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);

		const [backup, mapping] = await files();
		expect(backup).toMatch(/^datrix-idtype-backup_.*\.zip$/);
		const content = JSON.parse(
			await fs.readFile(path.join(filesDir, mapping!), "utf-8"),
		);
		expect(content).toMatchObject({
			from: "int",
			to: "uuid",
			tables: { notes: { 2: converted.id } },
		});

		// The backup brings the old ids back
		await importCommand(datrix.getAdapter(), path.join(filesDir, backup!), {
			agree: true,
		});
		await open("int");
		expect(await note()).toMatchObject({
			id: 2,
			parent: { id: 1 },
			tags: [{ title: "t" }],
		});
	});
});
