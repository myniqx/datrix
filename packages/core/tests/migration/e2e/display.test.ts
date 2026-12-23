/** The `display` option is presentation only: the database never notices it */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose } from "@datrix/core";
import type { Datrix, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";

type Display = SchemaDefinition["display"];

const company = (display?: Display): SchemaDefinition => ({
	name: "company",
	fields: {
		legalName: { type: "string", maxLength: 80 },
		logo: { type: "string", maxLength: 80 },
	},
	...(display && { display }),
});
const contact = (display?: Display): SchemaDefinition => ({
	name: "contact",
	fields: {
		first: { type: "string", maxLength: 80 },
		employer: { type: "relation", kind: "belongsTo", model: "company" },
	},
	...(display && { display }),
});

const full = [
	company({ label: "legalName", image: "https://cdn.example.com/{logo}" }),
	contact({ label: "{first} ({id})", image: "employer" }),
];
const other = [company({ label: "logo", image: "logo" }), contact()];
const none = [company(), contact()];

describe("display option and migrations", () => {
	const tmpDir = getTmpDir("display");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	async function open(schemas: SchemaDefinition[]): Promise<Datrix> {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, true);
		return datrix;
	}

	async function expectNothingToDo(instance: Datrix): Promise<void> {
		const session = await instance.beginMigrate();
		expect(session.hasChanges()).toBe(false);
		expect(session.ambiguous).toEqual([]);
		expect(await session.findDataConflicts()).toEqual([]);
		expect(await session.findUnenforcedUnique()).toEqual([]);
		const checks = await diagnose(instance);
		expect(checks.flatMap(({ issues }) => issues)).toEqual([]);
	}

	it.each([
		["added", none, full],
		["changed", full, other],
		["removed", full, none],
	])("can be %s without a trace", async (_name, before, after) => {
		datrix = await createDatrixWithSchemas(tmpDir, before);
		await dropAllTables(datrix.getAdapter());
		await applyMigration(await datrix.beginMigrate());
		await expectNothingToDo(datrix);

		const instance = await open(after);
		await expectNothingToDo(instance);
		expect(instance.getSchema("company")?.display).toEqual(after[0]!.display);
	});

	it("follows a field that is dropped later", async () => {
		datrix = await createDatrixWithSchemas(tmpDir, full);
		await dropAllTables(datrix.getAdapter());
		await applyMigration(await datrix.beginMigrate());

		// `_datrix` still has the old option, which names the dropped field
		const { logo: _logo, ...fields } = company().fields;
		const smaller = [{ ...company(), fields }, contact({ label: "first" })];
		await applyMigration(await (await open(smaller)).beginMigrate());
		await expectNothingToDo(await open(smaller));
	});
});
