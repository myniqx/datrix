/**
 * `unique: true` is enforced on every database, also for fields that are
 * added, changed or renamed later, and rows that prevent it are found first.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnose, fixIssues } from "@datrix/core";
import type {
	Datrix,
	DuplicateConflict,
	FieldDefinition,
	MigrationSession,
	SchemaDefinition,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { autoResolveAmbiguous, dropAllTables } from "./setup/helpers";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMySQL = adapterType === "mysql" || adapterType === "mariadb";

type Fields = Record<string, FieldDefinition>;

const item = (
	fields: Fields,
	extra: Partial<SchemaDefinition> = {},
): SchemaDefinition => ({
	name: "item",
	fields: { no: { type: "number" }, ...fields },
	...extra,
});

const code = (options: Partial<FieldDefinition> = {}): Fields => ({
	code: { type: "string", maxLength: 40, ...options } as FieldDefinition,
});
const uniqueCode = code({ unique: true } as Partial<FieldDefinition>);

describe("Unique fields", () => {
	const tmpDir = getTmpDir("unique_fields");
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
		const session = await datrix.beginMigrate();
		autoResolveAmbiguous(session, "rename");
		return session;
	}

	/** The driver is a dependency of the adapter, not of core */
	const mongoItems = () =>
		(
			datrix.getAdapter() as unknown as {
				db: {
					collection(name: string): {
						dropIndex(name: string): Promise<unknown>;
						find(filter: object): { explain(): Promise<unknown> };
					};
				};
			}
		).db.collection("items");

	const create = async (data: Record<string, unknown>) =>
		(await datrix.create("item", data as never)).id;

	async function expectUnique(field: string, a: unknown, b: unknown) {
		await create({ [field]: a });
		await expect(create({ [field]: a })).rejects.toMatchObject({
			code: "ADAPTER_UNIQUE_CONSTRAINT",
		});
		const other = await create({ [field]: b });
		await expect(
			datrix.update("item", other, { [field]: a } as never),
		).rejects.toMatchObject({ code: "ADAPTER_UNIQUE_CONSTRAINT" });
	}

	async function expectSettled(): Promise<void> {
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect((await diagnose(datrix)).flatMap((r) => r.issues)).toEqual([]);
	}

	it("rejects duplicates in a new table", async () => {
		await setup(
			item({ ...uniqueCode, rank: { type: "number", unique: true } }),
		);
		await expectUnique("code", "a", "b");
		await expectUnique("rank", -1.5, 0);
		await expectSettled();
	});

	it("allows any number of rows without a value", async () => {
		await setup(item(uniqueCode));
		await create({ no: 1 });
		await create({ no: 2, code: null });
		await create({ no: 3, code: null });
		const id = await create({ no: 4, code: "a" });
		await datrix.update("item", id, { code: null } as never);
		await create({ no: 5, code: "a" });
		await create({ no: 6, code: "" });
		await expect(create({ no: 7, code: "" })).rejects.toThrow();
		expect(await datrix.count("item")).toBe(6);
	});

	it("is enforced for a field added to a table with rows", async () => {
		await setup(item({}));
		await create({ no: 1 });
		await create({ no: 2 });
		await (await change(item(uniqueCode))).apply();
		await expectSettled();
		await expectUnique("code", "a", "b");
	});

	it.each([40, undefined])(
		"follows a field that becomes unique and back (maxLength %s)",
		async (maxLength) => {
			const field = (unique: boolean) =>
				item({
					code: {
						type: "string",
						...(maxLength && { maxLength }),
						...(unique && { unique }),
					},
				});
			await setup(field(false));
			await create({ code: "x" });
			await create({ no: 1 });
			await create({ no: 2 });

			const session = await change(field(true));
			expect(await session.findDataConflicts()).toEqual([]);
			await session.apply();
			await expectSettled();
			await expectUnique("code", "a", "b");

			await (await change(field(false))).apply();
			await expectSettled();
			await create({ code: "a" });
			await create({ code: "a" });
		},
	);

	it("follows a renamed and a removed field", async () => {
		await setup(item(uniqueCode));
		await create({ code: "x" });
		await (await change(item({ sku: uniqueCode["code"]! }))).apply();
		await expect(create({ sku: "x" })).rejects.toThrow();
		await expectUnique("sku", "a", "b");
		await expectSettled();

		await (await change(item({ sku: code()["code"]! }))).apply();
		await create({ sku: "a" });
		await expectSettled();

		await (await change(item(uniqueCode))).apply(); // renamed back
		await datrix.deleteMany("item", {} as never);
		await (await change(item({}))).apply();
		await (await change(item(code()))).apply();
		await create({ code: "a" });
		await create({ code: "a" });
		await expectSettled();
	});

	it("follows a renamed table", async () => {
		await setup(item(uniqueCode));
		await create({ code: "x" });
		await (await change({ ...item(uniqueCode), tableName: "things" })).apply();
		await expect(create({ code: "x" })).rejects.toThrow();
		await expectSettled();
		await (await change({ ...item(code()), tableName: "things" })).apply();
		await create({ code: "x" });
	});

	it("covers the foreign key of a hasOne", async () => {
		const box: SchemaDefinition = {
			name: "box",
			fields: {
				no: { type: "number" },
				item: { type: "relation", kind: "hasOne", model: "item" },
			},
		};
		await setup(box, item({}));
		const { id } = await datrix.create("box", { no: 1 } as never);
		await create({ no: 1 });
		await create({ no: 2 });
		const link = async (no: number) => {
			const item = await create({ no });
			await datrix.getAdapter().executeQuery({
				type: "update",
				table: "items",
				where: { id: item },
				data: { boxId: id },
			} as never);
		};
		await link(3);
		await expect(link(4)).rejects.toThrow();
		await expectSettled();
	});

	describe("existing duplicates", () => {
		async function withDuplicates(): Promise<unknown[]> {
			await setup(item(code()));
			const ids: unknown[] = [];
			for (const value of ["a", "b", "a", "c", "b", "a"]) {
				ids.push(await create({ code: value }));
			}
			await create({ no: 1 });
			await create({ no: 2 });
			return ids;
		}

		it("stops before any change and lists them", async () => {
			const ids = await withDuplicates();
			const session = await change(
				item({ ...uniqueCode, added: { type: "string" } }),
				{ name: "extra", fields: { no: { type: "number" } } },
			);
			const conflicts = await session.findDataConflicts();
			expect(conflicts).toMatchObject([
				{
					kind: "duplicate",
					id: "unique:items.code",
					columns: ["code"],
					possibleActions: [],
					duplicates: {
						count: 2,
						samples: [
							{
								values: ["a"],
								rows: { count: 3, sampleIds: [ids[0], ids[2], ids[5]] },
							},
							{
								values: ["b"],
								rows: { count: 2, sampleIds: [ids[1], ids[4]] },
							},
						],
					},
				},
			]);
			await expect(
				session.resolveDataConflict(conflicts[0]!, "set_null"),
			).rejects.toThrow(/Invalid action/);

			await expect(session.apply()).rejects.toThrow(
				/nothing was changed.*'code' must be unique.*"a" in 3 row/i,
			);
			const adapter = datrix.getAdapter();
			expect(await adapter.tableExists("extras")).toBe(false);
			expect(
				(await adapter.getTableSchema("items"))!.fields,
			).not.toHaveProperty("added");

			await change(item(code()));
			for (const index of [2, 4, 5]) {
				await datrix.update(
					"item",
					ids[index] as never,
					{
						code: `new${index}`,
					} as never,
				);
			}
			await (await change(item(uniqueCode))).apply();
			await expectSettled();
			await expect(create({ code: "a" })).rejects.toThrow();
		});

		it("hides values of sensitive fields", async () => {
			await withDuplicates();
			const session = await change(
				item(
					code({ unique: true, sensitive: true } as Partial<FieldDefinition>),
				),
			);
			const [conflict] = await session.findDataConflicts();
			expect(conflict).toMatchObject({ kind: "duplicate" });
			expect(JSON.stringify(conflict)).not.toContain('\\"a\\"');
			expect(
				(conflict as DuplicateConflict).duplicates.samples.map((s) => s.values),
			).toEqual([["***"], ["***"]]);
		});

		it("finds a default that would be written into every row", async () => {
			await setup(item({}));
			await create({ no: 1 });
			const schema = item(
				code({ unique: true, default: "x" } as Partial<FieldDefinition>),
			);
			const single = await change(schema);
			expect(await single.findDataConflicts()).toEqual([]);

			await change(item({}));
			await create({ no: 2 });
			const session = await change(schema);
			expect(await session.findDataConflicts()).toMatchObject([
				{ duplicates: { samples: [{ values: ["x"], rows: { count: 2 } }] } },
			]);
			await expect(session.apply()).rejects.toThrow(/default "x"/);
		});

		it("checks unique indexes over several columns", async () => {
			await setup(item(code()));
			await create({ no: 1, code: "a" });
			await create({ no: 2, code: "a" });
			const schema = item(code(), {
				indexes: [{ fields: ["no", "code"], unique: true }],
			});
			expect(await (await change(schema)).findDataConflicts()).toEqual([]);

			await create({ no: 1, code: "a" });
			const session = await change(schema);
			expect(await session.findDataConflicts()).toMatchObject([
				{
					id: "unique:items.no+code",
					duplicates: { samples: [{ values: [1, "a"], rows: { count: 2 } }] },
				},
			]);
			await expect(session.apply()).rejects.toThrow(/nothing was changed/i);
		});
	});

	/** What versions up to 0.3.2 left behind: recorded, but not enforced */
	describe.runIf(adapterType !== "json")("missing unique index", () => {
		async function dropUniqueIndex(columns = "code"): Promise<void> {
			const adapter = datrix.getAdapter();
			const index = (await adapter.inspector!.getIndexes("items")).find(
				(i) => i.unique && i.fields.join() === columns,
			)!;
			if (adapterType === "mongodb") {
				await mongoItems().dropIndex(index.name);
				return;
			}
			await adapter.executeRawQuery(
				isMySQL
					? `ALTER TABLE items DROP INDEX \`${index.name}\``
					: columns === "code"
						? `ALTER TABLE items DROP CONSTRAINT "${index.name}"`
						: `DROP INDEX "${index.name}"`,
				[],
			);
		}

		it("is created by doctor", async () => {
			await setup(item(uniqueCode));
			await dropUniqueIndex();
			await create({ code: "a" });
			await create({ no: 1 });
			await create({ no: 2 });
			expect((await datrix.beginMigrate()).hasChanges()).toBe(false);

			const issues = (await diagnose(datrix)).flatMap((r) => r.issues);
			expect(issues).toMatchObject([
				{ check: "unique-fields", table: "items" },
			]);
			expect(await fixIssues(issues)).toMatchObject([{ status: "fixed" }]);
			await expectSettled();
			await expect(create({ code: "a" })).rejects.toThrow();
		});

		it("is reported by a session without changes", async () => {
			await setup(
				item(uniqueCode, {
					indexes: [
						{ fields: ["no", "code"], unique: true },
						{ fields: ["no"] },
					],
				}),
				{ name: "other", fields: { name: { type: "string" } } },
			);
			expect(
				await (await datrix.beginMigrate()).findUnenforcedUnique(),
			).toEqual([]);

			await dropUniqueIndex();
			await dropUniqueIndex("no,code");
			const adapter = datrix.getAdapter();
			const findDuplicates = vi.spyOn(adapter, "findDuplicates");
			const session = await datrix.beginMigrate();
			expect(session.hasChanges()).toBe(false);
			expect(await session.findUnenforcedUnique()).toEqual([
				{ table: "items", columns: ["code"] },
				{ table: "items", columns: ["no", "code"] },
			]);
			// Runs on every migrate, so it must not read all rows
			expect(findDuplicates).not.toHaveBeenCalled();

			await fixIssues((await diagnose(datrix)).flatMap((r) => r.issues));
			await (await datrix.beginMigrate()).apply();
			expect(
				await (await datrix.beginMigrate()).findUnenforcedUnique(),
			).toEqual([]);
		});

		it("does not surprise a migration that touches the field", async () => {
			const longer = code({
				unique: true,
				maxLength: 50,
			} as Partial<FieldDefinition>);
			for (const changed of [longer, { sku: uniqueCode["code"]! }]) {
				await datrix?.shutdown();
				await setup(item(uniqueCode));
				await dropUniqueIndex();
				await create({ code: "a" });
				await create({ code: "a" });
				const session = await change(
					item({ ...changed, added: { type: "string" } }),
				);
				await expect(session.apply()).rejects.toThrow(
					/nothing was changed.*"a" in 2 row/i,
				);
			}
		});

		it("is not created while there are duplicates", async () => {
			await setup(item(uniqueCode));
			await dropUniqueIndex();
			const first = await create({ code: "a" });
			const second = await create({ code: "a" });

			const issues = (await diagnose(datrix)).flatMap((r) => r.issues);
			expect(issues).toHaveLength(1);
			expect(issues[0]!.details!.join()).toContain(
				`"a" in 2 row(s) (ids: ${first}, ${second})`,
			);
			expect(await fixIssues(issues)).toMatchObject([{ status: "skipped" }]);
			expect(await datrix.count("item")).toBe(2);
		});
	});

	it("has nothing to report while the database enforces it", async () => {
		await setup(item(uniqueCode));
		const session = await datrix.beginMigrate();
		expect(await session.findUnenforcedUnique()).toEqual([]);
	});

	it.runIf(adapterType === "mongodb")(
		"uses the index to look a value up",
		async () => {
			await setup(
				item({ ...uniqueCode, rank: { type: "number", unique: true } }),
			);
			await create({ code: "a", rank: 1 });
			const items = mongoItems();
			for (const filter of [
				{ code: { $eq: "a" } },
				{ rank: 1 },
				{ code: { $in: ["a", "b"] } },
			]) {
				const plan = JSON.stringify(await items.find(filter).explain());
				expect(plan).toContain(`"indexName":"uq_${Object.keys(filter)[0]}"`);
			}
		},
	);
});
