/**
 * Doctor: rows without a value in a required field, as versions up to 0.3.2
 * left them when a field became required.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { BasePlugin, diagnose, fixIssues } from "@datrix/core";
import type {
	Datrix,
	DatrixPlugin,
	SchemaDefinition,
	SchemaExtension,
	SchemaExtensionContext,
} from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { dropAllTables } from "./setup/helpers";
import { clearUnchecked } from "./setup/unchecked";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const hasNotNull = adapterType !== "json" && adapterType !== "mongodb";

const team: SchemaDefinition = {
	name: "team",
	fields: { name: { type: "string" } },
};
const tag: SchemaDefinition = {
	name: "tag",
	fields: { name: { type: "string" } },
};
const item: SchemaDefinition = {
	name: "item",
	fields: {
		no: { type: "number" },
		status: { type: "string", maxLength: 40, required: true },
		data: { type: "json", required: true },
		code: { type: "string", maxLength: 40, required: true, unique: true },
		team: {
			type: "relation",
			kind: "belongsTo",
			model: "team",
			required: true,
		},
		tags: { type: "relation", kind: "manyToMany", model: "tag" },
	},
};

class TenantPlugin extends BasePlugin<Record<string, never>> {
	readonly name = "tenant";
	readonly version = "1.0.0";
	async init(): Promise<void> {}
	async destroy(): Promise<void> {}
	override async extendSchemas(
		context: SchemaExtensionContext,
	): Promise<SchemaExtension[]> {
		return context.extendWhere(
			(schema) => schema.name === "team",
			() => ({
				fields: { tenant: { type: "string", maxLength: 40, required: true } },
			}),
		);
	}
}

describe("Doctor: required fields", () => {
	const tmpDir = getTmpDir("required_fields");
	let datrix: Datrix;

	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix?.shutdown();
	});

	async function setup(
		schemas: SchemaDefinition[] = [team, tag, item],
		plugins: DatrixPlugin[] = [],
	): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, schemas, false, plugins);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	async function createItems(count: number) {
		const { id: teamId } = await datrix.create("team", {});
		const ids = [];
		for (let no = 1; no <= count; no++) {
			const row = await datrix.create("item", {
				no,
				status: "",
				data: { no },
				code: `c${no}`,
				team: teamId,
			});
			ids.push(row.id);
		}
		return { teamId, ids };
	}

	const clear = (table: string, id: number | string, column: string) =>
		clearUnchecked(datrix.getAdapter(), table, id, column);
	const issues = async () =>
		(await diagnose(datrix)).flatMap((result) => result.issues);
	const emptyFields = async () =>
		(await issues()).map((issue) => issue.emptyField);

	it("counts the rows of a healthy table at most once", async () => {
		await setup();
		await createItems(2); // an empty text is a value
		const query = vi.spyOn(datrix.getAdapter(), "executeQuery");
		const findRows = vi.spyOn(datrix.getAdapter(), "findRows");

		expect(await issues()).toEqual([]);
		const counts = query.mock.calls.filter(
			([{ type, table }]) => type === "count" && table === "items",
		);
		// The database guarantees it where columns are NOT NULL
		expect(counts).toHaveLength(hasNotNull ? 0 : 1);
		expect(
			findRows.mock.calls.filter(([, filter]) => filter.kind === "null"),
		).toEqual([]);
	});

	it("reports each field and never fills it", async () => {
		await setup();
		const { ids } = await createItems(3);
		await clear("items", ids[0]!, "status");
		await clear("items", ids[2]!, "status");
		await clear("items", ids[1]!, "data");

		const found = await issues();
		expect(found).toMatchObject([
			{
				check: "required-fields",
				table: "items",
				emptyField: "status",
				message: `'item.status' is required, but 2 row(s) (ids: ${ids[0]}, ${ids[2]}) have no value`,
			},
			{
				emptyField: "data",
				message: `'item.data' is required, but 1 row(s) (ids: ${ids[1]}) have no value`,
			},
		]);
		expect(await fixIssues(found, { nullOrphans: true })).toMatchObject([
			{ status: "skipped", reason: "needs manual work" },
			{ status: "skipped", reason: "needs manual work" },
		]);
		expect(await issues()).toHaveLength(2);
	});

	it("can be repaired as described", async () => {
		await setup();
		const { ids, teamId } = await createItems(3);
		for (const column of ["status", "data", "teamId", "createdAt"]) {
			await clear("items", ids[0]!, column);
		}
		const found = await issues();
		const values: Record<string, unknown> = {
			status: "x",
			data: { a: 1 },
			team: teamId,
			createdAt: new Date("2026-01-31T12:00:00Z"),
		};
		expect(found.map((issue) => issue.emptyField).sort()).toEqual(
			Object.keys(values).sort(),
		);

		for (const { emptyField, details } of found) {
			const field = emptyField!;
			const where = { [field]: { $null: true } } as never;
			const api = field === "createdAt" ? "datrix.raw" : "datrix";
			expect(details![0]).toContain(
				`${api}.updateMany("item", { ${field}: { $null: true } }, { ${field}: ... })`,
			);
			const updated = await (
				field === "createdAt" ? datrix.raw : datrix
			).updateMany("item", where, { [field]: values[field] } as never);
			expect(updated).toHaveLength(1);
		}
		expect(await issues()).toEqual([]);
	});

	it("asks for a value per record if the field is unique", async () => {
		await setup();
		const { ids } = await createItems(2);
		await clear("items", ids[0]!, "code");
		expect((await issues())[0]!.details![0]).toContain("updateMany");

		await clear("items", ids[1]!, "code");
		const [issue, ...others] = await issues();
		expect(others).toEqual([]);
		expect(issue!.details![0]).toContain("its own value");
	});

	it("finds rows of a junction table that link nothing", async () => {
		await setup();
		const { ids } = await createItems(1);
		const { id: tagId } = await datrix.create("tag", {});
		await datrix.update("item", ids[0]!, { tags: [tagId] });
		const junction = datrix
			.getAllSchemas()
			.find((schema) => schema._isJunctionTable)!;
		const { rows } = await datrix.getAdapter().executeQuery({
			type: "select",
			table: junction.tableName!,
			select: ["id"],
		} as never);
		await clear(junction.tableName!, rows[0]!.id, "itemId");

		const found = await issues();
		expect(found).toMatchObject([
			{ table: junction.tableName, emptyField: "item" },
		]);
		expect(found[0]!.details![0]).toContain("Delete these rows");
	});

	it("includes fields added by plugins", async () => {
		await setup([team], [new TenantPlugin({})]);
		const { id } = await datrix.create("team", { tenant: "a" });
		expect(await issues()).toEqual([]);
		await clear("teams", id, "tenant");
		expect(await emptyFields()).toEqual(["tenant"]);
	});

	it("leaves a field that becomes required to migrate", async () => {
		const optional: SchemaDefinition = {
			name: "team",
			fields: { name: { type: "string", maxLength: 40 } },
		};
		const required: SchemaDefinition = {
			name: "team",
			fields: { name: { type: "string", maxLength: 40, required: true } },
		};
		const reopen = async (schema: SchemaDefinition) => {
			await datrix.shutdown();
			datrix = await createDatrixWithSchemas(tmpDir, [schema], true);
		};
		await setup([optional]);
		await datrix.create("team", {});
		await reopen(required);
		expect(await issues()).toEqual([]);

		// The reverse: about to become optional
		await setup([required]);
		const { id } = await datrix.create("team", { name: "a" });
		await clear("teams", id, "name");
		expect(await emptyFields()).toEqual(["name"]);
		await reopen(optional);
		expect(await issues()).toEqual([]);
	});
});
