/**
 * `datrix migrate` for a renamed model, with a real session. Runs against the
 * database selected with `ADAPTER` / `ID_TYPE`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Datrix, SchemaDefinition } from "@datrix/core";
import {
	createDatrixWithSchemas,
	getTmpDir,
} from "../../core/tests/migration/e2e/setup/config";
import { dropAllTables } from "../../core/tests/migration/e2e/setup/helpers";
import { migrateCommand } from "../src/commands/migrate";
import { ask, isInteractive } from "../src/utils/prompt";

vi.mock("../src/utils/prompt", () => ({
	ask: vi.fn(),
	isInteractive: vi.fn(),
}));

const models = (name: string): SchemaDefinition[] => [
	{
		name,
		fields: {
			title: { type: "string" },
			email: { type: "string" },
			phone: { type: "string" },
			city: { type: "string" },
			tags: { type: "relation", kind: "manyToMany", model: "tag" },
		},
	},
	{ name: "tag", fields: { title: { type: "string" } } },
];

const tableQuestion = "table:customers->client";
const renames = [
	{ type: "renameTable", from: "customers", to: "clients" },
	{ type: "renameTable", from: "customer_tag", to: "client_tag" },
	{
		type: "renameColumn",
		table: "client_tag",
		from: "customerId",
		to: "clientId",
	},
];

describe("datrix migrate with a renamed model", () => {
	const tmpDir = getTmpDir("cli_migrate_rename");
	let datrix: Datrix;

	beforeEach(async () => {
		vi.mocked(ask).mockReset();
		datrix = await createDatrixWithSchemas(tmpDir, models("customer"));
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
		const tag = await datrix.create("tag", { title: "a" });
		await datrix.create("customer", { title: "ann", tags: [tag.id] });
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, models("client"), true);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix.shutdown();
	});

	const expectLinks = async () =>
		expect(
			await datrix.findMany("client", { populate: { tags: true } }),
		).toMatchObject([{ title: "ann", tags: [{ title: "a" }] }]);

	it("shows the renames with --dry-run --json", async () => {
		let output = "";
		vi.spyOn(process.stdout, "write").mockImplementation(((
			chunk: string,
			done?: () => void,
		) => {
			output += chunk;
			if (typeof done === "function") done();
			return true;
		}) as typeof process.stdout.write);
		await migrateCommand(
			{ dryRun: true, json: true, resolve: [`${tableQuestion}=rename`] },
			await datrix.beginMigrate(),
		);
		vi.restoreAllMocks();
		const preview = JSON.parse(output);
		expect(preview).toMatchObject({ ready: true, questions: [] });
		expect(preview.unusedAnswers).toEqual([]);
		expect(preview.operations).toEqual(expect.arrayContaining(renames));
	});

	it("asks only about the model", async () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(ask).mockResolvedValueOnce("1").mockResolvedValueOnce("y");
		await migrateCommand({}, await datrix.beginMigrate());
		expect(ask).toHaveBeenCalledTimes(2);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		await expectLinks();
	});

	it("takes answers to both questions, as earlier versions needed", async () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		vi.mocked(isInteractive).mockReturnValue(false);
		await migrateCommand(
			{
				yes: true,
				resolve: [
					`${tableQuestion}=rename`,
					"junction_rename:customer_tag->client_tag=rename",
				],
			},
			await datrix.beginMigrate(),
		);
		await expectLinks();
	});
});
