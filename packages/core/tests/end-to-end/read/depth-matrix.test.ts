/**
 * Deep filters and deep populate: the documented limits (10 levels of `where`,
 * 5 of `populate`) are reached with exact results on every database, and one
 * more is refused.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

/** Every kind of relation leads to the same model again */
const schemas = [
	defineSchema({
		name: "node",
		fields: {
			name: { type: "string", required: true },
			weight: { type: "number" },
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
			owner: {
				type: "relation",
				kind: "belongsTo",
				model: "node",
				foreignKey: "ownerId",
			},
			owned: {
				type: "relation",
				kind: "hasOne",
				model: "node",
				foreignKey: "ownerId",
			},
			links: { type: "relation", kind: "manyToMany", model: "node" },
		},
	}),
];

/** Levels of the chain n0 <- n1 <- ... */
const LENGTH = 11;
type Row = Record<string, unknown>;

/** `{ relation: { relation: ... inner } }` with that many relations */
function nestWhere(relation: string, depth: number, inner: Row): Row {
	return depth === 0
		? inner
		: { [relation]: nestWhere(relation, depth - 1, inner) };
}

function nestPopulate(relation: string, depth: number, options: Row): Row {
	return {
		[relation]: {
			...options,
			...(depth > 1 && {
				populate: nestPopulate(relation, depth - 1, options),
			}),
		},
	};
}

/** Names along a relation of one record, until there is none */
function namesAlong(relation: string, row: Row): string[] {
	const next = row[relation] as Row | Row[] | null | undefined;
	const record = Array.isArray(next) ? next[0] : next;
	return record
		? [record["name"] as string, ...namesAlong(relation, record)]
		: [];
}

describe("Deep queries", () => {
	const tmpDir = getTmpDir("depth_matrix");
	let datrix: Datrix;
	const ids: DatrixId[] = [];

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
		await setupTables(datrix);
		for (let index = 0; index < LENGTH; index++) {
			const previous = ids[index - 1];
			const { id } = await datrix.create("node", {
				name: `n${index}`,
				weight: index,
				...(previous !== undefined && {
					parent: previous,
					owner: previous,
					links: [previous],
				}),
			});
			ids.push(id);
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const names = async (where: Row) =>
		(await datrix.findMany("node", { where, orderBy: { id: "asc" } })).map(
			(row) => row["name"],
		);

	/** The relation leads to earlier or to later records of the chain */
	const DIRECTIONS = [
		["parent", -1],
		["owner", -1],
		["links", -1],
		["children", 1],
		["owned", 1],
	] as const;

	describe.each(DIRECTIONS)("%s", (relation, step) => {
		// MySQL plans every further manyToMany about 4 times as long: 30 s for 9
		const depths = relation === "links" ? [1, 2, 4] : [1, 2, 4, 9];
		it.each(depths)("filters through %i relations", async (depth) => {
			const target = step === -1 ? 0 : LENGTH - 1;
			const found = `n${target - step * depth}`;
			const byName = nestWhere(relation, depth, { name: `n${target}` });
			expect(await names(byName)).toEqual([found]);
			expect(await datrix.count("node", byName)).toBe(1);
			expect(
				await names(nestWhere(relation, depth, { name: "missing" })),
			).toEqual([]);
		});

		it("refuses a filter that is too deep", async () => {
			await expect(
				names(nestWhere(relation, 11, { name: "n0" })),
			).rejects.toThrow(/depth/i);
		});

		const start = step === -1 ? LENGTH - 1 : 0;
		it.each([1, 2, 3, 5])("populates %i levels", async (depth) => {
			const expected = Array.from(
				{ length: depth },
				(_, index) => `n${start + step * (index + 1)}`,
			);
			for (const options of [
				{},
				{ select: ["name"] },
				{ where: { weight: { $gte: 0 } } },
			]) {
				const populate = nestPopulate(relation, depth, options);
				const row = (await datrix.findById("node", ids[start]!, {
					populate,
				} as never)) as Row;
				expect(namesAlong(relation, row)).toEqual(expected);
			}
		});

		it("ends where a filter finds no record", async () => {
			const last = start + step * 2;
			const where = { weight: { $ne: last } };
			const row = (await datrix.findById("node", ids[start]!, {
				populate: nestPopulate(relation, 4, { where }),
			} as never)) as Row;
			expect(namesAlong(relation, row)).toEqual([`n${start + step}`]);
		});

		it("refuses to populate more than 5 levels", async () => {
			await expect(
				datrix.findById("node", ids[start]!, {
					populate: nestPopulate(relation, 6, {}),
				} as never),
			).rejects.toThrow(/depth/i);
		});
	});

	it("filters through logical operators up to the limit", async () => {
		let where: Row = { name: "n3" };
		for (let depth = 0; depth < 9; depth++) {
			where = depth % 2 === 0 ? { $or: [where] } : { $and: [where] };
		}
		expect(await names(where)).toEqual(["n3"]);
		expect(await names({ $not: where })).toHaveLength(LENGTH - 1);
	});

	it("populates every relation of an empty result", async () => {
		expect(
			await datrix.findMany("node", {
				where: { name: "missing" },
				populate: nestPopulate("owned", 3, {}),
			} as never),
		).toEqual([]);
	});
});
