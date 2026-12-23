/**
 * Tables whose foreign keys form a circle.
 *
 * Core creates them without the references that close the circle and adds
 * those afterwards. The result must not differ from tables created directly.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose } from "@datrix/core";
import type { Datrix, FieldDefinition, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { applyMigration, dropAllTables } from "./setup/helpers";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";
const isSQL = isMySQL || adapterType === "postgres";

type Relation = Extract<FieldDefinition, { type: "relation" }>;

const belongsTo = (
	model: string,
	options: Partial<Relation> = {},
): FieldDefinition => ({
	type: "relation",
	kind: "belongsTo",
	model,
	...options,
});

const hasMany = (model: string, foreignKey: string): FieldDefinition => ({
	type: "relation",
	kind: "hasMany",
	model,
	foreignKey,
});

const schema = (
	name: string,
	relations: Record<string, FieldDefinition> = {},
): SchemaDefinition => ({
	name,
	fields: { title: { type: "string" }, ...relations },
});

/** What a schema with both a single and a multiple `file` field results in */
const media = schema("media");
const article = schema("article", {
	cover: belongsTo("media"),
	gallery: hasMany("media", "articleId"),
});

/** a → b → c → a, `leaf` points at the circle, the circle points at `root` */
const ring = [
	schema("leaf", { a: belongsTo("ringA") }),
	schema("ringA", { b: belongsTo("ringB"), root: belongsTo("root") }),
	schema("ringB", { c: belongsTo("ringC") }),
	schema("ringC", { a: belongsTo("ringA") }),
	schema("root"),
];

describe("Circular foreign keys", () => {
	const tmpDir = getTmpDir("circular_references");
	let datrix: Datrix | undefined;

	afterEach(async () => {
		await datrix?.shutdown();
		datrix = undefined;
	});

	async function open(
		schemas: SchemaDefinition[],
		fresh = false,
	): Promise<Datrix> {
		await datrix?.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, !fresh);
		if (fresh) await dropAllTables(datrix.getAdapter());
		return datrix;
	}

	/** `_datrix` and the constraints are what a direct CREATE TABLE leaves */
	async function expectInSync(instance: Datrix): Promise<void> {
		const adapter = instance.getAdapter();
		for (const expected of instance.getSchemas().getAll()) {
			if (expected.name.startsWith("_datrix")) continue;
			const table = expected.tableName!;
			expect(await adapter.getTableSchema(table)).toEqual(
				JSON.parse(JSON.stringify(expected)),
			);

			const foreignKeys = adapter.inspector?.foreignKeys;
			if (!foreignKeys) continue;
			const references = Object.entries(expected.fields)
				.filter(([, field]) => "references" in field && field.references)
				.map(([column]) => column);
			const physical = await foreignKeys.list(table);
			expect(physical.map((fk) => fk.column).sort()).toEqual(references.sort());
		}

		if (isSQL) expect((await idColumnTypes(instance)).size).toBe(1);

		expect((await diagnose(instance)).flatMap((r) => r.issues)).toEqual([]);
		expect((await instance.beginMigrate()).hasChanges()).toBe(false);
	}

	/** Type of every id and foreign key column */
	async function idColumnTypes(instance: Datrix): Promise<Set<string>> {
		const result = await instance
			.getAdapter()
			.executeRawQuery<{ type: string }>(
				`SELECT DATA_TYPE AS "type" FROM information_schema.columns
				 WHERE table_schema = ${isMySQL ? "DATABASE()" : "'public'"}
				   AND table_name NOT LIKE '%datrix%'
				   AND (column_name = 'id' OR column_name LIKE '%Id')`,
				[],
			);
		return new Set(result.rows.map((row) => row.type));
	}

	async function migrate(
		schemas: SchemaDefinition[],
		fresh = false,
	): Promise<Datrix> {
		const instance = await open(schemas, fresh);
		const session = await instance.beginMigrate();
		if (session.ambiguous.length > 0) await applyMigration(session);
		else {
			const results = await session.apply();
			expect(results.flatMap((r) => r.warnings ?? [])).toEqual([]);
		}
		await expectInSync(instance);
		return instance;
	}

	const preview = async (instance: Datrix) =>
		(await instance.beginMigrate()).preview();

	it("creates two tables that point at each other", async () => {
		const instance = await migrate([article, media], true);

		const cover = await instance.create("media", { title: "cover" });
		const image = await instance.create("media", { title: "image" });
		const created = await instance.create("article", {
			title: "a",
			cover: cover.id,
			gallery: [image.id],
		} as never);
		const found = await instance.findById("article", created.id, {
			populate: { cover: true, gallery: true },
		} as never);
		expect(found).toMatchObject({
			cover: { title: "cover" },
			gallery: [{ title: "image" }],
		});
	});

	it("creates a longer circle in any schema order", async () => {
		await migrate(ring, true);
		await migrate([...ring].reverse(), true);
	});

	it("defers one reference per circle", async () => {
		const instance = await open(
			[...ring, article, media, schema("tag", { parent: belongsTo("tag") })],
			true,
		);
		const operations = await preview(instance);
		const creates = operations.filter((op) => op.type === "createTable");
		const alters = operations.filter((op) => op.type === "alterTable");
		expect(alters).toHaveLength(2);
		expect(operations).toEqual([...creates, ...alters]);

		await (await instance.beginMigrate()).apply();
		await expectInSync(instance);
	});

	it("leaves schemas without a circle as they are", async () => {
		const instance = await open(
			[
				schema("comment", {
					post: belongsTo("post"),
					parent: belongsTo("comment"),
				}),
				schema("post", {
					author: belongsTo("author"),
					tags: {
						type: "relation",
						kind: "manyToMany",
						model: "tag",
					},
				}),
				schema("author"),
				schema("tag"),
			],
			true,
		);
		const schemas = instance
			.getSchemas()
			.getAll()
			.filter((s) => !s.name.startsWith("_datrix"));
		expect(await preview(instance)).toEqual(
			schemas.map((s) => ({ type: "createTable", schema: s })),
		);
	});

	it("closes a circle between new and existing tables", async () => {
		await migrate([schema("article")], true);
		await datrix!.create("article", { title: "old" });
		await migrate([article, media]);
		expect(await datrix!.count("article")).toBe(1);
	});

	it("extends an existing table to a longer circle", async () => {
		for (const existing of ["ringA", "ringB", "ringC"]) {
			await migrate([schema(existing)], true);
			await migrate(ring);
		}
	});

	it("adds a circle next to tables with data", async () => {
		await migrate([article, media], true);
		await datrix!.create("article", { title: "old" });
		await migrate([article, media, ...ring]);
		expect(await datrix!.count("article")).toBe(1);
	});

	it("keeps required and onDelete", async () => {
		for (const reverse of [false, true]) {
			const schemas = [
				schema("team", { lead: belongsTo("member", { onDelete: "setNull" }) }),
				schema("member", {
					team: belongsTo("team", { required: true, onDelete: "cascade" }),
				}),
			];
			if (reverse) schemas.reverse();
			const instance = await migrate(schemas, true);

			const team = await instance.create("team", { title: "t" });
			const member = await instance.create("member", {
				title: "m",
				team: team.id,
			} as never);
			await instance.update("team", team.id, { lead: member.id } as never);
			await expect(instance.create("member", { title: "x" })).rejects.toThrow();

			await instance.delete("member", member.id);
			expect(
				await instance.findById("team", team.id, {
					populate: { lead: true },
				} as never),
			).toMatchObject({ title: "t", lead: null });

			await instance.create("member", { title: "m2", team: team.id } as never);
			await instance.delete("team", team.id);
			expect(await instance.count("member")).toBe(0);
		}
	});

	describe("interrupted migration", () => {
		type Step = "createTable" | "alterTable" | "dropTable";

		/** Let the given call of a step fail, as a lost connection would */
		function failAt(instance: Datrix, step: Step, call: number): () => void {
			const adapter = instance.getAdapter();
			let calls = 0;
			const failing =
				<A extends unknown[]>(original: (...args: A) => Promise<void>) =>
				async (...args: A): Promise<void> => {
					if (++calls === call) throw new Error("connection lost");
					return original(...args);
				};

			if (step !== "alterTable") {
				adapter[step] = failing(adapter[step].bind(adapter));
				return () => Reflect.deleteProperty(adapter, step);
			}
			const begin = adapter.beginTransaction.bind(adapter);
			adapter.beginTransaction = async () => {
				const tx = await begin();
				tx.alterTable = failing(tx.alterTable.bind(tx));
				return tx;
			};
			return () => Reflect.deleteProperty(adapter, "beginTransaction");
		}

		/** `_datrix` never lists a foreign key the database does not have */
		async function expectNoFalseClaims(instance: Datrix): Promise<void> {
			const issues = (await diagnose(instance)).flatMap((r) => r.issues);
			expect(issues).toEqual([]);
		}

		// Three circles, so that something can fail between two of them
		const circles = [
			...ring,
			article,
			media,
			schema("left", { right: belongsTo("right") }),
			schema("right", { left: belongsTo("left") }),
		];

		it.each([
			["createTable", 1],
			["createTable", 3],
			["createTable", 5],
			["createTable", circles.length],
			["alterTable", 1],
			["alterTable", 2],
			["alterTable", 3],
		] as const)(
			"is completed after a failure at %s #%i",
			async (step, call) => {
				const instance = await open(circles, true);
				// Creates the history table, which must not count as a call
				const session = await instance.beginMigrate();
				const restore = failAt(instance, step, call);
				await expect(session.apply()).rejects.toThrow(/connection lost/);
				restore();
				await expectNoFalseClaims(instance);

				await migrate(circles);
			},
		);

		it.each(["alterTable", "dropTable"] as const)(
			"is completed after a failure at %s while dropping the circle",
			async (step) => {
				await migrate([schema("other"), ...ring], true);
				const instance = await open([schema("other")]);

				const session = await instance.beginMigrate();
				for (const change of session.ambiguous) {
					session.resolveAmbiguous(
						change.id,
						change.possibleActions.at(-1)!.type,
					);
				}
				const restore = failAt(instance, step, 1);
				if (step === "alterTable") {
					await expect(session.apply()).rejects.toThrow(/connection lost/);
				} else {
					// A failed drop is only a warning: nothing depends on the table
					const [result] = await session.apply();
					expect(result!.warnings?.join()).toMatch(/connection lost/);
				}
				restore();

				await migrate([schema("other")]);
			},
		);
	});

	it("drops tables that form a circle", async () => {
		const keep = schema("other");
		await migrate([keep, article, media, ...ring], true);
		const tables = datrix!
			.getSchemas()
			.getAll()
			.map((s) => s.tableName!)
			.filter((t) => !t.startsWith("_datrix") && t !== "others");
		expect(tables).toHaveLength(7);

		await migrate([keep]);
		for (const table of tables) {
			expect(await datrix!.getAdapter().tableExists(table)).toBe(false);
		}
	});

	it("drops one side of a circle", async () => {
		await migrate([article, media], true);
		await migrate([schema("article")]);
		expect(await datrix!.getAdapter().tableExists("media")).toBe(false);
	});
});
