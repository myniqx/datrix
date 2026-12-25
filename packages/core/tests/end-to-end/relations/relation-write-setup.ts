/**
 * Records and helpers of the relation-write-*.test.ts files. Three owners start
 * with no link, one link and (if the kind allows it) two.
 */

import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { getMissingId, getTestEnv, getTmpDir, setupTables } from "../setup";

const text = { type: "string" } as const;
const named = { name: { type: "string", required: true }, text } as const;
const key = { ...named, name: { ...named.name, unique: true } } as const;

const schemas = [
	defineSchema({
		name: "item",
		fields: {
			...key,
			team: { type: "relation", kind: "belongsTo", model: "team" },
			badge: {
				type: "relation",
				kind: "hasOne",
				model: "badge",
				foreignKey: "itemId",
			},
			notes: {
				type: "relation",
				kind: "hasMany",
				model: "note",
				foreignKey: "itemId",
			},
			tags: { type: "relation", kind: "manyToMany", model: "tag" },
			bolts: {
				type: "relation",
				kind: "hasMany",
				model: "bolt",
				foreignKey: "itemId",
			},
			seal: {
				type: "relation",
				kind: "hasOne",
				model: "seal",
				foreignKey: "itemId",
			},
		},
	}),
	defineSchema({
		name: "node",
		fields: {
			...key,
			boss: { type: "relation", kind: "belongsTo", model: "node" },
			mate: {
				type: "relation",
				kind: "hasOne",
				model: "node",
				foreignKey: "mateOfId",
			},
			parent: {
				type: "relation",
				kind: "belongsTo",
				model: "node",
				foreignKey: "parentId",
			},
			children: {
				type: "relation",
				kind: "hasMany",
				model: "node",
				foreignKey: "parentId",
			},
			friends: { type: "relation", kind: "manyToMany", model: "node" },
		},
	}),
	defineSchema({ name: "team", fields: named }),
	defineSchema({ name: "badge", fields: named }),
	defineSchema({ name: "note", fields: named }),
	defineSchema({ name: "tag", fields: named }),
	defineSchema({
		name: "trace",
		fields: {
			...named,
			item: {
				type: "relation",
				kind: "belongsTo",
				model: "item",
				onDelete: "cascade",
			},
		},
	}),
	defineSchema({
		name: "lock",
		fields: {
			...named,
			item: {
				type: "relation",
				kind: "belongsTo",
				model: "item",
				onDelete: "restrict",
			},
			bolt: { type: "relation", kind: "belongsTo", model: "bolt" },
		},
	}),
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
	...(["bolt", "seal"] as const).map((name) =>
		defineSchema({
			name,
			fields: {
				...named,
				serial: { type: "string", unique: true },
				item: {
					type: "relation",
					kind: "belongsTo",
					model: "item",
					required: true,
				},
			},
		}),
	),
];

export type Kind = "belongsTo" | "hasOne" | "hasMany" | "manyToMany";
export type Ids = Record<string, DatrixId>;
export type Owner = "none" | "one" | "many";
export const OWNERS = ["none", "one", "many"] as const;
export const RECORDS = "0123";
export const NEW = { name: "n" };
export const NEWER = { name: "m" };
export const INVALID = "INVALID_VALUE";
export const NOT_VALID = "VALIDATION_FAILED";
export const FOREIGN_KEY = "ADAPTER_FOREIGN_KEY_CONSTRAINT";
/** The same for a record of another owner and one that does not exist */
export const NOT_LINKED = "RECORD_NOT_FOUND";
export const missing = () => getMissingId();
export const changeWhere = (where: unknown) => ({
	where,
	data: { text: "changed" },
});
export const change = (id: unknown) => changeWhere({ id });
/** Matches every record */
export const ANY = { name: { $ne: "x" } };

/** Links before the write */
export const BASE: Record<Kind, string> = {
	belongsTo: "-|1|2",
	hasOne: "-|1|2",
	hasMany: "-|1|23",
	manyToMany: "-|1|12",
};

/** Every kind once to another model and once to the same model */
export const RELATIONS: readonly {
	kind: Kind;
	model: "item" | "node";
	field: string;
	target: string;
	foreignKey?: string;
}[] = [
	{
		kind: "belongsTo",
		model: "item",
		field: "team",
		target: "team",
		foreignKey: "teamId",
	},
	{
		kind: "belongsTo",
		model: "node",
		field: "boss",
		target: "node",
		foreignKey: "bossId",
	},
	{
		kind: "hasOne",
		model: "item",
		field: "badge",
		target: "badge",
		foreignKey: "itemId",
	},
	{
		kind: "hasOne",
		model: "node",
		field: "mate",
		target: "node",
		foreignKey: "mateOfId",
	},
	{
		kind: "hasMany",
		model: "item",
		field: "notes",
		target: "note",
		foreignKey: "itemId",
	},
	{
		kind: "hasMany",
		model: "node",
		field: "children",
		target: "node",
		foreignKey: "parentId",
	},
	{ kind: "manyToMany", model: "item", field: "tags", target: "tag" },
	{ kind: "manyToMany", model: "node", field: "friends", target: "node" },
];

export type State = Record<string, string>;
export type Row = Record<string, unknown>;

export let datrix: Datrix;
/** Ids by model and name */
export let ids: Record<string, Ids> = {};
let dirty = true;

/** Restores the records before the next test */
export const setDirty = (value: boolean) => {
	dirty = value;
};

export const table = (model: string) =>
	datrix.getSchemas().get(model)!.tableName!;
export const through = (model: string, field: string) =>
	(datrix.getSchemas().get(model)!.fields[field] as { through: string })
		.through;

/** Rows as they are stored, without the code that is tested here */
export const stored = async (model: string): Promise<Row[]> => {
	const schema = datrix.getSchemas().get(model)!;
	const select = Object.entries(schema.fields)
		.filter(([, field]) => field.type !== "relation")
		.map(([name]) => name);
	const { rows } = await datrix.getAdapter().executeQuery({
		type: "select",
		table: schema.tableName!,
		select,
	} as never);
	return rows as unknown as Row[];
};

export const insert = async (model: string, rows: Row[]) => {
	const created = await datrix.raw.createMany(model, rows as never[]);
	ids[model] ??= {};
	for (const row of created as unknown as Row[]) {
		ids[model][row["name"] as string] = row["id"] as DatrixId;
	}
};

/** Every test file needs its own `name`, files run at the same time */
export function setupRecords(name: string): void {
	const tmpDir = getTmpDir(name);

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	beforeEach(async () => {
		if (!dirty) return;
		ids = {};
		const adapter = datrix.getAdapter();
		for (const name of [
			through("item", "tags"),
			through("node", "friends"),
			...[
				"lock",
				"trace",
				"leaf",
				"bolt",
				"seal",
				"badge",
				"note",
				"item",
				"node",
				"team",
				"tag",
			].map(table),
		]) {
			await adapter.executeQuery({ type: "delete", table: name } as never);
		}
		const plain = [...RECORDS].map((name) => ({ name }));
		await insert("team", plain);
		await insert("tag", plain);
		await insert("item", [
			{ name: "none" },
			{ name: "one", team: ids["team"]![1] },
			{ name: "many", team: ids["team"]![2] },
		]);
		const item = ids["item"]!;
		const single = [
			{ name: "0" },
			{ name: "1", item: item["one"] },
			{ name: "2", item: item["many"] },
			{ name: "3" },
		];
		const multiple = [...single.slice(0, 3), { name: "3", item: item["many"] }];
		for (const [model, rows] of [
			["badge", single],
			["note", multiple],
		] as const) {
			await insert(model, plain);
			for (const { name, item: owner } of rows as Row[]) {
				if (owner === undefined) continue;
				await adapter.executeQuery({
					type: "update",
					table: table(model),
					where: { id: ids[model]![name as string] },
					data: { itemId: owner },
				} as never);
			}
		}
		await insert("bolt", multiple.slice(1));
		await insert("seal", single.slice(1, 3));

		await insert("node", plain);
		const node = ids["node"]!;
		await insert("node", [
			{ name: "none" },
			{ name: "one", boss: node[1] },
			{ name: "many", boss: node[2] },
		]);
		for (const [name, owner, data] of [
			["1", "one", ["mateOfId", "parentId"]],
			["2", "many", ["mateOfId", "parentId"]],
			["3", "many", ["parentId"]],
		] as const) {
			await adapter.executeQuery({
				type: "update",
				table: table("node"),
				where: { id: node[name] },
				data: Object.fromEntries(data.map((column) => [column, node[owner]])),
			} as never);
		}
		for (const [model, field, target] of [
			["item", "tags", "tag"],
			["node", "friends", "node"],
		] as const) {
			for (const [owner, name] of [
				["one", "1"],
				["many", "1"],
				["many", "2"],
			] as const) {
				await datrix.raw.update(model, ids[model]![owner]!, {
					[field]: { connect: [ids[target]![name]!] },
				} as never);
			}
		}
		dirty = false;
	});
}

/** All links of all owners and all records, by relation field */
export const readState = async (): Promise<State> => {
	const rows: Record<string, Row[]> = {};
	for (const { name } of schemas) rows[name] = await stored(name);
	const name = (model: string, id: unknown) =>
		(rows[model]!.find((row) => row["id"] === id)?.["name"] as string) ??
		`missing ${String(id)}`;

	const state: State = {};
	const add = async (
		relation: Omit<(typeof RELATIONS)[number], "kind"> & { kind: string },
	) => {
		const { kind, model, field, target, foreignKey } = relation;
		let pairs: [owner: string, record: string][];
		if (foreignKey === undefined) {
			const links = await stored(through(model, field));
			const [source, end] =
				model === target
					? [`source${model}Id`, `target${model}Id`]
					: [`${model}Id`, `${target}Id`];
			pairs = links.map((link) => [
				name(model, link[source]),
				name(target, link[end]),
			]);
		} else if (kind === "belongsTo") {
			pairs = rows[model]!.filter((row) => row[foreignKey] != null).map(
				(row) => [row["name"] as string, name(target, row[foreignKey])],
			);
		} else {
			pairs = rows[target]!.filter((row) => row[foreignKey] != null).map(
				(row) => [name(model, row[foreignKey]), row["name"] as string],
			);
		}
		const all = [...OWNERS, "new", "newer"];
		const of = (owner: string) =>
			pairs
				.filter(([name]) => name === owner)
				.map(([, record]) => record)
				.sort()
				.join("") || "-";
		const owners = new Set(rows[model]!.map((row) => row["name"]));
		state[`${model}.${field}`] = all
			.filter((owner) => owners.has(owner))
			.map(of)
			.join("|");
		const others = pairs.filter(([owner]) => !all.includes(owner));
		if (others.length > 0) {
			state[`${model}.${field} of others`] = JSON.stringify(others);
		}
	};
	for (const relation of RELATIONS) await add(relation);
	for (const [field, target, kind] of [
		["bolts", "bolt", "hasMany"],
		["seal", "seal", "hasOne"],
	] as const) {
		await add({ kind, model: "item", field, target, foreignKey: "itemId" });
	}
	for (const model of [
		"team",
		"badge",
		"note",
		"tag",
		"bolt",
		"seal",
		"node",
	]) {
		state[model] = rows[model]!.filter(
			(row) => (row["name"] as string).length === 1,
		)
			.map((row) => `${row["name"]}${row["text"] === "changed" ? "*" : ""}`)
			.sort()
			.join("");
	}
	state["owners"] = [...rows["item"]!, ...rows["node"]!]
		.map((row) => row["name"] as string)
		.filter((name) => name.length > 1)
		.sort()
		.join(" ");
	return state;
};

/** What readState gives before a write */
export const START: State = {
	...Object.fromEntries(
		RELATIONS.map(({ kind, model, field }) => [
			`${model}.${field}`,
			BASE[kind],
		]),
	),
	"item.bolts": "-|1|23",
	"item.seal": "-|1|2",
	...Object.fromEntries(
		["team", "badge", "note", "tag", "node"].map((model) => [model, RECORDS]),
	),
	bolt: "123",
	seal: "12",
	owners: "many many none none one one",
};

/** Runs a write that has to fail, returns the code of the error */
export const codeOf = async (write: () => Promise<unknown>) => {
	try {
		await write();
	} catch (error) {
		return (error as { code?: string }).code;
	}
	return "no error";
};

export const linked = (record: unknown, field: string) => {
	const value = (record as Row)[field];
	if (value === null) return "-";
	return (
		([value].flat() as Row[])
			.map((related) => related["name"])
			.sort()
			.join("") || "-"
	);
};

/** Runs a write and compares everything that is not the same as before */
export const expectChange = async (
	write: () => Promise<unknown>,
	changed: State | string,
) => {
	dirty = true;
	if (typeof changed === "string") {
		expect(await codeOf(write)).toBe(changed);
		expect(await readState(), "changed nothing").toEqual(START);
	} else {
		await write();
		expect(await readState()).toEqual({ ...START, ...changed });
	}
};
export const update = (owner: string, data: unknown, model = "item") =>
	datrix.update(model, ids[model]![owner]!, data as never);
export const create = async (model: string, data: Row) =>
	(await datrix.create(model, data as never)).id;

/** START after the owner "one" was deleted */
export const withoutOne: State = {
	"item.team": "-|2",
	"item.badge": "-|2",
	"item.notes": "-|23",
	"item.tags": "-|12",
	"item.bolts": "-|23",
	"item.seal": "-|2",
	bolt: "23",
	seal: "2",
	owners: "many many none none one",
};
/** START with an item "new" that is linked to `team` only */
export const added = (team: string): State => ({
	...Object.fromEntries(
		Object.entries(START)
			.filter(([key]) => key.startsWith("item."))
			.map(([key, value]) => [key, `${value}|-`]),
	),
	"item.team": `-|1|2|${team || "-"}`,
	owners: "many many new none none one one",
});
