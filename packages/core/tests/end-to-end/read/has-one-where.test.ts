/**
 * Filters on a hasOne relation: by id, and "has a / has no related record".
 * The foreign key is in the related table, unlike with belongsTo.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId, FallbackWhereClause } from "@datrix/core";
import fs from "node:fs/promises";
import { getMissingId, getTestEnv, getTmpDir, setupTables } from "../setup";

const personSchema = defineSchema({
	name: "person",
	fields: {
		name: { type: "string", required: true },
		profile: { type: "relation", kind: "hasOne", model: "profile" },
		team: { type: "relation", kind: "belongsTo", model: "team" },
		// Self relation: the foreign key is in the same table
		successor: {
			type: "relation",
			kind: "hasOne",
			model: "person",
			foreignKey: "predecessorId",
		},
	},
} as const);

const profileSchema = defineSchema({
	name: "profile",
	fields: {
		bio: { type: "string" },
		photo: { type: "relation", kind: "hasOne", model: "photo" },
	},
} as const);

const photoSchema = defineSchema({
	name: "photo",
	fields: { file: { type: "string", required: true } },
} as const);

const teamSchema = defineSchema({
	name: "team",
	fields: {
		name: { type: "string", required: true },
		members: { type: "relation", kind: "hasMany", model: "person" },
		badge: { type: "relation", kind: "hasOne", model: "photo" },
	},
} as const);

describe("hasOne filters", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("has_one_where");
	const profiles: Record<string, DatrixId> = {};
	const people: Record<string, DatrixId> = {};

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [personSchema, profileSchema, photoSchema, teamSchema],
		}))();
		await setupTables(datrix);

		const red = await datrix.create("team", { name: "red" });
		const blue = await datrix.create("team", {
			name: "blue",
			badge: { create: { file: "blue.png" } },
		});
		// ann: profile with photo, bob: profile only, cem and dee: none
		// bob follows ann, cem follows bob
		for (const [name, team] of [
			["cem", red.id],
			["bob", red.id],
			["ann", blue.id],
			["dee", undefined],
		] as const) {
			const person = await datrix.create("person", {
				name,
				...(team && { team }),
				...(name === "bob" && { successor: people["cem"] }),
				...(name === "ann" && { successor: people["bob"] }),
			});
			people[name] = person.id;
		}
		for (const name of ["ann", "bob"]) {
			const profile = await datrix.create("profile", {
				bio: `about ${name}`,
				...(name === "ann" && { photo: { create: { file: "ann.png" } } }),
			});
			profiles[name] = profile.id;
			await datrix.update("person", people[name]!, { profile: profile.id });
		}
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const names = async (where: FallbackWhereClause) =>
		(
			await datrix.findMany<{ id: DatrixId; name: string }>("person", {
				where,
				orderBy: [{ field: "name", direction: "asc" }],
			} as never)
		).map((person) => person.name);

	it("finds the owner of a record by its id", async () => {
		expect(await names({ profile: profiles["ann"]! })).toEqual(["ann"]);
		expect(await names({ profile: String(profiles["bob"]) })).toEqual(["bob"]);
		expect(await names({ profile: getMissingId() })).toEqual([]);
		expect(await names({ successor: people["bob"]! })).toEqual(["ann"]);
	});

	it("rejects a value that is not an id", async () => {
		await expect(names({ profile: "not an id" })).rejects.toThrow(/profile|id/);
	});

	it.each<[string, FallbackWhereClause, string[]]>([
		["null", { profile: null }, ["cem", "dee"]],
		["$null: true", { profile: { $null: true } }, ["cem", "dee"]],
		["$null: false", { profile: { $null: false } }, ["ann", "bob"]],
		["$notNull: true", { profile: { $notNull: true } }, ["ann", "bob"]],
		["$notNull: false", { profile: { $notNull: false } }, ["cem", "dee"]],
		[
			"text of a query string",
			{ profile: { $null: "true" } } as never,
			["cem", "dee"],
		],
		["$not", { $not: { profile: null } }, ["ann", "bob"]],
		[
			"$not $notNull",
			{ $not: { profile: { $notNull: true } } },
			["cem", "dee"],
		],
		[
			"$or",
			{ $or: [{ profile: null }, { name: "ann" }] },
			["ann", "cem", "dee"],
		],
		["$and", { $and: [{ profile: null }, { name: "cem" }] }, ["cem"]],
		["next to another field", { profile: null, name: "dee" }, ["dee"]],
		["self relation, without", { successor: null }, ["cem", "dee"]],
		["self relation, with", { successor: { $notNull: true } }, ["ann", "bob"]],
		[
			"two hasOne relations",
			{ successor: { $null: false }, profile: { $null: false } },
			["ann", "bob"],
		],
		["below a hasOne", { profile: { photo: null } }, ["bob"]],
		["below a hasOne, with", { profile: { photo: { $null: false } } }, ["ann"]],
		["below a belongsTo", { team: { badge: null } }, ["bob", "cem"]],
		["below the self relation", { successor: { successor: null } }, ["bob"]],
		[
			"below the self relation, with",
			{ successor: { successor: { $notNull: true } } },
			["ann"],
		],
		[
			"$or below a relation",
			{ successor: { $or: [{ successor: null }, { profile: null }] } },
			["bob"],
		],
		[
			"$not below a relation",
			{ successor: { $not: { successor: { $notNull: true } } } },
			["bob"],
		],
		[
			"next to a relation that needs a join",
			{ team: { name: "red" }, profile: null },
			["cem"],
		],
		[
			"in $or with a relation that needs a join",
			{ $or: [{ team: { name: "blue" } }, { profile: null }] },
			["ann", "cem", "dee"],
		],
	])("%s", async (_title, where, expected) => {
		expect(await names(where)).toEqual(expected);
		expect(await datrix.count("person", where)).toBe(expected.length);
	});

	it("works below a hasMany relation", async () => {
		const teams = await datrix.findMany("team", {
			where: { members: { profile: null } },
		});
		expect(teams.map((team) => team["name"])).toEqual(["red"]);
	});

	it("filters the records of a populated relation", async () => {
		const [red] = await datrix.findMany("team", {
			where: { name: "red" },
			populate: { members: { where: { profile: null } } },
		});
		expect(
			(red as unknown as { members: { name: string }[] }).members.map(
				(member) => member.name,
			),
		).toEqual(["cem"]);
	});

	it("filters the records of a populated relation with a limit", async () => {
		const [red] = await datrix.findMany("team", {
			where: { name: "red" },
			populate: { members: { where: { profile: { $null: false } }, limit: 5 } },
		});
		expect(
			(red as unknown as { members: { name: string }[] }).members.map(
				(member) => member.name,
			),
		).toEqual(["bob"]);
	});

	it("still works together with populate", async () => {
		const [ann] = await datrix.findMany("person", {
			where: { profile: { $notNull: true }, team: { name: "blue" } },
			populate: { profile: true, team: true },
		});
		expect(ann).toMatchObject({
			name: "ann",
			profile: { bio: "about ann" },
			team: { name: "blue" },
		});
	});

	it("is refused with an adapter older than core", async () => {
		// Up to 0.3.2, some adapters matched nothing instead of failing
		const { adapter, idType } = await getTestEnv(tmpDir, { skipCreate: true });
		Object.defineProperty(adapter, "migrationLevel", { value: 2 });
		const old = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [personSchema, profileSchema, photoSchema, teamSchema],
		}))();
		for (const profile of [profiles["ann"]!, null, { $null: false }]) {
			await expect(
				old.findMany("person", { where: { profile } }),
			).rejects.toThrow(/older than @datrix\/core/);
		}
		expect(
			await old.findMany("person", { where: { team: null } }),
		).toHaveLength(1);
		await old.shutdown();
	});

	describe("update and delete", () => {
		const without = async () => {
			await datrix.createMany("person", [
				{ name: "tmp-1" },
				{ name: "tmp-2" },
			] as never);
		};

		it("updates and deletes records without a related record", async () => {
			await without();
			const own = { name: { $like: "tmp-%" } };
			const updated = await datrix.updateMany(
				"person",
				{ ...own, profile: null },
				{ name: "tmp-new" },
			);
			expect(updated).toHaveLength(2);
			expect(await names({ name: "tmp-new" })).toEqual(["tmp-new", "tmp-new"]);

			const deleted = await datrix.deleteMany("person", {
				...own,
				profile: null,
			});
			expect(deleted).toHaveLength(2);
			expect(await names({})).toEqual(["ann", "bob", "cem", "dee"]);
		});

		it("does so for a self relation", async () => {
			await without();
			await datrix.updateMany(
				"person",
				{ name: { $like: "tmp-%" }, successor: null },
				{ name: "tmp-new" },
			);
			expect(await names({ name: "tmp-new" })).toHaveLength(2);
			await datrix.deleteMany("person", {
				name: { $like: "tmp-%" },
				successor: { $null: true },
			});
			expect(await names({})).toEqual(["ann", "bob", "cem", "dee"]);
		});

		it("updates by the id of a related record", async () => {
			await datrix.updateMany(
				"person",
				{ profile: profiles["bob"]! },
				{ name: "bob2" },
			);
			await datrix.updateMany(
				"person",
				{ successor: people["cem"]! },
				{ name: "bob" },
			);
			expect(await names({})).toEqual(["ann", "bob", "cem", "dee"]);
		});

		it("deletes nothing when every match has a related record", async () => {
			await datrix.deleteMany("person", { name: "ann", profile: null });
			expect(await names({ name: "ann" })).toEqual(["ann"]);
		});
	});
});
