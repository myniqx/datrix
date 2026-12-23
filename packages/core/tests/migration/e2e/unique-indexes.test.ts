/**
 * Unique entries in `indexes`: any number of rows may have no value, on every
 * database. With several columns, one of them without a value is enough.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose, fixIssues } from "@datrix/core";
import type {
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

const isMongoDB = process.env["ADAPTER"]?.toLowerCase() === "mongodb";

const fields: Record<string, FieldDefinition> = {
	code: { type: "string", maxLength: 40 },
	area: { type: "string", maxLength: 40 },
	rank: { type: "number" },
	day: { type: "date" },
	active: { type: "boolean" },
	state: { type: "enum", values: ["open", "done"] },
	ref: { type: "uuid" },
	box: { type: "relation", kind: "belongsTo", model: "box" },
};

const item = (
	columns: string[],
	overrides: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name: "item",
	fields: { ...fields, ...overrides },
	indexes: [{ fields: columns, unique: true }],
});
const box: SchemaDefinition = {
	name: "box",
	fields: { title: { type: "string" } },
};

describe("Unique indexes", () => {
	const tmpDir = getTmpDir("unique_indexes");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(schema: SchemaDefinition): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, [schema, box]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	async function change(schema: SchemaDefinition): Promise<MigrationSession> {
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, [schema, box], true);
		const session = await datrix.beginMigrate();
		autoResolveAmbiguous(session, "rename");
		return session;
	}

	const create = async (data: Record<string, unknown> = {}) =>
		(await datrix.create("item", data as never)).id;
	const expectTaken = (data: Record<string, unknown>) =>
		expect(create(data)).rejects.toMatchObject({
			code: "ADAPTER_UNIQUE_CONSTRAINT",
		});
	const issues = async () =>
		(await diagnose(datrix)).flatMap((result) => result.issues);

	async function expectSettled(): Promise<void> {
		const session = await datrix.beginMigrate();
		expect(session.hasChanges()).toBe(false);
		expect(await session.findUnenforcedUnique()).toEqual([]);
		expect(await issues()).toEqual([]);
	}

	it.each<[string, unknown, unknown]>([
		["code", "", "b"],
		["rank", 0, -5],
		["day", new Date(0), new Date("1200-01-01T00:00:00Z")],
		["active", false, true],
		["state", "open", "done"],
		[
			"ref",
			"0190a3f2-7b1c-7d2e-8f3a-1b2c3d4e5f60",
			"0190a3f2-7b1c-7d2e-8f3a-1b2c3d4e5f61",
		],
	])("lets any number of rows have no %s", async (column, a, b) => {
		await setup(item([column]));
		await create();
		await create({ [column]: null });
		await create();
		await create({ [column]: a });
		await create({ [column]: b });
		await expectTaken({ [column]: a });
		await expectTaken({ [column]: b });
		await expectSettled();
	});

	it("does not compare rows with only some of the values", async () => {
		await setup(item(["code", "area", "rank"]));
		for (let i = 0; i < 2; i++) {
			await create();
			await create({ code: "a" });
			await create({ code: "a", area: "x" });
			await create({ area: "x", rank: 1 });
		}
		const id = await create({ code: "a", area: "x", rank: 1 });
		await create({ code: "a", area: "x", rank: 2 });
		await expectTaken({ code: "a", area: "x", rank: 1 });
		// and a row can lose or get its last value
		await datrix.update("item", id, { rank: null } as never);
		await create({ code: "a", area: "x", rank: 1 });
		await expect(
			datrix.update("item", id, { rank: 1 } as never),
		).rejects.toMatchObject({ code: "ADAPTER_UNIQUE_CONSTRAINT" });
	});

	it("covers the foreign key of a relation", async () => {
		await setup(item(["box", "code"]));
		const { id } = await datrix.create("box", { title: "b" });
		for (let i = 0; i < 2; i++) {
			await create({ code: "a" });
			await create({ box: id });
		}
		await create({ code: "a", box: id });
		await expectTaken({ code: "a", box: id });
		await expectSettled();
	});

	it("follows a column that becomes required or optional", async () => {
		const required = { code: { ...fields["code"]!, required: true } };
		await setup(item(["code", "area"]));
		await create({ code: "a" });
		await (await change(item(["code", "area"], required))).apply();
		await create({ code: "a" });
		await create({ code: "a", area: "x" });
		await expectTaken({ code: "a", area: "x" });
		await expectSettled();

		await (await change(item(["code", "area"]))).apply();
		await create({ area: "x" });
		await create({ area: "x" });
		await expectTaken({ code: "a", area: "x" });
		await expectSettled();
	});

	it("works next to a unique field", async () => {
		await setup(
			item(["code"], {
				code: { type: "string", maxLength: 40, unique: true },
			}),
		);
		await create();
		await create();
		await create({ code: "a" });
		await expectTaken({ code: "a" });
		await expectSettled();
		// The index stays when the field is no longer unique
		await (await change(item(["code"]))).apply();
		await expectTaken({ code: "a" });
		await create();
		await expectSettled();
	});

	describe.runIf(isMongoDB)("on MongoDB", () => {
		interface Collection {
			dropIndex(name: string): Promise<unknown>;
			createIndex(key: object, options: object): Promise<unknown>;
			indexes(): Promise<Record<string, unknown>[]>;
			find(filter: object): { explain(): Promise<unknown> };
		}
		/** The driver is a dependency of the adapter, not of core */
		const items = () =>
			(
				datrix.getAdapter() as unknown as {
					db: { collection(name: string): Collection };
				}
			).db.collection("items");

		/** As created by versions up to 0.3.2 */
		async function replaceWithOldIndex(...columns: string[]): Promise<void> {
			const name = `idx_items_${columns.join("_")}`;
			await items().dropIndex(name);
			await items().createIndex(
				Object.fromEntries(columns.map((column) => [column, 1])),
				{ name, unique: true },
			);
		}

		it("has its old indexes found and replaced by doctor", async () => {
			await setup(item(["code", "rank"]));
			await replaceWithOldIndex("code", "rank");
			await create();
			await expectTaken({});

			const session = await datrix.beginMigrate();
			expect(session.hasChanges()).toBe(false);
			expect(await session.findUnenforcedUnique()).toEqual([
				{ table: "items", columns: ["code", "rank"], refusesEmpty: true },
			]);
			const found = await issues();
			expect(found).toMatchObject([
				{
					check: "unique-fields",
					table: "items",
					message: expect.stringContaining("only one row without a value"),
				},
			]);
			expect(await fixIssues(found)).toMatchObject([{ status: "fixed" }]);
			await create();
			await create({ code: "a", rank: 1 });
			await expectTaken({ code: "a", rank: 1 });
			await expectSettled();
		});

		it("keeps an index on required columns as it was", async () => {
			const required = {
				code: { ...fields["code"]!, required: true },
				area: { ...fields["area"]!, required: true },
			};
			await setup(item(["code", "area"], required));
			const index = (await items().indexes()).find(
				({ name }) => name === "idx_items_code_area",
			);
			expect(index).not.toHaveProperty("partialFilterExpression");
			await replaceWithOldIndex("code", "area");
			await expectSettled();
		});

		it("still uses the index to look up values", async () => {
			await setup(item(["code", "rank"]));
			await create({ code: "a", rank: 1 });
			for (const filter of [
				{ code: "a", rank: 1 },
				{ code: { $in: ["a", "b"] }, rank: { $eq: 1 } },
			]) {
				expect(JSON.stringify(await items().find(filter).explain())).toContain(
					'"indexName":"idx_items_code_rank"',
				);
			}
		});
	});
});
