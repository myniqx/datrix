/**
 * Filters on relations that lead to the same model again:
 * the same records on every database.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId, FallbackWhereClause } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

const personSchema = defineSchema({
	name: "person",
	fields: {
		name: { type: "string", required: true },
		note: { type: "string" },
		parent: { type: "relation", kind: "belongsTo", model: "person" },
		children: {
			type: "relation",
			kind: "hasMany",
			model: "person",
			foreignKey: "parentId",
		},
		successor: {
			type: "relation",
			kind: "hasOne",
			model: "person",
			foreignKey: "predecessorId",
		},
		friends: { type: "relation", kind: "manyToMany", model: "person" },
		tags: { type: "relation", kind: "manyToMany", model: "tag" },
		team: { type: "relation", kind: "belongsTo", model: "team" },
	},
} as const);

const tagSchema = defineSchema({
	name: "tag",
	fields: { name: { type: "string", required: true } },
} as const);

const teamSchema = defineSchema({
	name: "team",
	fields: {
		name: { type: "string", required: true },
		motto: { type: "string" },
		members: { type: "relation", kind: "hasMany", model: "person" },
	},
} as const);

type Where = FallbackWhereClause;
type Case = readonly [title: string, where: () => Where, expected: string[]];

describe("Relation filters", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("relation_where");
	const ids: Record<string, DatrixId> = {};

	/**
	 * root > a > b > c by `parent`, `lone` has no relation at all
	 *
	 *        team  tags  friends  successor  note
	 * root   red                  a          n
	 * a      red   x, y  b        b          n
	 * b      blue  x     c
	 * c            y     a                   n
	 * lone
	 */
	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [personSchema, tagSchema, teamSchema],
		}))();
		await setupTables(datrix);

		const add = async (model: string, key: string, data: object) => {
			ids[key] = (await datrix.create(model, data as never)).id;
		};
		await add("team", "red", { name: "red", motto: "go" });
		await add("team", "blue", { name: "blue" });
		await add("tag", "x", { name: "x" });
		await add("tag", "y", { name: "y" });
		await add("person", "root", { name: "root", note: "n", team: ids["red"] });
		await add("person", "a", {
			name: "a",
			note: "n",
			team: ids["red"],
			parent: ids["root"],
			tags: [ids["x"], ids["y"]],
		});
		await add("person", "b", {
			name: "b",
			team: ids["blue"],
			parent: ids["a"],
			tags: [ids["x"]],
		});
		await add("person", "c", {
			name: "c",
			note: "n",
			parent: ids["b"],
			tags: [ids["y"]],
			friends: [ids["a"]],
		});
		await add("person", "lone", { name: "lone" });
		const set = (name: string, data: object) =>
			datrix.update("person", ids[name]!, data as never);
		await set("root", { successor: ids["a"] });
		await set("a", { successor: ids["b"], friends: [ids["b"]] });
		await set("b", { friends: [ids["c"]] });
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const names = async (where: Where) =>
		(
			await datrix.findMany<{ id: DatrixId; name: string }>("person", {
				where,
				orderBy: [{ field: "name", direction: "asc" }],
			} as never)
		).map((person) => person.name);

	const check = async (where: Where, expected: readonly string[]) => {
		expect(await names(where)).toEqual(expected);
		expect(await datrix.count("person", where)).toBe(expected.length);
	};

	const sameModel: readonly Case[] = [
		[
			"belongsTo twice",
			() => ({ parent: { parent: { name: "root" } } }),
			["b"],
		],
		[
			"belongsTo three times",
			() => ({ parent: { parent: { parent: { name: "root" } } } }),
			["c"],
		],
		[
			"hasOne twice, by id",
			() => ({ successor: { successor: ids["b"]! } }),
			["root"],
		],
		["hasMany twice", () => ({ children: { children: { name: "c" } } }), ["a"]],
		[
			"manyToMany twice",
			() => ({ friends: { friends: { name: "c" } } }),
			["a"],
		],
		[
			"manyToMany three times",
			() => ({ friends: { friends: { friends: { name: "b" } } } }),
			["b"],
		],
		["there and back", () => ({ parent: { children: { name: "b" } } }), ["b"]],
		[
			"different relations to the same model",
			() => ({ parent: { friends: { parent: { name: "b" } } } }),
			["c"],
		],
		[
			"through another model",
			() => ({ team: { members: { tags: { name: "x" } } } }),
			["a", "b", "root"],
		],
		[
			"in branches of $or",
			() => ({
				$or: [
					{ parent: { name: "root" } },
					{ parent: { parent: { name: "root" } } },
				],
			}),
			["a", "b"],
		],
		[
			"in branches of $and",
			() => ({
				$and: [
					{ parent: { name: "b" } },
					{ parent: { parent: { name: "a" } } },
				],
			}),
			["c"],
		],
		[
			"$or below a relation",
			() => ({
				parent: { $or: [{ parent: { name: "a" } }, { parent: null }] },
			}),
			["a", "c"],
		],
		[
			"$and about different related records",
			() => ({ $and: [{ tags: { name: "x" } }, { tags: { name: "y" } }] }),
			["a"],
		],
		[
			"$or about different related records",
			() => ({ $or: [{ tags: { name: "x" } }, { tags: { name: "y" } }] }),
			["a", "b", "c"],
		],
	];

	describe("same model on several levels", () => {
		it.each(sameModel)("%s", (_title, where, expected) =>
			check(where(), expected),
		);

		it("in the where of populate", async () => {
			const children = async (where: Where, limit?: number) => {
				const person = await datrix.findOne(
					"person",
					{ name: "a" } as never,
					{
						populate: { children: { where, ...(limit && { limit }) } },
					} as never,
				);
				return (
					person as unknown as { children: { name: string }[] }
				).children.map(({ name }) => name);
			};
			for (const limit of [undefined, 5]) {
				expect(
					await children({ parent: { parent: { name: "root" } } }, limit),
				).toEqual(["b"]);
				expect(await children({ children: { name: "c" } }, limit)).toEqual([
					"b",
				]);
				expect(await children({ children: { name: "b" } }, limit)).toEqual([]);
			}
		});

		it("together with populate, order and select", async () => {
			const found = await datrix.findMany("person", {
				where: {
					$or: [
						{ parent: { parent: { name: "root" } } },
						{ tags: { name: { $in: ["x", "y"] } } },
					],
				},
				select: ["note"],
				populate: { parent: true, tags: true },
				orderBy: [{ field: "name", direction: "desc" }],
				limit: 2,
			} as never);
			expect(found).toMatchObject([
				{ parent: { name: "b" }, tags: [{ name: "y" }] },
				{ parent: { name: "a" }, tags: [{ name: "x" }] },
			]);
		});
	});

	describe("update and delete", () => {
		it.each(sameModel)("%s", async (_title, where, expected) => {
			const rows = await datrix.updateMany(
				"person",
				where() as never,
				{
					note: "changed",
				} as never,
			);
			expect(rows).toHaveLength(expected.length);
			try {
				expect(await names({ note: "changed" })).toEqual(expected);
			} finally {
				for (const name of ["a", "b", "c", "lone", "root"]) {
					const note = ["root", "a", "c"].includes(name) ? "n" : null;
					await datrix.update("person", ids[name]!, { note } as never);
				}
			}
		});

		it("deletes the matching records only", async () => {
			const add = async (name: string, parent?: DatrixId) =>
				(
					await datrix.create("person", {
						name,
						...(parent !== undefined && { parent }),
					} as never)
				).id;
			const one = await add("tmp-1");
			const two = await add("tmp-2", one);
			await add("tmp-3", two);
			const tmp = { name: { $like: "tmp-%" } };

			await datrix.deleteMany("person", {
				...tmp,
				parent: { parent: { name: "tmp-1" } },
			} as never);
			expect(await names(tmp)).toEqual(["tmp-1", "tmp-2"]);
			await datrix.deleteMany("person", tmp as never);
			expect(await names({})).toEqual(["a", "b", "c", "lone", "root"]);
		});
	});
});
