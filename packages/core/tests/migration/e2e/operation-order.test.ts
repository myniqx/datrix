/**
 * Tables are created, renamed and dropped in an order their foreign keys
 * allow, whatever order the schemas are declared in.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose } from "@datrix/core";
import type { Datrix, FieldDefinition, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

const relation = (
	kind: "belongsTo" | "manyToMany",
	model: string,
): FieldDefinition => ({ type: "relation", kind, model });

const schema = (
	name: string,
	relations: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name,
	fields: { title: { type: "string" }, ...relations },
});

const keep = schema("keep");

describe("Order of migration operations", () => {
	const tmpDir = getTmpDir("operation_order");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	async function open(schemas: SchemaDefinition[], fresh = false) {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, !fresh);
		if (fresh) await dropAllTables(datrix.getAdapter());
		return datrix;
	}

	async function migrate(
		schemas: SchemaDefinition[],
		strategy: "rename" | "drop_and_add" = "drop_and_add",
		fresh = false,
	): Promise<Datrix> {
		const instance = await open(schemas, fresh);
		const session = await instance.beginMigrate();
		autoResolveAmbiguous(session, strategy);
		await session.apply();
		return instance;
	}

	async function expectSettled(instance: Datrix): Promise<void> {
		expect((await instance.beginMigrate()).hasChanges()).toBe(false);
		expect((await diagnose(instance)).flatMap((r) => r.issues)).toEqual([]);
	}

	describe("dropping tables", () => {
		// Table names in both alphabetical directions: databases list them sorted
		it.each([
			["aaa", "bbb", "ccc"],
			["ccc", "bbb", "aaa"],
			["bbb", "aaa", "ccc"],
		])("drops a chain (%s ← %s ← %s)", async (parent, child, grandchild) => {
			await migrate(
				[
					keep,
					schema(parent, { friends: relation("manyToMany", child) }),
					schema(child, { parent: relation("belongsTo", parent) }),
					schema(grandchild, { child: relation("belongsTo", child) }),
				],
				"drop_and_add",
				true,
			);
			const instance = await migrate([keep]);
			const left = (await instance.getAdapter().getTables()).filter(
				(table) => !table.startsWith("_datrix"),
			);
			expect(left).toEqual(["keeps"]);
			await expectSettled(instance);
		});

		it("reports a failed drop and leaves it to the next migration", async () => {
			const parent = schema("parent");
			await migrate([keep, parent, schema("other")], "drop_and_add", true);

			const instance = await open([
				{ ...keep, fields: { ...keep.fields, added: { type: "string" } } },
			]);
			const adapter = instance.getAdapter();
			const dropTable = adapter.dropTable.bind(adapter);
			adapter.dropTable = async (tableName) => {
				if (tableName === "parents") throw new Error("table is in use");
				return dropTable(tableName);
			};

			const session = await instance.beginMigrate();
			await expect(session.apply()).rejects.toThrow(
				/other changes were applied.*'parents' could not be dropped.*in use/,
			);
			expect(await adapter.tableExists("others")).toBe(false);
			const history = await instance.raw.findMany("_datrix_migration", {
				orderBy: { id: "desc" },
				limit: 1,
			} as never);
			expect(history).toMatchObject([
				{ status: "failed", error: expect.stringContaining("in use") },
			]);

			Reflect.deleteProperty(adapter, "dropTable");
			const next = await instance.beginMigrate();
			expect(next.tablesToDrop).toEqual(["parents"]);
			expect(next.tablesToAlter).toEqual([]);
			await next.apply();
			expect(await adapter.tableExists("parents")).toBe(false);
			await expectSettled(instance);
		});
	});
});
