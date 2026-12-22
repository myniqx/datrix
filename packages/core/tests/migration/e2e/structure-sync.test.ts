/**
 * Index and foreign key changes on tables that already exist.
 *
 * Every migration must leave `_datrix` and the database in agreement: running
 * migrate again without a schema change must find nothing to do.
 */

import { afterEach, describe, expect, it } from "vitest";
import type {
	Datrix,
	FieldDefinition,
	IndexDefinition,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";
const hasForeignKeys = isMySQL || adapterType === "postgres";

const customer: SchemaDefinition = {
	name: "customer",
	fields: { name: { type: "string" } },
};
const supplier: SchemaDefinition = {
	name: "supplier",
	fields: { name: { type: "string" } },
};

function order(
	relation?: Partial<Extract<FieldDefinition, { type: "relation" }>>,
	indexes: IndexDefinition[] = [],
): SchemaDefinition {
	return {
		name: "order",
		fields: {
			no: { type: "number" },
			...(relation && {
				customer: {
					type: "relation",
					kind: "belongsTo",
					model: "customer",
					foreignKey: "customerId",
					...relation,
				},
			}),
		},
		indexes: [{ fields: ["no"] }, ...indexes],
	};
}

const byCustomer: IndexDefinition = { fields: ["customerId"] };

describe("Structure changes on existing tables", () => {
	const tmpDir = getTmpDir("structure_sync");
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

	/** Migrate, then assert that a second session has nothing left to do */
	async function migrate(
		schemas: SchemaDefinition[],
		options: {
			fresh?: boolean;
			strategy?: Parameters<typeof applyMigration>[1];
		} = {},
	): Promise<Datrix> {
		const instance = await open(schemas, options.fresh);
		await applyMigration(await instance.beginMigrate(), options.strategy);
		const again = await instance.beginMigrate();
		expect(again.tablesToAlter).toEqual([]);
		expect(again.hasChanges()).toBe(false);
		return instance;
	}

	async function foreignKeys(table: string) {
		const sql = isMySQL
			? `SELECT k.COLUMN_NAME AS col, k.REFERENCED_TABLE_NAME AS target, r.DELETE_RULE AS rule
				FROM information_schema.KEY_COLUMN_USAGE k
				JOIN information_schema.REFERENTIAL_CONSTRAINTS r
					ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
				WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = '${table}'`
			: `SELECT a.attname AS col, c.relname AS target,
					CASE con.confdeltype WHEN 'n' THEN 'SET NULL' WHEN 'c' THEN 'CASCADE' WHEN 'r' THEN 'RESTRICT' END AS rule
				FROM pg_constraint con
				JOIN pg_class c ON c.oid = con.confrelid
				JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
				WHERE con.contype = 'f' AND con.conrelid = to_regclass('"${table}"')`;
		const result = await datrix!.getAdapter().executeRawQuery(sql, []);
		return result.rows as unknown as {
			col: string;
			target: string;
			rule: string;
		}[];
	}

	async function storedIndexes(table: string) {
		const schema = await datrix!.getAdapter().getTableSchema(table);
		return (schema?.indexes ?? []).map((i) => i.fields.join(","));
	}

	it("adds an index and a belongsTo in one migration", async () => {
		await migrate([order()], { fresh: true });
		await datrix!.create("order", { no: 1 } as never);

		await migrate([customer, order({ onDelete: "setNull" }, [byCustomer])]);

		expect(await storedIndexes("orders")).toEqual(["no", "customerId"]);
		if (hasForeignKeys) {
			expect(await foreignKeys("orders")).toEqual([
				{ col: "customerId", target: "customers", rule: "SET NULL" },
			]);
		}
	});

	it("accepts an index declared on the relation name", async () => {
		await migrate([customer, order({})], { fresh: true });
		await migrate([customer, order({}, [{ fields: ["customer"] }])]);
		expect(await storedIndexes("orders")).toEqual(["no", "customer"]);
	});

	it("removes an index", async () => {
		await migrate([order(undefined, [{ fields: ["no", "id"] }])], {
			fresh: true,
		});
		await migrate([order()]);
		expect(await storedIndexes("orders")).toEqual(["no"]);
	});

	it("changes the uniqueness of an index", async () => {
		await migrate([order()], { fresh: true });
		await migrate([
			{ ...order(), indexes: [{ fields: ["no"], unique: true }] },
		]);
		expect(await storedIndexes("orders")).toEqual(["no"]);
	});

	it("removes an index that backs a foreign key", async () => {
		await migrate([customer, order({}, [byCustomer])], { fresh: true });
		await migrate([customer, order({})]);
		if (hasForeignKeys) expect(await foreignKeys("orders")).toHaveLength(1);
	});

	it("removes a relation together with its index", async () => {
		await migrate([customer, order({}, [byCustomer])], { fresh: true });
		await migrate([customer, order()]);
		expect(await storedIndexes("orders")).toEqual(["no"]);
	});

	it("applies an onDelete change to the constraint", async () => {
		await migrate([customer, order({ onDelete: "setNull" })], { fresh: true });
		await migrate([customer, order({ onDelete: "restrict" })]);
		if (hasForeignKeys) {
			expect(await foreignKeys("orders")).toEqual([
				{ col: "customerId", target: "customers", rule: "RESTRICT" },
			]);
		}
	});

	it("re-points the constraint when the model changes (keep column)", async () => {
		await migrate([customer, supplier, order({}, [byCustomer])], {
			fresh: true,
		});
		await migrate(
			[customer, supplier, order({ model: "supplier" }, [byCustomer])],
			{ strategy: "rename" },
		);
		if (hasForeignKeys) {
			expect(await foreignKeys("orders")).toMatchObject([
				{ target: "suppliers" },
			]);
		}
	});

	it("drops old values when the model changes (drop and recreate)", async () => {
		await migrate([customer, supplier, order({}, [byCustomer])], {
			fresh: true,
		});
		const c = await datrix!.create("customer", { name: "a" } as never);
		await datrix!.create("order", { no: 1, customer: c.id } as never);

		await migrate(
			[customer, supplier, order({ model: "supplier" }, [byCustomer])],
			{ strategy: "drop_and_add" },
		);

		const [row] = (await datrix!.findMany("order", {
			populate: { customer: true },
		} as never)) as unknown as { customer: unknown }[];
		expect(row!.customer ?? null).toBeNull();
		expect(await storedIndexes("orders")).toEqual(["no", "customerId"]);
		if (hasForeignKeys) {
			expect(await foreignKeys("orders")).toMatchObject([
				{ target: "suppliers" },
			]);
		}
	});

	it("keeps indexes manageable after a table rename", async () => {
		const person = (name: string, indexes: IndexDefinition[]) => ({
			name,
			fields: {
				first: { type: "string", maxLength: 50 },
				last: { type: "string", maxLength: 50 },
			},
			indexes,
		});
		const old = person("client", [{ fields: ["first"] }]) as SchemaDefinition;
		const renamed = person("patron", [
			{ fields: ["first"] },
		]) as SchemaDefinition;
		const note = (model: string): SchemaDefinition => ({
			name: "note",
			fields: {
				text: { type: "string" },
				owner: { type: "relation", kind: "belongsTo", model },
			},
		});
		await migrate([old, note("client")], { fresh: true });
		await datrix!.create("client", { first: "a", last: "b" } as never);

		await migrate([renamed, note("patron")], { strategy: "rename" });
		expect(await datrix!.count("patron")).toBe(1);
		if (hasForeignKeys) {
			expect(await foreignKeys("notes")).toMatchObject([{ target: "patrons" }]);
		}

		await migrate([person("patron", []) as SchemaDefinition, note("patron")]);
		if (hasForeignKeys) {
			// the index kept its old physical name; it must really be gone
			const sql = isMySQL
				? "SELECT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'patrons' AND INDEX_NAME LIKE 'idx%'"
				: "SELECT indexname AS name FROM pg_indexes WHERE tablename = 'patrons' AND indexname LIKE 'idx%'";
			const left = await datrix!.getAdapter().executeRawQuery(sql, []);
			expect(left.rows).toEqual([]);
		}
	});

	it("reports the original error when the rollback is partial", async () => {
		await migrate([order()], { fresh: true });
		if (!hasForeignKeys) return;
		const quoted = isMySQL ? "`" : '"';
		await datrix!
			.getAdapter()
			.executeRawQuery(
				`CREATE INDEX ${quoted}idx_orders_customerId${quoted} ON orders (no)`,
				[],
			);

		const instance = await open([customer, order({}, [byCustomer])]);
		await expect(applyMigration(await instance.beginMigrate())).rejects.toThrow(
			/already exists|Duplicate key name/i,
		);
	});
});
