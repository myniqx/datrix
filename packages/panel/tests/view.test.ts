/** State of the table view: link parameters, filters and the query they make */

import type { Datrix, DatrixId } from "@datrix/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MediaFiles } from "../src/media";
import { Jobs } from "../src/jobs";
import { createRpcHandler } from "../src/rpc";
import type {
	PanelField,
	PanelFieldType,
	PanelSchema,
} from "../src/shared/protocol";
import {
	canFilterEmpty,
	type Filter,
	isSortable,
	needsValue,
	operatorsFor,
	toCondition,
} from "../web/src/lib/filters";
import { recordLabel } from "../web/src/lib/display";
import { parseId } from "../web/src/lib/schema";
import {
	defaultColumns,
	type FilterParam,
	listOptions,
	nextSort,
	parseSearch,
	resolveView,
	type TableSearch,
	toFilterParams,
	toSortParam,
} from "../web/src/lib/view";
import { createProject, type TestProject } from "./project";

function field(
	name: string,
	type: PanelFieldType["type"],
	rest: Partial<PanelField> = {},
): PanelField {
	return {
		name,
		type,
		required: false,
		unique: false,
		generated: false,
		hidden: false,
		sensitive: false,
		hasDefault: false,
		...rest,
	};
}

const relation = (
	name: string,
	kind: "belongsTo" | "hasOne" | "hasMany" | "manyToMany",
	model: string,
) =>
	field(name, "relation", {
		relation: { kind, model, writable: true, unlinkable: true },
	});

function schema(
	name: string,
	labelField: string,
	fields: PanelField[],
	rest: Partial<PanelSchema> = {},
): PanelSchema {
	return {
		name,
		tableName: `${name}s`,
		source: "user",
		readOnly: false,
		media: false,
		label: labelField === "id" ? [] : [{ field: labelField }],
		image: null,
		referencedBy: [],
		fields: [field("id", "number", { generated: true }), ...fields],
		...rest,
	};
}

const item = schema("item", "title", [
	field("count", "number"),
	field("title", "string"),
	field("active", "boolean"),
	field("state", "enum", { values: ["draft", "done"] }),
	field("day", "date"),
	field("data", "json"),
	field("list", "array", { items: { type: "string" } }),
	field("ref", "uuid"),
	field("secret", "string", { sensitive: true }),
	relation("owner", "belongsTo", "person"),
	relation("detail", "hasOne", "note"),
	relation("people", "manyToMany", "person"),
	field("ownerId", "number", { hidden: true }),
	field("updatedAt", "date", { generated: true }),
]);
const person = schema("person", "email", [field("email", "string")]);
const note = schema("note", "id", [field("body", "string")]);
const uuidNote = schema("uuidNote", "id", []);
const schemas = [item, person, note];

const condition = (
	name: string,
	operator: Filter["operator"],
	value?: string,
) =>
	toCondition(
		{ field: name, operator, ...(value !== undefined && { value }) },
		item,
		schemas,
	);

describe("filters", () => {
	it.each<[string, Filter["operator"], string | undefined, unknown]>([
		["title", "contains", "a%", { title: { $icontains: "a%" } }],
		["title", "is", "", { title: { $eq: "" } }],
		["title", "starts", "a", { title: { $istartsWith: "a" } }],
		["title", "ends", "a", { title: { $iendsWith: "a" } }],
		["count", "gte", "1.5", { count: { $gte: 1.5 } }],
		["active", "is", "false", { active: { $eq: false } }],
		["state", "is", "done", { state: { $eq: "done" } }],
		["data", "null", undefined, { data: { $null: true } }],
		["list", "notNull", undefined, { list: { $notNull: true } }],
		["owner", "is", "3", { owner: 3 }],
		["owner", "null", undefined, { owner: { $null: true } }],
		["owner", "contains", "x", { owner: { email: { $icontains: "x" } } }],
		["people", "is", "3", { people: { id: { $eq: 3 } } }],
		["detail", "is", "3", { detail: 3 }],
		["detail", "null", undefined, { detail: { $null: true } }],
		["detail", "notNull", undefined, { detail: { $notNull: true } }],
		[
			"day",
			"from",
			"2026-01-02T03:04:05.000Z",
			{ day: { $gte: new Date("2026-01-02T03:04:05Z") } },
		],
		[
			"day",
			"on",
			"2026-01-31",
			{ day: { $gte: new Date(2026, 0, 31), $lt: new Date(2026, 1, 1) } },
		],
	])("%s %s %s", (name, operator, value, expected) => {
		expect(condition(name, operator, value)).toEqual(expected);
	});

	it("list the records without a value, unless the field is secret", () => {
		expect(canFilterEmpty(item, "owner", schemas)).toBe(true);
		expect(canFilterEmpty(item, "missing", schemas)).toBe(false);
		const secret = {
			...item,
			fields: item.fields.map((field) => ({ ...field, sensitive: true })),
		};
		expect(canFilterEmpty(secret, "title", schemas)).toBe(false);
	});

	it("counts records without a value as different", () => {
		expect(condition("state", "not", "done")).toEqual({
			$or: [{ state: { $ne: "done" } }, { state: { $null: true } }],
		});
	});

	it.each<[string, Filter["operator"], string | undefined]>([
		["count", "is", "abc"],
		["count", "is", ""],
		["count", "is", undefined],
		["count", "contains", "1"],
		["active", "is", "yes"],
		["state", "is", "other"],
		["day", "before", "soon"],
		["day", "on", "2026-01-31T00:00"],
		["ref", "is", "abc"],
		["owner", "is", "1 or 1"],
		["owner", "contains", ""],
		["people", "null", undefined],
		["data", "is", "{}"],
		["secret", "is", "x"],
		["missing", "is", "x"],
	])("refuses %s %s %s", (name, operator, value) => {
		expect(condition(name, operator, value)).toBeUndefined();
	});

	it("offers no search by label when the label is the id", () => {
		const detail = item.fields.find(({ name }) => name === "detail")!;
		expect(operatorsFor(detail, schemas)).toEqual(["is", "null", "notNull"]);
	});

	it("does not sort by secrets, relations and lists", () => {
		expect(item.fields.filter(isSortable).map(({ name }) => name)).toEqual([
			"id",
			"count",
			"title",
			"active",
			"state",
			"day",
			"ref",
			"ownerId",
			"updatedAt",
		]);
	});
});

describe("link parameters", () => {
	it("keeps what is valid", () => {
		const search: TableSearch = {
			page: 3,
			size: 50,
			sort: "-count",
			columns: "title,count",
			filter: [
				["title", "contains", "x"],
				["day", "null"],
			],
		};
		expect(parseSearch({ ...search })).toEqual(search);
	});

	it("drops defaults and everything else", () => {
		expect(
			parseSearch({
				page: 1,
				size: 25,
				sort: 5,
				columns: "",
				filter: "x",
				other: 1,
			}),
		).toEqual({});
		expect(parseSearch({ page: -1, size: 1_000_000, filter: [] })).toEqual({});
		expect(parseSearch({ page: 1.5, size: "50" })).toEqual({});
		expect(
			parseSearch({ filter: [["a"], ["a", 1], [1, "is", "x"], null] }),
		).toEqual({});
	});

	it("falls back to the defaults for what the schema does not have", () => {
		const view = resolveView(item, schemas, {
			sort: "-secret",
			columns: "nothing,id",
			filter: [
				["title", "is", "x"],
				["nothing", "is", "x"],
				["title", "toString", "x"],
			],
		});
		expect(view).toMatchObject({
			page: 1,
			size: 25,
			sort: { field: "id", descending: true },
			filters: [{ field: "title", operator: "is", value: "x" }],
			where: { title: { $eq: "x" } },
			ignoredFilters: 2,
		});
		expect(view.columns).toEqual(defaultColumns(item));
	});

	it("shows the label first, timestamps last and no lists of records", () => {
		const names = defaultColumns(item).map(({ name }) => name);
		expect(names[0]).toBe("title");
		expect(names).not.toContain("id");
		expect(names).not.toContain("ownerId");
		expect(names).not.toContain("people");
		expect(defaultColumns(person).map(({ name }) => name)).toEqual(["email"]);
	});

	it("uses the remembered columns unless the link names some", () => {
		const names = (search: TableSearch) =>
			resolveView(item, schemas, search, "count,gone").columns.map(
				({ name }) => name,
			);
		expect(names({})).toEqual(["count"]);
		expect(names({ columns: "day,title,day" })).toEqual(["day", "title"]);
	});

	it("round-trips filters and order", () => {
		const params: readonly FilterParam[] = [
			["title", "is", ""],
			["day", "null"],
		];
		const view = resolveView(item, schemas, { filter: params, sort: "count" });
		expect(toFilterParams(view.filters)).toEqual(params);
		expect(toSortParam(view.sort)).toBe("count");
		expect(toSortParam(resolveView(item, schemas, {}).sort)).toBeUndefined();
	});

	it("goes through ascending, descending and default order", () => {
		const start = resolveView(item, schemas, {}).sort;
		const first = nextSort(start, "count")!;
		const second = nextSort(first, "count")!;
		expect([first, second].map(toSortParam)).toEqual(["count", "-count"]);
		expect(nextSort(second, "count")).toBeUndefined();
	});
});

describe("query of a page", () => {
	it("asks for one more row, in a unique order", () => {
		const view = resolveView(item, schemas, {
			page: 3,
			sort: "-count",
			columns: "title,owner,people",
			filter: [
				["title", "contains", "x"],
				["count", "gt", "1"],
			],
		});
		expect(listOptions(view, schemas)).toEqual({
			// `count` is not shown, but SELECT DISTINCT needs it for the order
			select: ["id", "title", "count"],
			populate: {
				owner: { select: ["id", "email"] },
				people: {
					select: ["id", "email"],
					limit: 4,
					orderBy: [{ field: "id", direction: "asc" }],
				},
			},
			where: {
				$and: [{ title: { $icontains: "x" } }, { count: { $gt: 1 } }],
			},
			orderBy: [
				{ field: "count", direction: "desc" },
				{ field: "id", direction: "desc" },
			],
			limit: 26,
			offset: 50,
		});
	});

	it("does not order by the id twice", () => {
		const view = resolveView(item, schemas, { sort: "id" });
		expect(listOptions(view, schemas).orderBy).toEqual([
			{ field: "id", direction: "asc" },
		]);
	});
});

describe("records", () => {
	it("are named by their label, or by the id when it is empty", () => {
		expect(recordLabel(person, { id: 1, email: "a@b.c" })).toBe("a@b.c");
		expect(recordLabel(person, { id: 1, email: null })).toBe("#1");
		expect(recordLabel(person, { id: 1, email: " " })).toBe("#1");
		expect(recordLabel(note, { id: 7, body: "x" })).toBe("#7");
		expect(
			recordLabel(person, { id: 1, email: "x".repeat(500) }).length,
		).toBeLessThan(200);
	});

	it("have an id of the type of the schema", () => {
		const uuid = "0190A6E0-0000-7000-8000-000000000000";
		const byUuid = { ...uuidNote, fields: [field("id", "uuid")] };
		expect(parseId(item, "12")).toBe(12);
		for (const text of ["", "-1", "1.5", "1e3", "x", uuid]) {
			expect(parseId(item, text)).toBeUndefined();
		}
		expect(parseId(byUuid, uuid)).toBe(uuid.toLowerCase());
		expect(parseId(byUuid, "12")).toBeUndefined();
	});
});

describe("against a database", () => {
	let project: TestProject;
	let datrix: Datrix;
	let rpc: (method: string, ...args: unknown[]) => Promise<unknown>;
	let real: readonly PanelSchema[];
	let tagId: DatrixId;

	beforeAll(async () => {
		project = await createProject();
		datrix = project.datrix;
		const handle = createRpcHandler(
			datrix,
			new MediaFiles(datrix),
			new Jobs(),
			{ secrets: [] },
		);
		rpc = (method, ...args) => handle({ method, args });
		real = (await rpc("meta.schemas")) as readonly PanelSchema[];

		const tag = await datrix.create("tag", { label: "a" });
		tagId = tag.id;
		const users = [];
		for (const name of ["Ann", "Bob"]) {
			users.push(await datrix.create("user", { name, email: `${name}@x.org` }));
		}
		for (let index = 0; index < 30; index++) {
			await datrix.create("post", {
				title: `Post ${index}`,
				...(index % 2 === 0 && {
					author: users[index % 4 === 0 ? 0 : 1]!.id,
					tags: [tag.id],
				}),
			});
		}
	});

	afterAll(() => project.cleanup());

	const find = (model: string) => real.find(({ name }) => name === model)!;

	it("accepts every filter and order it offers", async () => {
		const values: Record<string, string> = {
			number: "1",
			date: "2026-01-01",
			boolean: "true",
			relation: String(tagId),
			uuid: String(tagId),
		};
		for (const target of real) {
			for (const item of target.fields) {
				const searches: TableSearch[] = operatorsFor(item, real).map(
					(operator) => ({
						filter: [
							needsValue(operator)
								? [
										item.name,
										operator,
										item.values?.[0] ?? values[item.type] ?? "x",
									]
								: [item.name, operator],
						],
					}),
				);
				if (isSortable(item)) searches.push({ sort: item.name });
				for (const search of searches) {
					const view = resolveView(target, real, search);
					expect(view.ignoredFilters, JSON.stringify(search)).toBe(0);
					const rows = (await rpc(
						"findMany",
						target.name,
						listOptions({ ...view, size: 100 }, real),
					)) as unknown[];
					const count = view.where
						? await rpc("count", target.name, view.where)
						: await rpc("count", target.name);
					expect(rows, JSON.stringify(search)).toHaveLength(count as number);
				}
			}
		}
		// Some hundred queries, over the network on most databases
	}, 60_000);

	it("reads pages, related records and filters on them", async () => {
		const search: TableSearch = {
			page: 2,
			columns: "title,author,tags",
			sort: "id",
		};
		const rows = (await rpc(
			"findMany",
			"post",
			listOptions(resolveView(find("post"), real, search), real),
		)) as Record<string, unknown>[];
		expect(rows).toHaveLength(5);
		expect(rows[1]).toMatchObject({
			title: "Post 26",
			author: { name: "Bob" },
			tags: [{ id: tagId }],
		});

		const filtered = resolveView(find("post"), real, {
			filter: [["author", "contains", "ann"]],
		});
		expect(await rpc("count", "post", filtered.where)).toBe(8);
	});

	it("shows secret fields as a mask", async () => {
		await datrix.create("user", {
			email: "c@x.org",
			password: "hunter22",
		} as never);
		const view = resolveView(find("user"), real, {
			columns: "password",
			filter: [["email", "is", "c@x.org"]],
		});
		const rows = await rpc("findMany", "user", listOptions(view, real));
		expect(rows).toHaveLength(1);
		expect(JSON.stringify(rows)).not.toContain("hunter22");
	});
});
