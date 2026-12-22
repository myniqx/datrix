/**
 * Doctor: detects and repairs mismatches between the database and `_datrix`.
 *
 * Damage is produced the way versions up to 0.3.1 left it behind.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose, fixIssues } from "@datrix/core";
import type { Datrix, IndexDefinition, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";
import { getMissingId } from "./setup/adapter";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";
const isSQL = isMySQL || adapterType === "postgres";
const q = isMySQL ? "`" : '"';

const customer: SchemaDefinition = {
	name: "customer",
	fields: { name: { type: "string" } },
};

function order(
	onDelete: "setNull" | "cascade" = "setNull",
	indexes: IndexDefinition[] = [{ fields: ["customerId"] }],
): SchemaDefinition {
	return {
		name: "order",
		fields: {
			no: { type: "number" },
			code: { type: "string", maxLength: 20, unique: true },
			customer: {
				type: "relation",
				kind: "belongsTo",
				model: "customer",
				foreignKey: "customerId",
				onDelete,
			},
			parent: { type: "relation", kind: "belongsTo", model: "order" },
		},
		indexes,
	};
}

describe("Doctor", () => {
	const tmpDir = getTmpDir("doctor");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(schemas: SchemaDefinition[]): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, schemas);
		await dropAllTables(datrix.getAdapter());
		await applyMigration(await datrix.beginMigrate());
	}

	const issues = async () =>
		(await diagnose(datrix)).flatMap((result) => result.issues);
	const sql = (statement: string) =>
		datrix.getAdapter().executeRawQuery(statement, []);

	async function dropForeignKey(column: string): Promise<void> {
		const fks = await datrix
			.getAdapter()
			.inspector!.foreignKeys!.list("orders");
		const fk = fks.find((f) => f.column === column)!;
		await sql(
			`ALTER TABLE orders DROP ${isMySQL ? "FOREIGN KEY" : "CONSTRAINT"} ${q}${fk.name}${q}`,
		);
	}

	it("refuses adapters from before the migration contract", async () => {
		await setup([customer, order()]);
		const adapter = datrix.getAdapter();
		Object.defineProperty(adapter, "migrationLevel", { value: undefined });

		await expect(datrix.beginMigrate()).rejects.toThrow(/Update all @datrix/);
		await expect(diagnose(datrix)).rejects.toThrow(/Update all @datrix/);
		expect(await datrix.count("order")).toBe(0); // queries still work
	});

	it("reports nothing on a healthy database", async () => {
		await setup([customer, order()]);
		expect(await issues()).toEqual([]);
	});

	it("reports nothing before the first migration", async () => {
		datrix = await createDatrixWithSchemas(tmpDir, [customer, order()]);
		await dropAllTables(datrix.getAdapter());
		expect(await issues()).toEqual([]);
	});

	it.runIf(adapterType !== "json")(
		"records an existing index and unblocks migrate",
		async () => {
			await setup([customer, order()]);
			await datrix
				.getAdapter()
				.alterTable("orders", [
					{ type: "dropMetaIndex", indexName: "idx_orders_customerId" },
				]);
			expect((await datrix.beginMigrate()).hasChanges()).toBe(true);

			const found = await issues();
			expect(found).toMatchObject([
				{ check: "index-records", table: "orders" },
			]);
			expect(await fixIssues(found)).toMatchObject([{ status: "fixed" }]);

			expect(await issues()).toEqual([]);
			expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		},
	);

	it.runIf(adapterType !== "json")(
		"forgets a recorded index that does not exist",
		async () => {
			await setup([customer, order()]);
			await datrix
				.getAdapter()
				.alterTable("orders", [
					{ type: "addMetaIndex", index: { fields: ["no"] } },
				]);

			const found = await issues();
			expect(found).toHaveLength(1);
			await fixIssues(found);

			expect(await issues()).toEqual([]);
			expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		},
	);

	async function halfMigrated(
		relation: "optional" | "required",
		value?: string,
	): Promise<void> {
		const plain = order();
		const { customer: relationField, ...fields } = plain.fields;
		await setup([customer, { ...plain, fields, indexes: [] }]);
		await datrix.create("order", { no: 1, code: "a" } as never);
		// what a migration stopped after ADD COLUMN leaves behind
		const type =
			process.env["ID_TYPE"] === "uuid"
				? isMySQL
					? "CHAR(36)"
					: "UUID"
				: "INTEGER";
		await sql(`ALTER TABLE orders ADD COLUMN ${q}customerId${q} ${type}`);
		if (value) await sql(`UPDATE orders SET ${q}customerId${q} = '${value}'`);
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(
			tmpDir,
			[
				customer,
				{
					...plain,
					indexes: [],
					fields: {
						...fields,
						customer: {
							...relationField,
							required: relation === "required",
						} as never,
					},
				},
			],
			true,
		);
	}

	it.runIf(isSQL)("records a column a failed migration added", async () => {
		await halfMigrated("optional");
		await expect((await datrix.beginMigrate()).apply()).rejects.toThrow(
			/already exists|duplicate column/i,
		);

		const found = await issues();
		expect(found).toMatchObject([{ check: "column-records", table: "orders" }]);
		expect(await fixIssues(found)).toMatchObject([{ status: "fixed" }]);

		await (await datrix.beginMigrate()).apply(); // the relation itself
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect(await issues()).toEqual([]);
	});

	it.runIf(isSQL)(
		"clears orphans of an unrecorded column only when allowed",
		async () => {
			await halfMigrated("optional", String(getMissingId()));
			const found = await issues();
			expect(found).toMatchObject([{ needsNullOrphans: true }]);
			expect(await fixIssues(found)).toMatchObject([{ status: "skipped" }]);
			expect(await fixIssues(found, { nullOrphans: true })).toMatchObject([
				{ status: "fixed" },
			]);
			expect(await issues()).toEqual([]);
		},
	);

	it.runIf(isSQL)("leaves a required orphaned column to the user", async () => {
		await halfMigrated("required", String(getMissingId()));
		expect(await fixIssues(await issues())).toMatchObject([
			{ status: "skipped" },
		]);
	});

	it.runIf(isSQL)("forgets a recorded column that does not exist", async () => {
		await setup([customer, order("setNull", [])]);
		await dropForeignKey("customerId");
		await sql(`ALTER TABLE orders DROP COLUMN ${q}customerId${q}`);

		const found = await issues();
		expect(found).toMatchObject([{ check: "column-records" }]);
		await fixIssues(found);

		await (await datrix.beginMigrate()).apply();
		expect(await issues()).toEqual([]);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
	});

	it.runIf(isSQL)("does not report unmanaged columns", async () => {
		await setup([customer, order()]);
		await sql("ALTER TABLE orders ADD COLUMN extra INTEGER");
		expect(await issues()).toEqual([]);
	});

	it("leaves pending schema changes to migrate", async () => {
		await setup([customer, order("setNull", [])]);
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(
			tmpDir,
			[customer, order("cascade", [{ fields: ["customerId"] }])],
			true,
		);
		expect(await issues()).toEqual([]);
	});

	it.runIf(isSQL)("does not report unmanaged indexes", async () => {
		await setup([customer, order()]);
		await sql(`CREATE INDEX my_own_index ON orders (no)`);
		expect(await issues()).toEqual([]);
	});

	it.runIf(isSQL)(
		"leaves an index with a conflicting definition to the user",
		async () => {
			await setup([customer, order("setNull", [])]);
			await sql(`CREATE INDEX ${q}idx_orders_customerId${q} ON orders (no)`);
			await datrix.shutdown();
			datrix = await createDatrixWithSchemas(tmpDir, [customer, order()], true);

			const found = await issues();
			expect(found).toHaveLength(1);
			expect(await fixIssues(found)).toMatchObject([{ status: "skipped" }]);
		},
	);

	it.runIf(isSQL)("creates a missing foreign key", async () => {
		await setup([customer, order()]);
		await dropForeignKey("customerId");

		const found = await issues();
		expect(found).toMatchObject([{ check: "foreign-keys", table: "orders" }]);
		expect(await fixIssues(found)).toMatchObject([{ status: "fixed" }]);
		expect(await issues()).toEqual([]);
	});

	it.runIf(isSQL)("replaces a foreign key with a wrong onDelete", async () => {
		await setup([customer, order()]);
		await dropForeignKey("customerId");
		await sql(
			`ALTER TABLE orders ADD FOREIGN KEY (${q}customerId${q}) REFERENCES customers (id) ON DELETE CASCADE`,
		);

		await fixIssues(await issues());
		expect(await issues()).toEqual([]);
		const fks = await datrix
			.getAdapter()
			.inspector!.foreignKeys!.list("orders");
		expect(fks.filter((f) => f.column === "customerId")).toMatchObject([
			{ references: { onDelete: "setNull" } },
		]);
	});

	async function orphan(column: string): Promise<void> {
		await dropForeignKey(column);
		const { id } = await datrix.create("customer", { name: "a" } as never);
		await datrix.create("order", { no: 1, code: "a", customer: id } as never);
		await datrix.create("order", { no: 2, code: "b" } as never);
		await sql(
			`UPDATE orders SET ${q}${column}${q} = '${getMissingId()}' WHERE no = 2`,
		);
	}

	it.runIf(isSQL).each(["customerId", "parentId"])(
		"touches orphaned rows only when allowed (%s)",
		async (column) => {
			await setup([customer, order()]);
			await orphan(column);

			const found = await issues();
			expect(found).toMatchObject([{ needsNullOrphans: true }]);
			expect(found[0]!.details![0]).toMatch(/^1 row\(s\)/);

			expect(await fixIssues(found)).toMatchObject([{ status: "skipped" }]);
			expect(await issues()).toHaveLength(1);

			expect(await fixIssues(found, { nullOrphans: true })).toMatchObject([
				{ status: "fixed" },
			]);
			expect(await issues()).toEqual([]);
			const rows = (await sql(
				`SELECT ${q}${column}${q} AS fk, ${q}customerId${q} AS customer FROM orders ORDER BY no`,
			)) as unknown as { rows: { fk: unknown; customer: unknown }[] };
			expect(rows.rows[1]!.fk).toBeNull();
			expect(rows.rows[0]!.customer).not.toBeNull(); // valid row untouched
		},
	);

	it.runIf(isSQL)("never clears orphans of a cascade relation", async () => {
		await setup([customer, order("cascade")]);
		await orphan("customerId");

		const found = await issues();
		expect(found).toHaveLength(1);
		expect(await fixIssues(found, { nullOrphans: true })).toMatchObject([
			{ status: "skipped" },
		]);
		expect(await issues()).toHaveLength(1);
	});
});
