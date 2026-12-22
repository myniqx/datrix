/**
 * Schema changes that the existing rows do not allow: found before anything
 * is changed, and applied together with the chosen correction.
 */

import { afterEach, describe, expect, it } from "vitest";
import type {
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";
import { getMissingId } from "./setup/adapter";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";
const isSQL = isMySQL || adapterType === "postgres";
const q = isMySQL ? "`" : '"';

type Relation = Partial<Extract<FieldDefinition, { type: "relation" }>>;

const named = (name: string): SchemaDefinition => ({
	name,
	fields: { name: { type: "string" }, note: { type: "string" } },
});
const customer = named("customer");
const supplier = named("supplier");

const order = (
	relation?: Relation,
	extra: Partial<SchemaDefinition> = {},
): SchemaDefinition => ({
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
	...extra,
});

describe("Data conflicts", () => {
	const tmpDir = getTmpDir("data_conflicts");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(...schemas: SchemaDefinition[]): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, schemas);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	async function change(
		schemas: SchemaDefinition[],
		strategy: "rename" | "drop_and_add" = "rename",
	): Promise<MigrationSession> {
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, true);
		const session = await datrix.beginMigrate();
		autoResolveAmbiguous(session, strategy);
		return session;
	}

	const create = async (model: string, data: Record<string, unknown>) =>
		(await datrix.create(model, data as never)).id;

	async function fks(): Promise<unknown[]> {
		const result = await datrix
			.getAdapter()
			.executeRawQuery(
				`SELECT ${q}customerId${q} AS fk FROM orders ORDER BY no`,
				[],
			);
		return (result.rows as unknown as { fk: unknown }[]).map((r) => r.fk);
	}

	async function columns(): Promise<readonly string[]> {
		return datrix.getAdapter().inspector!.getColumns!("orders");
	}

	/** Apply, then check that both migrate and the constraint are settled */
	async function applied(session: MigrationSession, target = "customers") {
		await session.apply();
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		const list = await datrix
			.getAdapter()
			.inspector!.foreignKeys!.list("orders");
		expect(list.filter((f) => f.column === "customerId")).toMatchObject([
			{ references: { table: target } },
		]);
	}

	it("finds nothing when the data fits", async () => {
		await setup(customer, order());
		await create("order", { no: 1 });
		const optional = await change([customer, order({})]);
		expect(await optional.findDataConflicts()).toEqual([]);
		await optional.apply();

		await datrix.deleteMany("order", {} as never);
		const required = await change([
			customer,
			order({ required: true, onDelete: "restrict" }),
		]);
		expect(await required.findDataConflicts()).toEqual([]);
		await required.apply();
	});

	it.runIf(isSQL)("required relation on a populated table", async () => {
		await setup(customer, order());
		const c = await create("customer", { name: "a" });
		await create("order", { no: 1 });
		await create("order", { no: 2 });

		const session = await change([customer, order({ required: true })]);
		await expect(session.apply()).rejects.toThrow(
			/required, but 2 row\(s\).*nothing was changed|nothing was changed.*required, but 2 row\(s\)/i,
		);
		expect(await columns()).not.toContain("customerId");

		const [conflict] = await session.findDataConflicts();
		expect(conflict).toMatchObject({
			id: "orders.customerId",
			emptyRows: { count: 2 },
			orphanedRows: { count: 0 },
			possibleActions: ["assign"],
		});
		for (const bad of [getMissingId(), "nonsense"]) {
			await expect(
				session.resolveDataConflict(conflict!, "assign", bad as never),
			).rejects.toThrow(/no record with id/);
		}
		await expect(
			session.resolveDataConflict(conflict!, "set_null"),
		).rejects.toThrow(/Invalid action/);

		await session.resolveDataConflict(conflict!, "assign", String(c));
		expect(await session.findDataConflicts()).toEqual([]);
		await applied(session);
		expect(await fks()).toEqual([c, c]);
		await expect(
			datrix
				.getAdapter()
				.executeRawQuery(`UPDATE orders SET ${q}customerId${q} = NULL`, []),
		).rejects.toThrow();
	});

	it.runIf(isSQL)("offers nothing when no target record exists", async () => {
		await setup(order());
		await create("order", { no: 1 });
		const session = await change([customer, order({ required: true })]);
		expect(await session.findDataConflicts()).toMatchObject([
			{ possibleActions: [] },
		]);
		await expect(session.apply()).rejects.toThrow(/nothing was changed/i);
		expect(await datrix.getAdapter().tableExists("customers")).toBe(false);
	});

	it.runIf(isSQL)("does not share one id in a unique column", async () => {
		await setup(customer, order());
		await create("customer", { name: "a" });
		await create("order", { no: 1 });
		const session = await change([
			customer,
			order(
				{ required: true },
				{ indexes: [{ fields: ["customer"], unique: true }] },
			),
		]);
		expect(await session.findDataConflicts()).toMatchObject([
			{ possibleActions: [] },
		]);
	});

	it.runIf(isSQL)("optional relation made required", async () => {
		await setup(customer, order({}));
		const a = await create("customer", { name: "a" });
		const b = await create("customer", { name: "b" });
		await create("order", { no: 1, customer: a });
		await create("order", { no: 2 });

		const session = await change([customer, order({ required: true })]);
		const [conflict] = await session.findDataConflicts();
		expect(conflict).toMatchObject({ emptyRows: { count: 1 } });
		await session.resolveDataConflict(conflict!, "assign", b);
		await applied(session);
		expect(await fks()).toEqual([a, b]);
	});

	async function ordersOfCustomers(relation: Relation) {
		await setup(customer, supplier, order(relation));
		// ids differ from the supplier's with both id types
		await create("customer", { name: "a" });
		const c = await create("customer", { name: "b" });
		const s = await create("supplier", { name: "s" });
		await create("order", { no: 1, customer: c });
		return { c, s };
	}

	it.runIf(isSQL).each(["set_null", "assign"] as const)(
		"model change keeping the column (%s)",
		async (action) => {
			const { s } = await ordersOfCustomers({});
			const session = await change([
				customer,
				supplier,
				order({ model: "supplier" }),
			]);
			const [conflict] = await session.findDataConflicts();
			expect(conflict).toMatchObject({
				orphanedRows: { count: 1 },
				possibleActions: ["set_null", "assign"],
			});
			if (action === "set_null") {
				await session.resolveDataConflict(conflict!, action);
			} else {
				await session.resolveDataConflict(conflict!, action, s);
			}
			await applied(session, "suppliers");
			expect(await fks()).toEqual([action === "set_null" ? null : s]);
		},
	);

	it.runIf(isSQL).each(["rename", "drop_and_add"] as const)(
		"model change of a required relation (%s)",
		async (strategy) => {
			const { s } = await ordersOfCustomers({ required: true });
			const session = await change(
				[customer, supplier, order({ model: "supplier", required: true })],
				strategy,
			);
			const [conflict] = await session.findDataConflicts();
			expect(conflict).toMatchObject({ possibleActions: ["assign"] });
			await session.resolveDataConflict(conflict!, "assign", s);
			await applied(session, "suppliers");
			expect(await fks()).toEqual([s]);
		},
	);

	it.runIf(isSQL)("onDelete change with orphaned rows", async () => {
		const { c } = await ordersOfCustomers({});
		const list = await datrix
			.getAdapter()
			.inspector!.foreignKeys!.list("orders");
		await datrix
			.getAdapter()
			.executeRawQuery(
				`ALTER TABLE orders DROP ${isMySQL ? "FOREIGN KEY" : "CONSTRAINT"} ${q}${list[0]!.name}${q}`,
				[],
			);
		await create("order", { no: 2 });
		await datrix
			.getAdapter()
			.executeRawQuery(
				`UPDATE orders SET ${q}customerId${q} = '${getMissingId()}' WHERE no = 2`,
				[],
			);

		const session = await change([
			customer,
			supplier,
			order({ onDelete: "restrict" }),
		]);
		const [conflict] = await session.findDataConflicts();
		expect(conflict).toMatchObject({ orphanedRows: { count: 1 } });
		await session.resolveDataConflict(conflict!, "set_null");
		await applied(session);
		expect(await fks()).toEqual([c, null]);
	});

	it.runIf(isSQL)("target table renamed in the same migration", async () => {
		const client = named("client");
		await setup(client, order());
		const c = await create("client", { name: "a" });
		await create("order", { no: 1 });

		const session = await change([
			named("patron"),
			order({ model: "patron", required: true }),
		]);
		const [conflict] = await session.findDataConflicts();
		await session.resolveDataConflict(conflict!, "assign", c);
		await applied(session, "patrons");
		expect(await fks()).toEqual([c]);
	});
});
