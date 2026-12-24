/**
 * A field that is `undefined` counts as left out: it keeps its value. Only
 * `null` removes a value.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixEntry } from "@datrix/core";
import fs from "node:fs/promises";
import { getTestEnv, getTmpDir, setupTables } from "../setup";

interface Person extends DatrixEntry {
	email: string;
	name?: string | null;
	age?: number | null;
	teamId?: DatrixEntry["id"] | null;
}

const dates = {
	createdAt: expect.any(Date),
	updatedAt: expect.any(Date),
};

let hookData: Record<string, unknown> | undefined;

const schemas = [
	defineSchema({
		name: "team",
		fields: {
			title: { type: "string", required: true },
			motto: { type: "string" },
			members: { type: "relation", kind: "hasMany", model: "person" },
		},
	}),
	defineSchema({
		name: "skill",
		fields: { title: { type: "string", required: true } },
	}),
	defineSchema({
		name: "person",
		fields: {
			email: { type: "string", required: true, unique: true },
			name: { type: "string" },
			age: { type: "number" },
			team: { type: "relation", kind: "belongsTo", model: "team" },
			skills: { type: "relation", kind: "manyToMany", model: "skill" },
		},
		hooks: {
			beforeUpdate: (query) => ({
				...query,
				data: { ...query.data, ...hookData },
			}),
			beforeUpsert: (query) => ({
				...query,
				data: query.data.map((item) => ({ ...item, ...hookData })),
			}),
		},
	}),
];

describe("Undefined values in writes", () => {
	const tmpDir = getTmpDir("undefined_values");
	let datrix: Datrix;
	let ann: DatrixEntry;
	let team: DatrixEntry;
	let skill: DatrixEntry;

	const read = () =>
		datrix.findMany<Person>("person", {
			select: ["email", "name", "age"],
			populate: {
				team: { select: ["title", "motto"] },
				skills: { select: ["title"] },
			},
			orderBy: ["email"],
		} as never);

	const stored = () => ({
		...dates,
		id: ann.id,
		email: "ann@test.com",
		name: "Ann",
		age: 30,
		team: { ...dates, id: team.id, title: "Red", motto: "Go" },
		skills: [{ ...dates, id: skill.id, title: "Chess" }],
	});

	beforeEach(async () => {
		hookData = undefined;
		if (!datrix) {
			await fs.rm(tmpDir, { recursive: true, force: true });
			await fs.mkdir(tmpDir, { recursive: true });
			const { adapter, idType } = await getTestEnv(tmpDir);
			datrix = await defineConfig(() => ({ adapter, idType, schemas }))();
			await setupTables(datrix);
		}
		await datrix.deleteMany("person", {});
		await datrix.deleteMany("team", {});
		await datrix.deleteMany("skill", {});
		team = await datrix.create("team", { title: "Red", motto: "Go" });
		skill = await datrix.create("skill", { title: "Chess" });
		ann = await datrix.create("person", {
			email: "ann@test.com",
			name: "Ann",
			age: 30,
			team: team.id,
			skills: [skill.id],
		});
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const nothing = {
		email: undefined,
		name: undefined,
		team: undefined,
		skills: undefined,
	};

	it.each<[string, () => Promise<unknown>]>([
		["update", () => datrix.update("person", ann.id, { ...nothing, age: 31 })],
		[
			"updateMany",
			() => datrix.updateMany("person", {}, { ...nothing, age: 31 }),
		],
		[
			"raw.update",
			() => datrix.raw.update("person", ann.id, { ...nothing, age: 31 }),
		],
		[
			"upsert",
			() =>
				datrix.upsert(
					"person",
					{ ...nothing, email: "ann@test.com", age: 31 },
					{ conflictOn: ["email"] },
				),
		],
		[
			"a nested update",
			() =>
				datrix.update("team", team.id, {
					motto: undefined,
					members: {
						update: { where: { id: ann.id }, data: { ...nothing, age: 31 } },
					},
				}),
		],
	])("%s keeps what is undefined", async (_name, write) => {
		await write();
		expect(await read()).toEqual([{ ...stored(), age: 31 }]);
	});

	it("changes nothing if all fields are undefined", async () => {
		await datrix.update("person", ann.id, { ...nothing, age: undefined });
		await datrix.raw.update("person", ann.id, { ...nothing, age: undefined });
		expect(await read()).toEqual([stored()]);
	});

	it("keeps the foreign key", async () => {
		await datrix.update("person", ann.id, { team: undefined, age: 31 });
		expect(await read()).toEqual([{ ...stored(), age: 31 }]);
	});

	it("removes a value with null", async () => {
		await datrix.update("person", ann.id, { name: null, team: null });
		expect(await read()).toEqual([{ ...stored(), name: null, team: null }]);
	});

	it("keeps what a hook sets to undefined", async () => {
		hookData = { name: undefined };
		await datrix.update("person", ann.id, { name: "New", age: 31 });
		expect(await read()).toEqual([{ ...stored(), age: 31 }]);

		await datrix.upsert(
			"person",
			{ email: "ann@test.com", name: "New", age: 32 },
			{ conflictOn: ["email"] },
		);
		expect(await read()).toEqual([{ ...stored(), age: 32 }]);
	});

	it("creates records without the field", async () => {
		await datrix.createMany("person", [
			{ email: "bob@test.com", name: undefined, age: 1 },
			{ email: "cid@test.com", name: "Cid", age: undefined },
		]);
		const empty = { ...dates, id: expect.anything(), team: null, skills: [] };
		expect(await read()).toEqual([
			stored(),
			{ ...empty, email: "bob@test.com", name: null, age: 1 },
			{ ...empty, email: "cid@test.com", name: "Cid", age: null },
		]);
	});
});
