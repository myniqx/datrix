/**
 * Foreign key columns recorded by versions that let the first schema decide
 * (nullable, `setNull`, not unique) follow the belongsTo after a migration.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose } from "@datrix/core";
import type {
	Datrix,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { dropAllTables } from "./setup/helpers";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";
const isSQL = isMySQL || adapterType === "postgres";

const relation = (
	kind: "hasOne" | "hasMany" | "belongsTo",
	model: string,
	required = false,
): FieldDefinition => ({
	type: "relation",
	kind,
	model,
	foreignKey: "authorId",
	...(required && { required }),
});

const author = (kind: "hasOne" | "hasMany"): SchemaDefinition => ({
	name: "author",
	fields: { name: { type: "string" }, books: relation(kind, "book") },
});
const book = (author?: FieldDefinition): SchemaDefinition => ({
	name: "book",
	fields: { title: { type: "string" }, ...(author && { author }) },
});

describe("Foreign key columns declared on both sides", () => {
	const tmpDir = getTmpDir("foreign_key_columns");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(...schemas: SchemaDefinition[]): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, schemas);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}
	async function change(
		...schemas: SchemaDefinition[]
	): Promise<MigrationSession> {
		await datrix.shutdown();
		datrix = await createDatrixWithSchemas(tmpDir, schemas, true);
		return datrix.beginMigrate();
	}
	const create = async (model: string, data: Record<string, unknown>) =>
		(await datrix.create(model, data as never)).id;
	async function expectSettled(): Promise<void> {
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect((await diagnose(datrix)).flatMap((r) => r.issues)).toEqual([]);
	}

	it.each([false, true])(
		"creates the column a required belongsTo asks for (reversed: %s)",
		async (reversed) => {
			const schemas = [
				author("hasMany"),
				book(relation("belongsTo", "author", true)),
			];
			await setup(...(reversed ? schemas.reverse() : schemas));
			await expectSettled();
			const a = await create("author", { name: "a" });
			await create("book", { title: "b", author: a });
			await expect(create("book", { title: "c" })).rejects.toThrow();
			await datrix.delete("author", a);
			expect(await datrix.count("book")).toBe(0);
		},
	);

	it("allows one record per parent for hasOne", async () => {
		await setup(book(relation("belongsTo", "author")), author("hasOne"));
		const a = await create("author", { name: "a" });
		await create("book", { title: "b", author: a });
		await expect(create("book", { title: "c", author: a })).rejects.toThrow(
			/unique|duplicate/i,
		);
		await create("book", { title: "d" });
		await create("book", { title: "e" });
		await expectSettled();
	});

	it("makes an optional column required and keeps its values", async () => {
		await setup(author("hasMany"), book());
		const b = await create("book", { title: "b" });
		const a = await create("author", { name: "a", books: [b] });

		const session = await change(
			author("hasMany"),
			book(relation("belongsTo", "author", true)),
		);
		expect(await session.findDataConflicts()).toEqual([]);
		await session.apply();
		await expectSettled();
		expect(await datrix.count("book")).toBe(1);
		await datrix.delete("author", a);
		expect(await datrix.count("book")).toBe(0);
	});

	it.runIf(isSQL)("asks about rows without a value", async () => {
		await setup(author("hasMany"), book());
		const a = await create("author", { name: "a" });
		await create("book", { title: "b" });

		const session = await change(
			author("hasMany"),
			book(relation("belongsTo", "author", true)),
		);
		await expect(session.apply()).rejects.toThrow(/nothing was changed/i);
		const [conflict] = await session.findDataConflicts();
		expect(conflict).toMatchObject({
			id: "books.authorId",
			emptyRows: { count: 1 },
			possibleActions: ["assign"],
		});
		await session.resolveDataConflict(conflict!, "assign", a);
		await session.apply();
		await expectSettled();
		await datrix.delete("author", a);
		expect(await datrix.count("book")).toBe(0);
	});
});
