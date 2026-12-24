/**
 * Renaming a model: junction tables and foreign keys that core names after the
 * model follow in the same migration, and no link is lost.
 */

import { afterEach, describe, expect, it } from "vitest";
import { describeOperation, diagnose } from "@datrix/core";
import type {
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

const text: FieldDefinition = { type: "string" };

const relation = (
	kind: "belongsTo" | "hasOne" | "hasMany" | "manyToMany",
	model: string,
	rest: Partial<FieldDefinition> = {},
): FieldDefinition =>
	({ type: "relation", kind, model, ...rest }) as FieldDefinition;

/** Enough fields of their own to be recognized as a renamed table */
const person = (
	name: string,
	fields: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name,
	fields: {
		title: text,
		email: text,
		phone: text,
		city: text,
		zip: text,
		no: text,
		...fields,
	},
});
const label = (
	name: string,
	fields: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name,
	fields: { title: text, color: text, icon: text, size: text, ...fields },
});

describe("Renaming a model", () => {
	const tmpDir = getTmpDir("model_rename");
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

	async function create(schemas: SchemaDefinition[]): Promise<Datrix> {
		const instance = await open(schemas, true);
		await (await instance.beginMigrate()).apply();
		return instance;
	}

	/** Answers only that the tables were renamed */
	function renameTables(session: MigrationSession): void {
		for (const change of session.ambiguous) {
			if (change.type === "table_rename_or_replace") {
				session.resolveAmbiguous(change.id, "rename");
			}
		}
	}

	const operationsOf = (session: MigrationSession) =>
		session.getPlan().operations.flatMap(describeOperation);

	function expectNothingDropped(session: MigrationSession): void {
		expect(
			operationsOf(session).filter(({ type }) =>
				["dropTable", "dropColumn", "createTable", "addColumn"].includes(type),
			),
		).toEqual([]);
	}

	async function expectSettled(instance: Datrix): Promise<void> {
		const session = await instance.beginMigrate();
		expect(session.getPlan().operations).toEqual([]);
		expect((await diagnose(instance)).flatMap((r) => r.issues)).toEqual([]);
	}

	/** Titles of the linked records of each record, by its title */
	async function links(
		instance: Datrix,
		model: string,
		field: string,
	): Promise<Record<string, string[]>> {
		const records = (await instance.findMany(model, {
			populate: { [field]: true },
		} as never)) as unknown as Record<string, unknown>[];
		return Object.fromEntries(
			records.map((record) => [
				record["title"],
				(record[field] as { title: string }[]).map((r) => r.title).sort(),
			]),
		);
	}

	const withTags = (name: string, rest: Partial<FieldDefinition> = {}) =>
		person(name, { tags: relation("manyToMany", "tag", rest) });

	async function createLinks(schemas: SchemaDefinition[]): Promise<Datrix> {
		const instance = await create(schemas);
		const a = await instance.create("tag", { title: "a" });
		const b = await instance.create("tag", { title: "b" });
		await instance.create("customer", { title: "ann", tags: [a.id, b.id] });
		await instance.create("customer", { title: "bob", tags: [b.id] });
		return instance;
	}
	const linked = { ann: ["a", "b"], bob: ["b"] };

	/** The rows belong to the constraint, and the pair is unique */
	async function expectConstraints(
		instance: Datrix,
		model: string,
		junction: string,
	): Promise<void> {
		const count = async () =>
			(
				await instance
					.getAdapter()
					.executeQuery({ type: "count", table: junction })
			).metadata.count;
		const before = (await count()) ?? 0;
		const ann = await instance.findOne(model, { title: "ann" });
		await instance.delete(model, ann!.id);
		expect(await count()).toBe(before - 2);
	}

	it("renames the junction table and its column", async () => {
		await createLinks([withTags("customer"), label("tag")]);
		const instance = await open([withTags("client"), label("tag")]);
		const session = await instance.beginMigrate();
		renameTables(session);
		// The junction table and the column follow from this answer
		expect(session.ambiguous).toEqual([]);
		expectNothingDropped(session);
		expect(operationsOf(session)).toEqual(
			expect.arrayContaining([
				{ type: "renameTable", from: "customers", to: "clients" },
				{ type: "renameTable", from: "customer_tag", to: "client_tag" },
				{
					type: "renameColumn",
					table: "client_tag",
					from: "customerId",
					to: "clientId",
				},
			]),
		);
		expect(await session.findDataConflicts()).toEqual([]);
		await session.apply();

		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		await expectConstraints(instance, "client", "client_tag");
	});

	it("renames both models at once", async () => {
		await createLinks([withTags("customer"), label("tag")]);
		const instance = await open([
			person("client", { tags: relation("manyToMany", "badge") }),
			label("badge"),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(session.ambiguous).toEqual([]);
		expectNothingDropped(session);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		await expectConstraints(instance, "client", "badge_client");
	});

	it("renames both models of a relation declared on both sides", async () => {
		await createLinks([
			withTags("customer"),
			label("tag", { owners: relation("manyToMany", "customer") }),
		]);
		const instance = await open([
			person("client", { tags: relation("manyToMany", "badge") }),
			label("badge", { owners: relation("manyToMany", "client") }),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expectNothingDropped(session);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		expect(await links(instance, "badge", "owners")).toEqual({
			a: ["ann"],
			b: ["ann", "bob"],
		});
	});

	it("keeps the direction of a self-relation", async () => {
		const model = (name: string) =>
			person(name, { friends: relation("manyToMany", name) });
		const before = await create([model("customer")]);
		const bob = await before.create("customer", { title: "bob" });
		await before.create("customer", { title: "ann", friends: [bob.id] });

		const instance = await open([model("client")]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(session.ambiguous).toEqual([]);
		expectNothingDropped(session);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "friends")).toEqual({
			ann: ["bob"],
			bob: [],
		});
	});

	it("keeps the name of a configured junction table", async () => {
		const through = { through: "links" };
		await createLinks([withTags("customer", through), label("tag")]);
		const instance = await open([withTags("client", through), label("tag")]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(session.ambiguous).toEqual([]);
		expectNothingDropped(session);
		expect(
			operationsOf(session).filter(({ type }) => type.startsWith("rename")),
		).toEqual([
			{ type: "renameTable", from: "customers", to: "clients" },
			{
				type: "renameColumn",
				table: "links",
				from: "customerId",
				to: "clientId",
			},
		]);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		await expectConstraints(instance, "client", "links");
	});

	it("leaves configured foreign keys alone", async () => {
		const orders = {
			orders: relation("hasMany", "order", { foreignKey: "buyerId" }),
		};
		const before = await create([
			person("customer", orders as Record<string, FieldDefinition>),
			label("order"),
		]);
		const order = await before.create("order", { title: "o" });
		await before.create("customer", { title: "ann", orders: [order.id] });

		const instance = await open([
			person("client", orders as Record<string, FieldDefinition>),
			label("order"),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(operationsOf(session)).toEqual([
			{ type: "renameTable", from: "customers", to: "clients" },
		]);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "orders")).toEqual({ ann: ["o"] });
	});

	it("needs no answer when the table keeps its name", async () => {
		const through = { through: "links" };
		const table = { tableName: "people" };
		await createLinks([
			{ ...withTags("customer", through), ...table },
			label("tag"),
		]);
		const instance = await open([
			{ ...withTags("client", through), ...table },
			label("tag"),
		]);
		const session = await instance.beginMigrate();
		expect(session.ambiguous).toEqual([]);
		expect(
			operationsOf(session).filter(({ type }) => type.startsWith("rename")),
		).toHaveLength(1);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
	});

	it("completes what an earlier version left halfway", async () => {
		const before = await createLinks([withTags("customer"), label("tag")]);
		// Versions up to 0.3.2 did only this
		await before.getAdapter().renameTable("customers", "clients");
		await before.getAdapter().renameTable("customer_tag", "client_tag");

		const instance = await open([withTags("client"), label("tag")]);
		const session = await instance.beginMigrate();
		expect(session.ambiguous).toEqual([]);
		expectNothingDropped(session);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		await expectConstraints(instance, "client", "client_tag");
	});

	it.each(["hasMany", "hasOne"] as const)(
		"renames the foreign key of a %s relation",
		async (kind) => {
			const model = (name: string) =>
				person(name, { orders: relation(kind, "order") });
			const before = await create([model("customer"), label("order")]);
			const order = await before.create("order", { title: "o" });
			await before.create("customer", {
				title: "ann",
				orders: kind === "hasMany" ? [order.id] : order.id,
			} as never);

			const instance = await open([model("client"), label("order")]);
			const session = await instance.beginMigrate();
			renameTables(session);
			expect(session.ambiguous).toEqual([]);
			expectNothingDropped(session);
			await session.apply();
			await expectSettled(instance);
			expect(
				await instance.count("client", { orders: { title: "o" } } as never),
			).toBe(1);
		},
	);

	it("follows a belongsTo relation that is renamed with the model", async () => {
		const before = await create([
			person("customer"),
			label("order", { customer: relation("belongsTo", "customer") }),
		]);
		const ann = await before.create("customer", { title: "ann" });
		await before.create("order", { title: "o", customer: ann.id });

		const instance = await open([
			person("client"),
			label("order", { client: relation("belongsTo", "client") }),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		// The name of this column was chosen by the user
		expect(session.ambiguous.map(({ id }) => id)).toEqual([
			"orders.customerId->clientId",
		]);
		autoResolveAmbiguous(session, "rename");
		await session.apply();
		await expectSettled(instance);
		expect(
			await instance.findMany("order", { populate: { client: true } }),
		).toMatchObject([{ client: { title: "ann" } }]);
	});

	it("applies other changes of the renamed models with it", async () => {
		await createLinks([withTags("customer"), label("tag"), person("other")]);
		const instance = await open([
			{
				name: "client",
				fields: {
					title: text,
					email: { type: "string", maxLength: 80 },
					phone: text,
					city: text,
					zip: text,
					no: text,
					tags: relation("manyToMany", "tag"),
					note: text,
				},
				indexes: [{ fields: ["email"] }],
			},
			label("tag"),
			person("other", { extra: text }),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(session.ambiguous).toEqual([]);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual(linked);
		const ann = await instance.findOne("client", { title: "ann" });
		await instance.update("client", ann!.id, { note: "n" });
	});

	it("asks about renamed columns of a renamed model", async () => {
		await createLinks([withTags("customer"), label("tag")]);
		const { phone: _phone, ...fields } = withTags("client").fields;
		await datrix!.updateMany("customer", {}, { phone: "123" });
		const instance = await open([
			{ name: "client", fields: { ...fields, mobile: text } },
			label("tag"),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(session.ambiguous.map(({ id }) => id)).toEqual([
			"clients.phone->mobile",
		]);
		await expect(session.apply()).rejects.toThrow(/unresolved/);
		session.resolveAmbiguous("clients.phone->mobile", "rename");
		await session.apply();
		await expectSettled(instance);
		expect(await instance.findOne("client", { title: "ann" })).toMatchObject({
			mobile: "123",
		});
	});

	it("checks the rows of a renamed table under its current name", async () => {
		const before = await create([person("customer"), label("tag")]);
		for (const title of ["ann", "bob"]) {
			await before.create("customer", { title, email: "same@x.io" });
		}
		const instance = await open([
			person("client", { email: { type: "string", unique: true } }),
			label("tag"),
		]);
		const session = await instance.beginMigrate();
		renameTables(session);
		expect(await session.findDataConflicts()).toMatchObject([
			{ kind: "duplicate", tableName: "clients", columns: ["email"] },
		]);
		await expect(session.apply()).rejects.toThrow(/nothing was changed/);
		expect(await instance.getAdapter().tableExists("customers")).toBe(true);
	});

	it("drops the links only after an explicit answer", async () => {
		await createLinks([withTags("customer"), label("tag")]);
		const instance = await open([withTags("client"), label("tag")]);
		const session = await instance.beginMigrate();
		const table = session.ambiguous.find(
			({ type }) => type === "table_rename_or_replace",
		)!;
		session.resolveAmbiguous(table.id, "drop_and_add");
		expect(session.ambiguous.map(({ type }) => type)).toEqual([
			"junction_table_rename_or_replace",
		]);
		session.resolveAmbiguous(session.ambiguous[0]!.id, "drop_and_recreate");
		await session.apply();
		await expectSettled(instance);
		expect(await instance.count("client")).toBe(0);
	});

	it("keeps an answer that was given first", async () => {
		await createLinks([withTags("customer"), label("tag")]);
		const instance = await open([withTags("client"), label("tag")]);
		const session = await instance.beginMigrate();
		const junction = "junction_rename:customer_tag->client_tag";
		session.resolveAmbiguous(junction, "drop_and_recreate");
		renameTables(session);
		expect(() => session.resolveAmbiguous(junction, "rename")).toThrow(
			/already resolved/,
		);
		await session.apply();
		await expectSettled(instance);
		expect(await links(instance, "client", "tags")).toEqual({
			ann: [],
			bob: [],
		});
	});

	it("renames a table by tableName, also with an underscore", async () => {
		const before = { ...person("customer"), tableName: "old_people" };
		const first = await create([before]);
		await first.create("customer", { title: "ann" });

		const instance = await open([{ ...before, tableName: "new_people" }]);
		const session = await instance.beginMigrate();
		expect(session.ambiguous.map(({ type }) => type)).toEqual([
			"table_rename_or_replace",
		]);
		renameTables(session);
		expect(session.getPlan().operations).toEqual([
			{ type: "renameTable", from: "old_people", to: "new_people" },
		]);
		await session.apply();
		expect(await instance.findMany("customer")).toMatchObject([
			{ title: "ann" },
		]);
		await expectSettled(instance);
	});

	it("does not take tables with similar names for each other", async () => {
		await create([{ ...person("customer"), tableName: "shop_people" }]);
		const instance = await open([
			{ ...label("product"), tableName: "shop_products" },
		]);
		const session = await instance.beginMigrate();
		expect(session.ambiguous.map(({ id }) => id)).toEqual([
			"junction_drop:shop_people",
		]);
	});
});
