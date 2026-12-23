/**
 * Unlinking hasOne / hasMany records only touches records of that parent.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datrix, FieldDefinition, SchemaDefinition } from "@datrix/core";
import {
	createDatrixWithSchemas,
	getTmpDir,
} from "../../migration/e2e/setup/config";
import { dropAllTables } from "../../migration/e2e/setup/helpers";

const relation = (
	kind: "hasOne" | "hasMany" | "belongsTo",
	model: string,
	foreignKey: string,
	required = false,
): FieldDefinition => ({
	type: "relation",
	kind,
	model,
	foreignKey,
	...(required && { required }),
});

const schemas: SchemaDefinition[] = [
	{
		name: "book",
		fields: {
			title: { type: "string" },
			shelf: relation("belongsTo", "shelf", "shelfId"),
		},
	},
	{ name: "label", fields: { title: { type: "string" } } },
	{
		name: "bolt",
		fields: {
			title: { type: "string" },
			shelf: relation("belongsTo", "shelf", "shelfId", true),
		},
	},
	{
		name: "shelf",
		fields: {
			title: { type: "string" },
			books: relation("hasMany", "book", "shelfId"),
			bolts: relation("hasMany", "bolt", "shelfId"),
			label: relation("hasOne", "label", "shelfId"),
		},
	},
];

describe("Unlinking hasOne / hasMany records", () => {
	let datrix: Datrix;

	beforeAll(async () => {
		datrix = await createDatrixWithSchemas(getTmpDir("unlink_records"), [
			...schemas,
		]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	});

	afterAll(async () => {
		await datrix.shutdown();
	});

	const create = async (model: string, data: Record<string, unknown> = {}) =>
		(await datrix.create(model, { title: model, ...data } as never)).id;
	const update = (id: unknown, data: Record<string, unknown>) =>
		datrix.update("shelf", id as never, data as never);
	const linked = async (id: unknown, field: string) => {
		const shelf = (await datrix.findById(
			"shelf",
			id as never,
			{
				populate: { [field]: true },
			} as never,
		)) as unknown as Record<string, unknown>;
		const value = shelf[field] as { id: unknown } | { id: unknown }[] | null;
		return value === null ? [] : [value].flat().map((record) => record.id);
	};

	it.each([
		["hasMany", "books", "book"],
		["hasOne", "label", "label"],
	])("%s: disconnect", async (_kind, field, model) => {
		const record = await create(model);
		const a = await create("shelf", { [field]: { connect: [record] } });
		const b = await create("shelf");
		expect(await linked(a, field)).toEqual([record]);

		// moved to another parent in the meantime
		await update(b, { [field]: { connect: [record] } });
		await update(a, { [field]: { disconnect: [record] } });
		expect(await linked(b, field)).toEqual([record]);

		await update(b, { [field]: { disconnect: [record] } });
		expect(await linked(b, field)).toEqual([]);
	});

	it("hasMany: disconnects only its own of several records", async () => {
		const [x, y] = [await create("book"), await create("book")];
		const a = await create("shelf", { books: [x] });
		const b = await create("shelf", { books: [y] });
		await update(a, { books: { disconnect: [x, y] } });
		expect(await linked(a, "books")).toEqual([]);
		expect(await linked(b, "books")).toEqual([y]);
	});

	it("hasMany: set keeps records that require their parent", async () => {
		const [a, b] = [await create("shelf"), await create("shelf")];
		const kept = await create("bolt", { shelf: a });
		const taken = await create("bolt", { shelf: b });
		await update(a, { bolts: { set: [kept, taken] } });
		expect(await linked(a, "bolts")).toHaveLength(2);
		expect(await linked(b, "bolts")).toEqual([]);
	});

	it("hasOne: connecting and setting the same record again", async () => {
		const label = await create("label");
		const a = await create("shelf", { label: { connect: [label] } });
		await update(a, { label: { connect: [label] } });
		await update(a, { label: { set: [label] } });
		expect(await linked(a, "label")).toEqual([label]);

		const next = await create("label");
		await update(a, { label: { set: [next] } });
		expect(await linked(a, "label")).toEqual([next]);
	});
});
