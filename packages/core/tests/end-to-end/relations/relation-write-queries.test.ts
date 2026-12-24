/**
 * How many queries core sends to the adapter for a relation write: the same
 * ones on every database, and none that is not needed.
 *
 * Queries an adapter runs on its own are not counted, see `counted`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import type { DatabaseAdapter, QueryRunner } from "../../../src/types/adapter";
import fs from "node:fs/promises";
import { getMissingId, getTestEnv, getTmpDir } from "../setup";

const named = { name: { type: "string", required: true } } as const;
const unique = {
	name: { type: "string", required: true, unique: true },
} as const;
const text = { text: { type: "string" } } as const;
const itemId = "itemId";
const owner = {
	type: "relation",
	kind: "belongsTo",
	model: "item",
	required: true,
} as const;

const schemas = [
	defineSchema({
		name: "team",
		fields: {
			...named,
			...text,
			items: { type: "relation", kind: "hasMany", model: "item" },
		},
	}),
	defineSchema({
		name: "item",
		fields: {
			...unique,
			team: { type: "relation", kind: "belongsTo", model: "team" },
			bolts: {
				type: "relation",
				kind: "hasMany",
				model: "bolt",
				foreignKey: itemId,
			},
			seal: {
				type: "relation",
				kind: "hasOne",
				model: "seal",
				foreignKey: itemId,
			},
		},
	}),
	defineSchema({ name: "bolt", fields: { ...unique, item: owner } }),
	defineSchema({ name: "seal", fields: { ...unique, item: owner } }),
	defineSchema({
		name: "leaf",
		fields: {
			...named,
			up: {
				type: "relation",
				kind: "belongsTo",
				model: "leaf",
				onDelete: "cascade",
			},
			on: {
				type: "relation",
				kind: "belongsTo",
				model: "leaf",
				foreignKey: "onId",
			},
			parts: {
				type: "relation",
				kind: "hasMany",
				model: "leaf",
				foreignKey: "onId",
			},
		},
	}),
	defineSchema({
		name: "tag",
		fields: {
			...unique,
			items: { type: "relation", kind: "manyToMany", model: "item" },
		},
	}),
	// They take each other along
	...(["hub", "rim"] as const).map((name) =>
		defineSchema({
			name,
			fields: {
				...named,
				next: {
					type: "relation",
					kind: "belongsTo",
					model: name === "hub" ? "rim" : "hub",
					onDelete: "cascade",
				},
			},
		}),
	),
];

type Row = Record<string, unknown>;
type Ids = Record<string, DatrixId>;
/** Records by model, each as `name`, `name>name of the linked record` */
type State = Record<string, string>;

const LINKS: Record<string, readonly [column: string, target: string][]> = {
	team: [],
	item: [["teamId", "team"]],
	bolt: [["itemId", "item"]],
	seal: [["itemId", "item"]],
	leaf: [
		["upId", "leaf"],
		["onId", "leaf"],
	],
	hub: [["nextId", "rim"]],
	rim: [["nextId", "hub"]],
};

const START: State = {
	team: "t1 t2 t3",
	item: "none one>t1 two>t2",
	bolt: "b1>one b2>two b3>two",
	seal: "s1>one",
	leaf: "",
	hub: "",
	rim: "",
};
const NOT_VALID = "VALIDATION_FAILED";
const NOT_LINKED = "RECORD_NOT_FOUND";
const FOREIGN_KEY = "ADAPTER_FOREIGN_KEY_CONSTRAINT";

describe("Queries of relation writes", () => {
	const tmpDir = getTmpDir("relation_write_queries");
	let datrix: Datrix;
	let adapter: DatabaseAdapter;
	let calls: string[] = [];
	/** Ids by name */
	let ids: Ids = {};

	/** Logs what core asks for; the target keeps its own `this` */
	const counted = <T extends QueryRunner>(runner: T): T =>
		new Proxy(runner, {
			get(target, key) {
				const value = Reflect.get(target, key, target);
				if (typeof value !== "function") return value;
				if (key === "executeQuery") {
					return (query: { type: string; table: string }) => {
						const model = datrix.getSchemas().findModelByTableName(query.table);
						calls.push(`${query.type} ${model}`);
						return target.executeQuery(query as never);
					};
				}
				if (key === "beginTransaction") {
					return async () => counted(await value.call(target));
				}
				return value.bind(target);
			},
		});

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const env = await getTestEnv(tmpDir);
		adapter = env.adapter;
		const { idType } = env;
		datrix = await defineConfig(() => ({
			adapter: counted(adapter),
			idType,
			schemas,
		}))();
		await (await datrix.beginMigrate()).apply();
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const table = (model: string) => datrix.getSchemas().get(model)!.tableName!;

	const insert = async (model: string, rows: Row[]) => {
		const created = await datrix.raw.createMany(model, rows as never[]);
		for (const row of created as unknown as Row[]) {
			ids[row["name"] as string] = row["id"] as DatrixId;
		}
	};

	beforeEach(async () => {
		ids = {};
		for (const model of [
			"tag",
			"bolt",
			"seal",
			"item",
			"team",
			"leaf",
			"hub",
			"rim",
		]) {
			await adapter.executeQuery({
				type: "delete",
				table: table(model),
			} as never);
		}
		await insert("team", [{ name: "t1" }, { name: "t2" }, { name: "t3" }]);
		await insert("item", [
			{ name: "none" },
			{ name: "one", team: ids["t1"] },
			{ name: "two", team: ids["t2"] },
		]);
		await insert("bolt", [
			{ name: "b1", item: ids["one"] },
			{ name: "b2", item: ids["two"] },
			{ name: "b3", item: ids["two"] },
		]);
		await insert("seal", [{ name: "s1", item: ids["one"] }]);
		calls = [];
	});

	/** All records with their links, read without core */
	const readState = async (): Promise<State> => {
		const rows: Record<string, readonly Row[]> = {};
		for (const [model, links] of Object.entries(LINKS)) {
			const result = await adapter.executeQuery({
				type: "select",
				table: table(model),
				select: [
					"id",
					"name",
					...(model === "team" ? ["text"] : []),
					...links.map(([column]) => column),
				],
			} as never);
			rows[model] = result.rows as unknown as Row[];
		}
		const nameOf = (model: string, id: unknown) =>
			rows[model]!.find((row) => row["id"] === id)?.["name"] ?? `missing ${id}`;
		return Object.fromEntries(
			Object.entries(LINKS).map(([model, links]) => [
				model,
				rows[model]!.map((row) =>
					[
						`${row["name"]}${row["text"] ? "*" : ""}`,
						...links
							.filter(([column]) => row[column] != null)
							.map(([column, target]) => nameOf(target, row[column])),
					].join(">"),
				)
					.sort()
					.join(" "),
			]),
		);
	};

	/** Junction rows as `name of the tag>name of the item`, read without core */
	const readLinks = async (): Promise<string> => {
		const read = async (model: string, select: readonly string[]) => {
			const { rows } = await adapter.executeQuery({
				type: "select",
				table: table(model),
				select,
			} as never);
			return rows as unknown as Row[];
		};
		const tags = await read("tag", ["id", "name"]);
		const items = await read("item", ["id", "name"]);
		const nameOf = (rows: Row[], id: unknown) =>
			rows.find((row) => row["id"] === id)?.["name"] ?? `missing ${id}`;
		return (await read("item_tag", ["tagId", "itemId"]))
			.map(
				(row) =>
					`${nameOf(tags, row["tagId"])}>${nameOf(items, row["itemId"])}`,
			)
			.sort()
			.join(" ");
	};

	type Case = readonly [
		title: string,
		write: () => Promise<unknown>,
		calls: readonly string[],
		/** What is not as before, or the code of the error */
		result: State | string,
	];

	const check = async (
		[, write, expected, result]: Case,
		before: State = {},
	) => {
		let code = "no error";
		try {
			await write();
		} catch (error) {
			code = (error as { code: string }).code;
		}
		expect(code).toBe(typeof result === "string" ? result : "no error");
		expect(calls).toEqual(expected);
		expect(await readState()).toEqual({
			...START,
			...before,
			...(typeof result === "object" && result),
		});
	};

	const create = (model: string, data: unknown) =>
		datrix.create(model, data as never);
	const update = (model: string, name: string, data: unknown) =>
		datrix.update(model, ids[name]!, data as never);
	const updateItems = (names: readonly string[], data: unknown) =>
		datrix.updateMany("item", { name: { $in: names } } as never, data as never);
	const upsertItems = (names: readonly string[], data: Row) =>
		datrix.upsertMany(
			"item",
			names.map((name) => ({ name, ...data })) as never[],
			{ conflictOn: ["name"] } as never,
		);
	const change = (name: string) => ({
		where: { id: ids[name] },
		data: { text: "changed" },
	});
	const N1 = { name: "n1" };
	const N2 = { name: "n2" };

	describe("records created with their foreign key", () => {
		const CASES: readonly Case[] = [
			[
				"hasOne of a new record",
				() => create("item", { name: "new", seal: { create: N1 } }),
				["insert item", "insert seal", "select item"],
				{ item: "new none one>t1 two>t2", seal: "n1>new s1>one" },
			],
			[
				"hasMany of a new record",
				() => create("item", { name: "new", bolts: { create: [N1, N2] } }),
				["insert item", "insert bolt", "select item"],
				{
					item: "new none one>t1 two>t2",
					bolt: "b1>one b2>two b3>two n1>new n2>new",
				},
			],
			[
				"hasMany of a new record, with connect",
				() =>
					create("item", {
						name: "new",
						bolts: { create: N1, connect: ids["b1"] },
					}),
				["insert item", "insert bolt", "update bolt", "select item"],
				{
					item: "new none one>t1 two>t2",
					bolt: "b1>new b2>two b3>two n1>new",
				},
			],
			[
				"hasMany of a new record, with set",
				() =>
					create("item", {
						name: "new",
						bolts: { create: N1, set: [ids["b1"]] },
					}),
				["insert item", "insert bolt", "update bolt", "select item"],
				{
					item: "new none one>t1 two>t2",
					bolt: "b1>new b2>two b3>two n1>new",
				},
			],
			[
				"existing hasOne of a new record",
				() => create("item", { name: "new", seal: ids["s1"] }),
				["insert item", "update seal", "select item"],
				{ item: "new none one>t1 two>t2", seal: "s1>new" },
			],
			[
				"hasOne of several new records",
				() =>
					datrix.createMany(
						"item",
						["new", "newer"].map((name) => ({
							name,
							seal: { create: N1 },
						})) as never[],
					),
				["insert item", "insert seal", "select item"],
				{ item: "new newer none one>t1 two>t2", seal: "n1>newer s1>one" },
			],
			[
				"hasMany and connect of several new records",
				() =>
					datrix.createMany(
						"item",
						["new", "newer"].map((name) => ({
							name,
							bolts: { create: N1, connect: ids["b1"] },
						})) as never[],
					),
				[
					"insert item",
					"insert bolt",
					"update bolt",
					"update bolt",
					"select item",
				],
				{
					item: "new newer none one>t1 two>t2",
					bolt: "b1>newer b2>two b3>two n1>newer",
				},
			],
			[
				"on a deeper level",
				() =>
					create("team", {
						name: "new",
						items: {
							create: {
								name: "deep",
								bolts: { create: [N1, N2] },
								seal: { create: N1 },
							},
						},
					}),
				[
					"insert team",
					"insert item",
					"insert bolt",
					"insert seal",
					"update item",
					"select team",
				],
				{
					team: "new t1 t2 t3",
					item: "deep>new none one>t1 two>t2",
					bolt: "b1>one b2>two b3>two n1>deep n2>deep",
					seal: "n1>deep s1>one",
				},
			],
			[
				"hasOne of a record without one",
				() => update("item", "none", { seal: { create: N1 } }),
				["update item", "select seal", "insert seal", "select item"],
				{ seal: "n1>none s1>one" },
			],
			[
				"hasOne of a record that has one",
				() => update("item", "one", { seal: { create: N1 } }),
				["update item", "select seal"],
				NOT_VALID,
			],
			[
				"hasOne in place of a deleted one",
				() => update("item", "one", { seal: { create: N1, delete: true } }),
				["update item", "delete seal", "insert seal", "select item"],
				{ seal: "n1>one" },
			],
			[
				"hasOne of several records, one has one",
				() => updateItems(["one", "none"], { seal: { create: N1 } }),
				// The order of the records is up to the database
				expect.arrayContaining(["update item", "select seal"]) as never,
				NOT_VALID,
			],
			[
				"hasMany of a record",
				() => update("item", "one", { bolts: { create: N1 } }),
				["update item", "insert bolt", "select item"],
				{ bolt: "b1>one b2>two b3>two n1>one" },
			],
			[
				"hasMany of a record, with set",
				() =>
					update("item", "two", {
						bolts: { create: N1, set: [ids["b2"], ids["b3"], ids["b1"]] },
					}),
				[
					"update item",
					"insert bolt",
					"select bolt",
					"update bolt",
					"select item",
				],
				{ bolt: "b1>two b2>two b3>two n1>two" },
			],
			[
				"hasMany of a record, with set that leaves one out",
				() =>
					update("item", "two", { bolts: { create: N1, set: [ids["b2"]] } }),
				["update item", "insert bolt", "select bolt"],
				NOT_VALID,
			],
			[
				"hasOne, upsert of a new record",
				() => upsertItems(["new"], { seal: { create: N1 } }),
				["upsert item", "insert seal", "select item"],
				{ item: "new none one>t1 two>t2", seal: "n1>new s1>one" },
			],
			[
				"hasOne, upsert of a record without one",
				() => upsertItems(["none"], { seal: { create: N1 } }),
				["upsert item", "select seal", "insert seal", "select item"],
				{ seal: "n1>none s1>one" },
			],
			[
				"hasOne, upsert of a record that has one",
				() => upsertItems(["one"], { seal: { create: N1 } }),
				["upsert item", "select seal"],
				NOT_VALID,
			],
		];
		it.each(CASES)("%s", async (...args) => check(args));

		it("belong to the last one of several existing records", async () => {
			await updateItems(["one", "two"], { bolts: { create: N1 } });
			expect(calls).toEqual(["update item", "insert bolt", "select item"]);
			expect(
				["one", "two"].map((name) => ({
					...START,
					bolt: `b1>one b2>two b3>two n1>${name}`,
				})),
			).toContainEqual(await readState());
		});

		it("belong to the last one of new and existing records", async () => {
			await upsertItems(["new", "none"], { seal: { create: N1 } });
			expect([...calls].sort()).toEqual([
				"insert seal",
				"select item",
				"select seal",
				"upsert item",
			]);
			expect(
				["new", "none"].map((name) => ({
					...START,
					item: "new none one>t1 two>t2",
					seal: `n1>${name} s1>one`,
				})),
			).toContainEqual(await readState());
		});
	});

	describe("belongsTo of existing records", () => {
		const CASES: readonly Case[] = [
			[
				"id",
				() => updateItems(["none", "one", "two"], { team: ids["t3"] }),
				["update item", "select item"],
				{ item: "none>t3 one>t3 two>t3" },
			],
			[
				"null",
				() => updateItems(["none", "one", "two"], { team: null }),
				["update item", "select item"],
				{ item: "none one two" },
			],
			[
				"create",
				() => updateItems(["none", "one", "two"], { team: { create: N1 } }),
				["update item", "insert team", "update item", "select item"],
				{ team: "n1 t1 t2 t3", item: "none>n1 one>n1 two>n1" },
			],
			[
				"create, no record matches",
				() => updateItems(["other"], { team: { create: N1 } }),
				["update item"],
				{},
			],
			[
				"create and delete, no record matches",
				() => updateItems(["other"], { team: { create: N1, delete: true } }),
				["select item"],
				{},
			],
			[
				"delete",
				() => updateItems(["none", "one", "two"], { team: { delete: true } }),
				["update item", "select item", "delete team", "select item"],
				{ team: "t3", item: "none one two" },
			],
			[
				"delete, no link",
				() => updateItems(["none"], { team: { delete: true } }),
				["update item", "select item", "select item"],
				{},
			],
			[
				"connect and delete",
				() =>
					updateItems(["none", "one", "two"], {
						team: { connect: ids["t2"], delete: true },
					}),
				["select item", "update item", "delete team", "select item"],
				{ team: "t2 t3", item: "none>t2 one>t2 two>t2" },
			],
			[
				"create and delete by id",
				() =>
					update("item", "one", { team: { create: N1, delete: ids["t1"] } }),
				[
					"select item",
					"insert team",
					"update item",
					"delete team",
					"select item",
				],
				{ team: "n1 t2 t3", item: "none one>n1 two>t2" },
			],
			[
				"create and delete of another one",
				() =>
					update("item", "one", { team: { create: N1, delete: ids["t2"] } }),
				["select item", "insert team", "update item", "delete team"],
				NOT_LINKED,
			],
			[
				"connect and update",
				() =>
					updateItems(["none", "one"], {
						team: { connect: ids["t3"], update: change("t3") },
					}),
				["update item", "update team", "select item"],
				{ team: "t1 t2 t3*", item: "none>t3 one>t3 two>t2" },
			],
			[
				"set and update of the old one",
				() =>
					update("item", "one", {
						team: { set: ids["t3"], update: change("t1") },
					}),
				["select item", "update item", "update team", "select item"],
				{ team: "t1* t2 t3", item: "none one>t3 two>t2" },
			],
			[
				"disconnect and update",
				() =>
					update("item", "one", {
						team: { disconnect: true, update: change("t1") },
					}),
				["select item", "update item", "update team", "select item"],
				{ team: "t1* t2 t3", item: "none one two>t2" },
			],
			[
				"update",
				() => update("item", "one", { team: { update: change("t1") } }),
				["update item", "select item", "update team", "select item"],
				{ team: "t1* t2 t3" },
			],
			[
				"connect missing and delete",
				() =>
					update("item", "one", {
						team: { connect: getMissingId(), delete: true },
					}),
				["select item", "update item"],
				FOREIGN_KEY,
			],
			[
				"with fields of the record",
				() =>
					update("item", "one", {
						name: "first",
						team: { create: N1, delete: true },
					}),
				[
					"select item",
					"insert team",
					"update item",
					"delete team",
					"select item",
				],
				{
					team: "n1 t2 t3",
					item: "first>n1 none two>t2",
					bolt: "b1>first b2>two b3>two",
					seal: "s1>first",
				},
			],
			[
				"create, of a related record",
				() =>
					update("bolt", "b1", {
						item: {
							update: {
								where: { id: ids["one"] },
								data: { team: { create: N1 } },
							},
						},
					}),
				[
					"update bolt",
					"select bolt",
					"update item",
					"insert team",
					"update item",
					"select bolt",
				],
				{ team: "n1 t1 t2 t3", item: "none one>n1 two>t2" },
			],
			[
				"connect and delete, of a related record",
				() =>
					update("bolt", "b1", {
						item: {
							update: {
								where: { id: ids["one"] },
								data: { team: { connect: ids["t3"], delete: true } },
							},
						},
					}),
				[
					"update bolt",
					"select bolt",
					"select item",
					"update item",
					"delete team",
					"select bolt",
				],
				{ team: "t2 t3", item: "none one>t3 two>t2" },
			],
			[
				"connect and delete, of a record that is not related",
				() =>
					update("bolt", "b1", {
						item: {
							update: {
								where: { id: ids["two"] },
								data: { team: { connect: ids["t3"], delete: true } },
							},
						},
					}),
				["update bolt", "select bolt", "select item"],
				NOT_LINKED,
			],
			[
				"create, upsert of new and existing records",
				() => upsertItems(["new", "one", "two"], { team: { create: N1 } }),
				["upsert item", "insert team", "update item", "select item"],
				{ team: "n1 t1 t2 t3", item: "new>n1 none one>n1 two>n1" },
			],
			[
				"connect and delete, upsert of new and existing records",
				() =>
					upsertItems(["new", "one"], {
						team: { connect: ids["t3"], delete: true },
					}),
				[
					"upsert item",
					"select item",
					"update item",
					"delete team",
					"select item",
				],
				{ team: "t2 t3", item: "new>t3 none one>t3 two>t2" },
			],
			[
				"create of a required one, upsert of a new record",
				() =>
					datrix.upsert(
						"bolt",
						{ name: "new", item: { create: N1 } } as never,
						{ conflictOn: ["name"] } as never,
					),
				["insert item", "upsert bolt", "select bolt"],
				{ item: "n1 none one>t1 two>t2", bolt: "b1>one b2>two b3>two new>n1" },
			],
			[
				"create of a required one, upsert of an existing record",
				() =>
					datrix.upsert(
						"bolt",
						{ name: "b1", item: { create: N1 } } as never,
						{ conflictOn: ["name"] } as never,
					),
				["insert item", "upsert bolt", "update bolt", "select bolt"],
				{ item: "n1 none one>t1 two>t2", bolt: "b1>n1 b2>two b3>two" },
			],
		];
		it.each(CASES)("%s", async (...args) => check(args));
	});

	describe("connect of manyToMany", () => {
		it("adds the missing links with one query", async () => {
			await insert("tag", [{ name: "g1" }, { name: "g2" }]);
			const connect = async (tag: string, ...names: string[]) => {
				calls = [];
				await update("tag", tag, {
					items: { connect: names.map((name) => ids[name]) },
				});
				expect(calls.slice(1, -1)).toEqual(["upsert item_tag"]);
			};
			await connect("g1", "one");
			await connect("g2", "one");
			await connect("g1", "one", "two");

			expect(await readLinks()).toBe("g1>one g1>two g2>one");
		});

		it("refuses a missing record and keeps the links", async () => {
			await insert("tag", [{ name: "g1" }]);
			await update("tag", "g1", { items: { connect: [ids["one"]] } });
			await expect(
				update("tag", "g1", {
					items: { connect: [ids["two"], getMissingId()] },
				}),
			).rejects.toMatchObject({ code: FOREIGN_KEY });
			expect(
				await datrix.findById("tag", ids["g1"]!, {
					populate: { items: { select: ["name"] } },
				} as never),
			).toMatchObject({ items: [{ id: ids["one"], name: "one" }] });
		});
	});

	describe("manyToMany of new and of several records", () => {
		const START_LINKS = "g1>one g2>one g2>two";
		beforeEach(async () => {
			await insert("tag", [{ name: "g1" }, { name: "g2" }, { name: "g3" }]);
			await update("tag", "g1", { items: [ids["one"]] });
			await update("tag", "g2", { items: [ids["one"], ids["two"]] });
			calls = [];
		});

		const updateTags = (data: unknown) =>
			datrix.updateMany(
				"tag",
				{ name: { $in: ["g1", "g2", "g3"] } } as never,
				data as never,
			);
		const createTags = (names: readonly string[], data: Row) =>
			datrix.createMany(
				"tag",
				names.map((name) => ({ name, ...data })) as never[],
			);
		const upsertTags = (names: readonly string[], data: Row) =>
			datrix.upsertMany(
				"tag",
				names.map((name) => ({ name, ...data })) as never[],
				{ conflictOn: ["name"] } as never,
			);
		const items = (...names: string[]) => names.map((name) => ids[name]);

		type LinkCase = readonly [
			title: string,
			write: () => Promise<unknown>,
			calls: readonly string[],
			links: string,
		];
		const CASES: readonly LinkCase[] = [
			[
				"create, ids",
				() => create("tag", { name: "g4", items: items("one", "two") }),
				["insert tag", "insert item_tag", "select tag"],
				`${START_LINKS} g4>one g4>two`,
			],
			[
				"create, []",
				() => create("tag", { name: "g4", items: [] }),
				["insert tag", "select tag"],
				START_LINKS,
			],
			[
				"create, disconnect",
				() =>
					create("tag", { name: "g4", items: { disconnect: items("one") } }),
				["insert tag", "select tag"],
				START_LINKS,
			],
			[
				"create, connect and disconnect of the same record",
				() =>
					create("tag", {
						name: "g4",
						items: {
							connect: items("one", "two"),
							disconnect: items("two"),
						},
					}),
				["insert tag", "upsert item_tag", "delete item_tag", "select tag"],
				`${START_LINKS} g4>one`,
			],
			[
				"create, connect and create",
				() =>
					create("tag", {
						name: "g4",
						items: { connect: items("one"), create: N1 },
					}),
				["insert tag", "insert item", "upsert item_tag", "select tag"],
				`${START_LINKS} g4>n1 g4>one`,
			],
			[
				"createMany, ids",
				() => createTags(["g4", "g5", "g6"], { items: items("one", "two") }),
				["insert tag", "insert item_tag", "select tag"],
				`${START_LINKS} g4>one g4>two g5>one g5>two g6>one g6>two`,
			],
			[
				"createMany, connect",
				() =>
					createTags(["g4", "g5"], { items: { connect: items("one", "two") } }),
				["insert tag", "upsert item_tag", "select tag"],
				`${START_LINKS} g4>one g4>two g5>one g5>two`,
			],
			[
				"updateMany, ids",
				() => updateTags({ items: items("two") }),
				["update tag", "delete item_tag", "insert item_tag", "select tag"],
				"g1>two g2>two g3>two",
			],
			[
				"updateMany, []",
				() => updateTags({ items: [] }),
				["update tag", "delete item_tag", "select tag"],
				"",
			],
			[
				"updateMany, connect",
				() => updateTags({ items: { connect: items("two") } }),
				["update tag", "upsert item_tag", "select tag"],
				"g1>one g1>two g2>one g2>two g3>two",
			],
			[
				"updateMany, disconnect",
				() => updateTags({ items: { disconnect: items("one") } }),
				["update tag", "delete item_tag", "select tag"],
				"g2>two",
			],
			[
				"updateMany, connect and disconnect",
				() =>
					updateTags({
						items: { connect: items("two"), disconnect: items("one") },
					}),
				["update tag", "upsert item_tag", "delete item_tag", "select tag"],
				"g1>two g2>two g3>two",
			],
			[
				"updateMany, set with a deleted record",
				() =>
					updateTags({
						items: { set: items("none", "two"), delete: items("none") },
					}),
				[
					"update tag",
					"delete item",
					"delete item_tag",
					"insert item_tag",
					"select tag",
				],
				"g1>two g2>two g3>two",
			],
			[
				"upsertMany, new and existing records",
				() => upsertTags(["g1", "g4"], { items: items("two") }),
				["upsert tag", "delete item_tag", "insert item_tag", "select tag"],
				"g1>two g2>one g2>two g4>two",
			],
			[
				"upsertMany, new records",
				() => upsertTags(["g4", "g5"], { items: items("two") }),
				["upsert tag", "insert item_tag", "select tag"],
				`${START_LINKS} g4>two g5>two`,
			],
		];
		it.each(CASES)("%s", async (_title, write, expected, links) => {
			await write();
			expect(calls).toEqual(expected);
			expect(await readLinks()).toBe(links);
		});

		it("undoes the write if a record is missing", async () => {
			await expect(
				updateTags({ items: [ids["two"], getMissingId()] }),
			).rejects.toMatchObject({ code: FOREIGN_KEY });
			expect(await readLinks()).toBe(START_LINKS);
		});
	});

	describe("nothing matched", () => {
		const where = { name: "other" } as never;

		it("updateMany sends no select", async () => {
			expect(await updateItems(["other"], { name: "new" })).toEqual([]);
			expect(calls).toEqual(["update item"]);
		});

		it("deleteMany sends no delete after an empty select", async () => {
			expect(await datrix.deleteMany("item", where)).toEqual([]);
			expect(calls).toEqual(["select item"]);
			expect(await readState()).toEqual(START);
		});

		it("deleteMany with noReturning sends the delete only", async () => {
			expect(
				await datrix.deleteMany("item", where, { noReturning: true }),
			).toEqual([]);
			expect(calls).toEqual(["delete item"]);
		});
	});

	describe("noReturning", () => {
		const noReturning = { noReturning: true };
		const upsertOptions = { conflictOn: ["name"], ...noReturning } as never;
		const idOf = async (name: string) => {
			const row = await datrix.raw.findOne("item", { name } as never);
			return { id: row!.id };
		};

		it("create", async () => {
			const row = await datrix.create(
				"item",
				{ name: "new" } as never,
				noReturning,
			);
			expect(calls).toEqual(["insert item"]);
			expect(row).toEqual(await idOf("new"));
		});

		it("createMany", async () => {
			const rows = await datrix.createMany(
				"item",
				[{ name: "new" }, { name: "newer" }] as never[],
				noReturning,
			);
			expect(calls).toEqual(["insert item"]);
			expect(rows).toEqual([await idOf("new"), await idOf("newer")]);
		});

		it("upsert", async () => {
			const row = await datrix.upsert(
				"item",
				{ name: "one", team: ids["t3"] } as never,
				upsertOptions,
			);
			expect(calls).toEqual(["upsert item"]);
			expect(row).toEqual({ id: ids["one"] });
			expect(await readState()).toEqual({
				...START,
				item: "none one>t3 two>t2",
			});
		});

		it("upsertMany", async () => {
			const rows = await datrix.upsertMany(
				"item",
				[{ name: "one" }, { name: "new" }] as never[],
				upsertOptions,
			);
			expect(calls).toEqual(["upsert item"]);
			expect(rows).toHaveLength(2);
			expect(rows).toEqual(
				expect.arrayContaining([{ id: ids["one"] }, await idOf("new")]),
			);
		});
	});

	describe("deleting records that take each other along", () => {
		/** b goes along with a, c with b; a, b and c are parts of top */
		const chain = async () => {
			await insert("leaf", [{ name: "top" }]);
			for (const [name, up] of [
				["a", undefined],
				["b", "a"],
				["c", "b"],
			] as const) {
				await insert("leaf", [
					{ name, on: ids["top"], ...(up && { up: ids[up] }) },
				]);
			}
			await insert("leaf", [{ name: "d" }]);
			calls = [];
		};
		const CHAIN = "a>top b>a>top c>b>top d top";
		const deleteRows = async (model: string, where: unknown) => {
			const { metadata } = await adapter.executeQuery({
				type: "delete",
				table: table(model),
				where,
			} as never);
			return metadata.affectedRows;
		};

		it("sends one delete", async () => {
			await chain();
			await check([
				"",
				() =>
					update("leaf", "top", {
						parts: { delete: [ids["a"], ids["b"]] },
					}),
				["update leaf", "delete leaf", "select leaf"],
				{ leaf: "d top" },
			]);
		});

		it("refuses if one is not linked", async () => {
			await chain();
			await check(
				[
					"",
					() =>
						update("leaf", "top", {
							parts: { delete: [ids["a"], ids["b"], ids["d"]] },
						}),
					["update leaf", "delete leaf"],
					NOT_LINKED,
				],
				{ leaf: CHAIN },
			);
		});

		it.each([
			[["a", "b", "c"], 3],
			[["c", "b"], 2],
			[["a", "b"], 2],
			[["a"], 1],
			[["other"], 0],
		] as const)(
			"affectedRows counts what matched: %j",
			async (names, count) => {
				await chain();
				expect(await deleteRows("leaf", { name: { $in: names } })).toBe(count);
				const gone = "abc".slice(
					names[0] === "other" ? 3 : "abc".indexOf([...names].sort()[0]!),
				);
				const { leaf } = await readState();
				expect(leaf).toBe(
					CHAIN.split(" ")
						.filter((record) => !gone.includes(record[0]!))
						.join(" "),
				);
			},
		);

		it("affectedRows counts what matched, across tables", async () => {
			await insert("hub", [{ name: "h1" }]);
			await insert("rim", [{ name: "r1", next: ids["h1"] }]);
			await insert("hub", [{ name: "h2", next: ids["r1"] }]);
			await insert("rim", [{ name: "r2", next: ids["h2"] }, { name: "r3" }]);
			expect(await deleteRows("hub", { name: { $in: ["h1", "h2"] } })).toBe(2);
			expect(await readState()).toEqual({ ...START, rim: "r3" });
		});

		it("affectedRows without a condition", async () => {
			await chain();
			expect(await deleteRows("leaf", undefined)).toBe(5);
		});
	});
});
