/**
 * Writes of several relations, records and owners at once, and what deleting a
 * record does to its links. For each operation see relation-write-matrix.ts.
 */

import { describe, expect, it } from "vitest";
import { getMissingId } from "../setup";
import {
	type Ids,
	type Owner,
	NEW,
	NEWER,
	NOT_VALID,
	FOREIGN_KEY,
	NOT_LINKED,
	changeWhere,
	change,
	ANY,
	type State,
	type Row,
	datrix,
	ids,
	setDirty,
	stored,
	setupRecords,
	readState,
	START,
	codeOf,
	expectChange,
	update,
	create,
	withoutOne,
	added,
} from "./relation-write-setup";

describe("Relation writes", () => {
	setupRecords("relation_write_rules");

	it("starts with the expected links", async () => {
		expect(await readState()).toEqual(START);
	});

	describe("records that require their owner", () => {
		/** Bolts of the owners: -|1|23, seals: -|1|2 */
		const REQUIRED: readonly [
			title: string,
			owner: Owner,
			data: (bolts: Ids, seals: Ids) => unknown,
			changed: State | string,
		][] = [
			[
				"hasMany, disconnect",
				"many",
				(r) => ({ bolts: { disconnect: [r[2]] } }),
				NOT_VALID,
			],
			["hasMany, []", "many", () => ({ bolts: [] }), NOT_VALID],
			["hasMany, [] without links", "none", () => ({ bolts: [] }), {}],
			[
				"hasMany, set that leaves one out",
				"many",
				(r) => ({ bolts: [r[3]] }),
				NOT_VALID,
			],
			[
				"hasMany, set of the same",
				"many",
				(r) => ({ bolts: [r[3], r[2]] }),
				{},
			],
			[
				"hasMany, disconnect of another owner",
				"one",
				(r) => ({ bolts: { disconnect: [r[2]] } }),
				{},
			],
			[
				"hasMany, move",
				"none",
				(r) => ({ bolts: { connect: [r[1], r[2]] } }),
				{ "item.bolts": "12|-|3" },
			],
			[
				"hasMany, delete",
				"many",
				(r) => ({ bolts: { delete: [r[2]] } }),
				{ "item.bolts": "-|1|3", bolt: "13" },
			],
			[
				"hasMany, delete of another owner",
				"one",
				(r) => ({ bolts: { delete: [r[2]] } }),
				NOT_LINKED,
			],
			[
				"hasMany, connect missing",
				"one",
				() => ({ bolts: { connect: [getMissingId()] } }),
				FOREIGN_KEY,
			],
			["hasOne, null", "one", () => ({ seal: null }), NOT_VALID],
			["hasOne, null without link", "none", () => ({ seal: null }), {}],
			[
				"hasOne, disconnect",
				"one",
				() => ({ seal: { disconnect: true } }),
				NOT_VALID,
			],
			[
				"hasOne, in place of another",
				"one",
				(_, r) => ({ seal: r[2] }),
				NOT_VALID,
			],
			["hasOne, the same", "one", (_, r) => ({ seal: r[1] }), {}],
			[
				"hasOne, move",
				"none",
				(_, r) => ({ seal: r[1] }),
				{ "item.seal": "1|-|2" },
			],
			[
				"hasOne, delete",
				"one",
				() => ({ seal: { delete: true } }),
				{ "item.seal": "-|-|2", seal: "2" },
			],
			[
				"hasOne, delete and connect",
				"one",
				(_, r) => ({ seal: { delete: true, connect: r[2] } }),
				{ "item.seal": "-|2|-", seal: "2" },
			],
			[
				"hasOne, delete by id and connect",
				"one",
				(_, r) => ({ seal: { delete: r[1], connect: r[2] } }),
				{ "item.seal": "-|2|-", seal: "2" },
			],
			[
				"hasOne, delete and create",
				"one",
				() => ({ seal: { delete: true, create: NEW } }),
				{ "item.seal": "-|n|2", seal: "2n" },
			],
			[
				"hasOne, delete by id and create",
				"one",
				(_, r) => ({ seal: { delete: r[1], create: NEW } }),
				{ "item.seal": "-|n|2", seal: "2n" },
			],
			[
				"hasOne, create in place of another",
				"one",
				() => ({ seal: { create: NEW } }),
				NOT_VALID,
			],
			[
				"hasMany, create",
				"one",
				() => ({ bolts: { create: NEW } }),
				{ "item.bolts": "-|1n|23", bolt: "123n" },
			],
			[
				"hasOne, create",
				"none",
				() => ({ seal: { create: NEW } }),
				{ "item.seal": "n|1|2", seal: "12n" },
			],
		];

		it.each(REQUIRED)("%s", async (_title, owner, data, changed) => {
			await expectChange(
				() => update(owner, data(ids["bolt"]!, ids["seal"]!)),
				changed,
			);
		});

		it.each([
			["null", () => null],
			["disconnect", () => ({ disconnect: true })],
			["set none", () => ({ set: [] })],
			[
				"disconnect with update",
				() => ({ disconnect: true, update: change(ids["item"]!["one"]) }),
			],
		] as const)("belongsTo, %s is refused", async (_title, value) => {
			await expectChange(
				() => update("1", { item: value() }, "bolt"),
				NOT_VALID,
			);
		});

		it("belongsTo, missing on create", async () => {
			await expectChange(() => create("bolt", { name: "n" }), NOT_VALID);
			await expectChange(
				() => create("bolt", { name: "n", item: null }),
				NOT_VALID,
			);
		});

		it.each(["create", "upsert"] as const)(
			"belongsTo, linked and changed: %s",
			async (method) => {
				const data = () =>
					({
						name: "n",
						serial: "s",
						item: {
							connect: ids["item"]!["none"],
							update: {
								where: { id: ids["item"]!["none"] },
								data: { team: ids["team"]![0] },
							},
						},
					}) as never;
				await expectChange(
					() =>
						method === "create"
							? datrix.create("bolt", data())
							: datrix.upsert("bolt", data(), {
									conflictOn: ["serial"],
								} as never),
					{ "item.bolts": "n|1|23", "item.team": "0|1|2", bolt: "123n" },
				);
			},
		);

		it("belongsTo, created with the record", async () => {
			await expectChange(
				() => create("bolt", { name: "n", item: { create: { name: "new" } } }),
				{
					...added(""),
					"item.bolts": "-|1|23|n",
					bolt: "123n",
				},
			);
		});

		it("belongsTo, another owner in place of a deleted one", async () => {
			// The old owner would take the record along if it was deleted first
			await expectChange(
				() =>
					update(
						"1",
						{ item: { create: { name: "new" }, delete: ids["item"]!["one"] } },
						"bolt",
					),
				{
					...Object.fromEntries(
						Object.entries(withoutOne).map(([key, value]) => [
							key,
							key.startsWith("item.") ? `${value}|-` : value,
						]),
					),
					"item.bolts": "-|23|1",
					bolt: "123",
					owners: "many many new none none one",
				},
			);
		});
	});

	describe("onDelete", () => {
		const remove = (model: string, name: string) => () =>
			datrix.delete(model, ids[model]![name]!);

		it("setNull, cascade of required and junction rows", async () => {
			await expectChange(remove("item", "one"), withoutOne);
		});

		it("setNull on belongsTo", async () => {
			await expectChange(remove("team", "1"), {
				"item.team": "-|-|2",
				team: "023",
			});
		});

		it("junction rows from the other side", async () => {
			await expectChange(remove("tag", "1"), {
				"item.tags": "-|-|2",
				tag: "023",
			});
		});

		it("restrict refuses and changes nothing", async () => {
			await create("lock", { name: "l", item: ids["item"]!["one"] });
			await expectChange(remove("item", "one"), FOREIGN_KEY);
			await expectChange(
				() => datrix.deleteMany("item", { name: { $ne: "x" } } as never),
				FOREIGN_KEY,
			);
			expect((await stored("lock")).map((row) => row["itemId"])).toEqual([
				ids["item"]!["one"],
			]);
		});

		it("restrict without a link, cascade of an optional one", async () => {
			await create("lock", { name: "l" });
			await create("trace", { name: "a", item: ids["item"]!["one"] });
			await create("trace", { name: "b", item: ids["item"]!["many"] });
			await create("trace", { name: "c" });
			await expectChange(remove("item", "one"), withoutOne);
			expect((await stored("lock")).length).toBe(1);
			expect((await stored("trace")).map((row) => row["name"]).sort()).toEqual([
				"b",
				"c",
			]);
		});

		it("applies the rules of records that are deleted along", async () => {
			await create("lock", { name: "l", bolt: ids["bolt"]![1] });
			await create("lock", { name: "k", bolt: ids["bolt"]![2] });
			await expectChange(remove("item", "one"), withoutOne);
			const links = (await stored("lock")).map((row) => [
				row["name"],
				row["boltId"],
			]);
			expect(Object.fromEntries(links)).toEqual({
				l: null,
				k: ids["bolt"]![2],
			});
		});

		it.each(["chain", "circle"])("cascade in a %s", async (shape) => {
			setDirty(true);
			const a = await create("leaf", { name: "a" });
			const b = await create("leaf", { name: "b", up: a });
			const c = await create("leaf", { name: "c", up: b });
			await create("leaf", { name: "d" });
			if (shape === "circle")
				await datrix.update("leaf", a, { up: c } as never);
			await datrix.delete("leaf", a);
			expect((await stored("leaf")).map((row) => row["name"])).toEqual(["d"]);
		});
	});

	describe("several owners at once", () => {
		const all = { name: { $in: ["none", "one"] } };
		const MANY: readonly [string, () => unknown, State | string][] = [
			[
				"belongsTo",
				() => ({ team: ids["team"]![2] }),
				{ "item.team": "2|2|2" },
			],
			["belongsTo, null", () => ({ team: null }), { "item.team": "-|-|2" }],
			[
				"belongsTo, create once",
				() => ({ team: { create: NEW } }),
				{ "item.team": "n|n|2", team: "0123n" },
			],
			[
				"belongsTo, delete",
				() => ({ team: { delete: true } }),
				{ "item.team": "-|-|2", team: "023" },
			],
			["hasOne, null", () => ({ badge: null }), { "item.badge": "-|-|2" }],
			["hasMany, []", () => ({ notes: [] }), { "item.notes": "-|-|23" }],
			[
				"hasMany, disconnect",
				() => ({ notes: { disconnect: [ids["note"]![1], ids["note"]![2]] } }),
				{ "item.notes": "-|-|23" },
			],
			[
				"belongsTo, update",
				() => ({ team: { update: change(ids["team"]![1]) } }),
				{ team: "01*23" },
			],
			[
				"belongsTo, update of another owner",
				() => ({ team: { update: change(ids["team"]![2]) } }),
				NOT_LINKED,
			],
			[
				"hasMany, update and delete",
				() => ({
					notes: { update: changeWhere(ANY), delete: [ids["note"]![1]] },
					badge: { update: change(ids["badge"]![1]) },
				}),
				{ "item.notes": "-|-|23", note: "023", badge: "01*23" },
			],
			[
				"hasMany, delete of another owner",
				() => ({ notes: { delete: [ids["note"]![1], ids["note"]![2]] } }),
				NOT_LINKED,
			],
			[
				"hasMany, connect missing",
				() => ({ notes: { connect: [ids["note"]![0], getMissingId()] } }),
				FOREIGN_KEY,
			],
			[
				"manyToMany, update",
				() => ({ tags: { update: changeWhere(ANY) } }),
				{ tag: "01*23" },
			],
			[
				"manyToMany, delete of another owner",
				() => ({ tags: { delete: [ids["tag"]![2]] } }),
				NOT_LINKED,
			],
			[
				"manyToMany",
				() => ({ tags: [ids["tag"]![3]] }),
				{ "item.tags": "3|3|12" },
			],
			[
				"manyToMany, connect",
				() => ({ tags: { connect: [ids["tag"]![1]] } }),
				{ "item.tags": "1|1|12" },
			],
			[
				"manyToMany, create once",
				() => ({ tags: { create: NEW } }),
				{ "item.tags": "n|1n|12", tag: "0123n" },
			],
			[
				"manyToMany, disconnect",
				() => ({ tags: { disconnect: [ids["tag"]![1]] } }),
				{ "item.tags": "-|-|12" },
			],
		];
		it.each(MANY)("%s", async (_title, data, changed) => {
			await expectChange(
				() => datrix.updateMany("item", all as never, data() as never),
				changed,
			);
		});

		it("writes nothing if no record matches", async () => {
			await expectChange(
				() =>
					datrix.updateMany(
						"item",
						{ name: "other" } as never,
						{
							team: { create: NEW },
							notes: {
								create: NEW,
								delete: [ids["note"]![1]],
								update: change(ids["note"]![2]),
							},
						} as never,
					),
				{},
			);
		});

		it.each([
			["of one of them", "1", { ...added(""), note: "01*23" }],
			["of another owner", "2", NOT_LINKED],
		] as const)(
			"upsertMany, update of a record %s",
			async (_title, name, changed) => {
				await expectChange(
					() =>
						datrix.upsertMany(
							"item",
							["new", "one"].map((owner) => ({
								name: owner,
								notes: { update: change(ids["note"]![name]) },
							})) as never[],
							{ conflictOn: ["name"] } as never,
						),
					changed,
				);
			},
		);

		it("upsertMany links new and existing records", async () => {
			await expectChange(
				() =>
					datrix.upsertMany(
						"item",
						["new", "one"].map((name) => ({
							name,
							tags: [ids["tag"]![3]!],
						})) as never[],
						{ conflictOn: ["name"] } as never,
					),
				{ ...added(""), "item.tags": "-|3|12|3" },
			);
		});

		it("upsertMany with an empty update leaves existing records", async () => {
			await expectChange(
				() =>
					datrix.upsertMany(
						"item",
						["new", "one"].map((name) => ({
							name,
							tags: [ids["tag"]![3]!],
						})) as never[],
						{ conflictOn: ["name"], update: [] } as never,
					),
				{ ...added(""), "item.tags": "-|1|12|3" },
			);
		});

		it("createMany links the same records to all", async () => {
			await expectChange(
				() =>
					datrix.createMany(
						"item",
						["new", "newer"].map((name) => ({
							name,
							team: ids["team"]![0]!,
							tags: [ids["tag"]![3]!],
						})) as never[],
					),
				{
					...Object.fromEntries(
						Object.entries(added("0")).map(([key, value]) => [
							key,
							key.startsWith("item.") ? `${value}|-` : value,
						]),
					),
					"item.team": "-|1|2|0|0",
					"item.tags": "-|1|12|3|3",
					owners: "many many new newer none none one one",
				},
			);
		});
	});

	describe("nested writes", () => {
		it("creates an item with all of its relations from a bolt", async () => {
			await expectChange(
				() =>
					update(
						"1",
						{
							item: {
								create: {
									name: "new",
									team: { create: NEW },
									badge: { create: NEW },
									notes: { create: [NEW, NEWER], connect: ids["note"]![2] },
									tags: { create: NEW, connect: [ids["tag"]![1]] },
								},
							},
						},
						"bolt",
					),
				{
					"item.team": "-|1|2|n",
					"item.badge": "-|1|2|n",
					"item.notes": "-|1|3|2mn",
					"item.tags": "-|1|12|1n",
					"item.bolts": "-|-|23|1",
					"item.seal": "-|1|2|-",
					team: "0123n",
					badge: "0123n",
					note: "0123mn",
					tag: "0123n",
					owners: "many many new none none one one",
				},
			);
		});

		it("updates relations of a related record", async () => {
			await expectChange(
				() =>
					update(
						"1",
						{
							item: {
								update: {
									where: { id: ids["item"]!["one"] },
									data: {
										team: ids["team"]![3],
										badge: null,
										notes: { connect: [ids["note"]![0]] },
										tags: { set: [] },
									},
								},
							},
						},
						"bolt",
					),
				{
					"item.team": "-|3|2",
					"item.badge": "-|-|2",
					"item.notes": "-|01|23",
					"item.tags": "-|-|12",
				},
			);
		});

		/** Updates the owner of bolt 1 through the bolt */
		const throughBolt = (data: () => unknown) => () =>
			update(
				"1",
				{
					text: "changed",
					item: {
						update: { where: { id: ids["item"]!["one"] }, data: data() },
					},
				},
				"bolt",
			);

		it("reaches only records of the related record", async () => {
			await expectChange(
				throughBolt(() => ({
					notes: { update: change(ids["note"]![1]) },
					tags: { update: changeWhere(ANY), delete: [ids["tag"]![1]] },
					team: { update: change(ids["team"]![1]) },
				})),
				{
					"item.tags": "-|-|2",
					bolt: "1*23",
					note: "01*23",
					tag: "023",
					team: "01*23",
				},
			);
		});

		it.each([
			["hasMany", "notes", "note"],
			["hasOne", "badge", "badge"],
			["manyToMany", "tags", "tag"],
			["belongsTo", "team", "team"],
		])("refuses records of others: %s", async (_kind, field, target) => {
			for (const id of [ids[target]![2], getMissingId()]) {
				for (const data of [{ update: change(id) }, { delete: [id] }]) {
					await expectChange(
						throughBolt(() => ({ text: "changed", [field]: data })),
						NOT_LINKED,
					);
				}
			}
		});

		it("undoes other operations of the same write", async () => {
			await expectChange(
				() =>
					update("one", {
						notes: { connect: ids["note"]![0] },
						team: { create: NEW },
						bolts: { create: NEW, delete: ids["bolt"]![2] },
					}),
				NOT_LINKED,
			);
		});

		it("has the same error for a foreign and a missing record", async () => {
			const errorOf = async (id: unknown, data: unknown) => {
				try {
					await update("one", { notes: data });
				} catch (error) {
					const { message, code, context, suggestion } = error as Row;
					return JSON.stringify({
						message,
						code,
						context,
						suggestion,
					}).replaceAll(String(id), "ID");
				}
				return "no error";
			};
			const missingId = getMissingId();
			for (const build of [
				(id: unknown) => ({ delete: [id] }),
				(id: unknown) => ({ update: change(id) }),
			]) {
				const foreign = ids["note"]![2];
				const error = await errorOf(foreign, build(foreign));
				expect(error).toContain(NOT_LINKED);
				expect(await errorOf(missingId, build(missingId))).toBe(error);
			}
		});

		it("undoes the fields of the record as well", async () => {
			setDirty(true);
			for (const data of [
				{ notes: { delete: [ids["note"]![2]] } },
				{ notes: { connect: [getMissingId()] } },
				{ team: { update: change(ids["team"]![2]) } },
			]) {
				await codeOf(() => update("one", { text: "changed", ...data }));
			}
			const items = await stored("item");
			expect(items.map((row) => row["text"] ?? null)).toEqual([
				null,
				null,
				null,
			]);
			expect(await readState()).toEqual(START);
		});

		it("deletes records of which one takes the other along", async () => {
			setDirty(true);
			const top = await create("leaf", { name: "top" });
			const a = await create("leaf", { name: "a", up: top, on: top });
			const b = await create("leaf", { name: "b", up: a, on: top });
			await create("leaf", { name: "c", up: top, on: top });
			await datrix.update("leaf", top, { parts: { delete: [a, b] } } as never);
			expect((await stored("leaf")).map((row) => row["name"]).sort()).toEqual([
				"c",
				"top",
			]);
		});

		it("undoes everything if a later step fails", async () => {
			await expectChange(
				() =>
					update("one", {
						text: "changed",
						team: { create: NEW },
						notes: { create: NEW, delete: ids["note"]![1] },
						tags: [getMissingId()],
					}),
				FOREIGN_KEY,
			);
		});
	});

	it.each(["upsert", "create"] as const)(
		"%s with a required relation that is created",
		async (method) => {
			await expectChange(
				() => {
					const data = {
						name: "n",
						serial: "s",
						item: { create: { name: "new", team: { create: NEW } } },
					} as never;
					return method === "create"
						? datrix.create("bolt", data)
						: datrix.upsert("bolt", data, {
								conflictOn: ["serial"],
							} as never);
				},
				{
					...added("n"),
					"item.bolts": "-|1|23|n",
					bolt: "123n",
					team: "0123n",
				},
			);
		},
	);

	it("refuses a link to a missing record", async () => {
		await expectChange(
			() => create("item", { name: "new", team: getMissingId() }),
			FOREIGN_KEY,
		);
	});
});
