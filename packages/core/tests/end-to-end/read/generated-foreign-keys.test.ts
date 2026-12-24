/**
 * The column of a relation is not a field: queries name the relation. A column
 * that the schema declares itself stays an ordinary field.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTestIdType, getTmpDir, setupTables } from "../setup";

const named = { name: { type: "string", required: true } } as const;

const schemas = [
	defineSchema({
		name: "writer",
		fields: {
			...named,
			notes: { type: "relation", kind: "hasMany", model: "note" },
		},
	}),
	defineSchema({ name: "note", fields: named }),
	defineSchema({
		name: "post",
		fields: {
			...named,
			author: { type: "relation", kind: "belongsTo", model: "writer" },
			comments: { type: "relation", kind: "hasMany", model: "comment" },
		},
		indexes: [{ fields: ["authorId"] }],
	}),
	defineSchema({
		name: "comment",
		fields: {
			...named,
			post: { type: "relation", kind: "belongsTo", model: "post" },
		},
	}),
	defineSchema({
		name: "seat",
		fields: {
			...named,
			ownerId: {
				type: getTestIdType() === "uuid" ? "uuid" : "number",
			},
			owner: { type: "relation", kind: "belongsTo", model: "writer" },
		},
	}),
	defineSchema({
		name: "card",
		fields: {
			...named,
			holder: { type: "relation", kind: "belongsTo", model: "writer" },
		},
		indexes: [{ fields: ["holderId"], unique: true }],
	}),
];

describe("Generated foreign keys", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("generated_foreign_keys");
	let ann: DatrixId;
	let post: DatrixId;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
		ann = (await datrix.create("writer", { name: "ann" } as never)).id;
		post = (await datrix.create("post", { name: "p", author: ann } as never))
			.id;
		await datrix.create("post", { name: "none" } as never);
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const column = () => ({ authorId: ann });
	const find = (options: object) => () =>
		datrix.findMany("post", options as never);

	it.each<[string, () => Promise<unknown>]>([
		["where", () => find({ where: column() })()],
		["where, operator", find({ where: { authorId: { $null: true } } })],
		["where, $and", () => find({ where: { $and: [column()] } })()],
		["where, $or", () => find({ where: { $or: [column()] } })()],
		["where, $not", () => find({ where: { $not: column() } })()],
		[
			"where of a relation",
			() => datrix.findMany("comment", { where: { post: column() } } as never),
		],
		[
			"where of a populated relation",
			() =>
				datrix.findMany("comment", {
					populate: { post: { where: column() } },
				} as never),
		],
		[
			"where, column of a hasMany",
			find({ where: { comments: { postId: 1 } } }),
		],
		[
			"where, relation declared on the other side only",
			() => datrix.count("note", { writerId: ann } as never),
		],
		["count", () => datrix.count("post", column() as never)],
		["orderBy", find({ orderBy: ["-authorId"] })],
		["select", find({ select: ["name", "authorId"] })],
		[
			"select of a populated relation",
			() =>
				datrix.findMany("comment", {
					populate: { post: { select: ["authorId"] } },
				} as never),
		],
		[
			"create",
			() => datrix.create("post", { name: "x", ...column() } as never),
		],
		["raw create", () => datrix.raw.create("post", { name: "x", ...column() })],
		["update", () => datrix.update("post", post, { authorId: null } as never)],
		[
			"nested create",
			() =>
				datrix.create("comment", {
					name: "c",
					post: { create: { name: "x", ...column() } },
				} as never),
		],
		[
			"updateMany",
			() =>
				datrix.updateMany("post", column() as never, { name: "x" } as never),
		],
		["deleteMany", () => datrix.deleteMany("post", column() as never)],
		[
			"conflictOn",
			() =>
				datrix.upsert(
					"card",
					{ name: "x", holder: ann } as never,
					{ conflictOn: ["holderId"] } as never,
				),
		],
	])("are no field in %s", async (_title, run) => {
		await expect(run()).rejects.toMatchObject({ code: "INVALID_FIELD" });
		expect(await datrix.count("post")).toBe(2);
	});

	it("are not offered in the error", async () => {
		const error = await find({ where: { other: 1 } })().catch((e) => e);
		expect(error.context.availableFields).toContain("author");
		expect(error.context.availableFields).not.toContain("authorId");
	});

	it("are reached by the relation", async () => {
		const names = async (where: object) =>
			(await datrix.findMany("post", { where } as never)).map(
				(row) => row["name"],
			);
		expect(await names({ author: ann })).toEqual(["p"]);
		expect(await names({ author: { id: { $in: [ann] } } })).toEqual(["p"]);
		expect(await names({ author: null })).toEqual(["none"]);

		const [row] = await datrix.findMany("post", {
			where: { author: ann },
			select: ["name"],
			populate: { author: { select: ["id"] } },
		} as never);
		expect(row).toMatchObject({ name: "p", author: { id: ann } });
		expect(row).not.toHaveProperty("authorId");

		await datrix.upsert(
			"card",
			{ name: "a", holder: ann } as never,
			{ conflictOn: ["holder"] } as never,
		);
		await datrix.upsert(
			"card",
			{ name: "b", holder: ann } as never,
			{ conflictOn: ["holder"] } as never,
		);
		expect(await datrix.count("card", { name: "b" } as never)).toBe(1);
		expect(await datrix.count("card")).toBe(1);
	});

	it("count by group", async () => {
		const groups = await datrix.countMany("post", {
			groupBy: ["authorId"],
			where: { author: ann },
		} as never);
		expect(groups).toEqual([{ authorId: ann, count: 1 }]);
	});

	it("stay a field when the schema declares the column", async () => {
		const { id } = await datrix.create("seat", {
			name: "s",
			ownerId: ann,
		} as never);
		const rows = await datrix.findMany("seat", {
			where: { ownerId: ann },
			orderBy: ["ownerId"],
			select: ["ownerId"],
			populate: ["owner"],
		} as never);
		expect(rows).toEqual([
			expect.objectContaining({
				id,
				ownerId: ann,
				owner: expect.objectContaining({ name: "ann" }),
			}),
		]);
	});
});
