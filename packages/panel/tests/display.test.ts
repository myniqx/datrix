/**
 * Name and image of records: from the schema to what the browser shows. The
 * queries run against the database selected with `ADAPTER` / `ID_TYPE`.
 */

import {
	BasePlugin,
	type Datrix,
	type DatrixPlugin,
	defineConfig,
	type FieldDefinition,
	type SchemaDefinition,
} from "@datrix/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTestEnv } from "../../core/tests/migration/e2e/setup/adapter";
import { getTmpDir } from "../../core/tests/migration/e2e/setup/config";
import { dropAllTables } from "../../core/tests/migration/e2e/setup/helpers";
import { type PanelHandle, startPanel } from "../src/index";
import { decode, encode } from "../src/shared/codec";
import type {
	PanelImage,
	PanelRelation,
	PanelSchema,
	RpcResponse,
} from "../src/shared/protocol";
import { linkOptions, recordImage, recordLabel } from "../web/src/lib/display";
import { textCondition, toCondition } from "../web/src/lib/filters";
import { pickerWhere, searchFields } from "../web/src/lib/picker";
import { findField, type Row } from "../web/src/lib/schema";
import { columnOptions, defaultColumns } from "../web/src/lib/view";

const text: FieldDefinition = { type: "string", maxLength: 200 };
const link = (model: string): FieldDefinition => ({
	type: "relation",
	kind: "belongsTo",
	model,
});

/** Stands in for the upload plugin */
class MediaPlugin extends BasePlugin<object> {
	readonly name = "media-test";
	readonly version = "1.0.0";
	readonly upload = {
		getModelName: () => "media",
		getUrl: (key: string) => `https://files.example.com/${key}`,
	};
	async init(): Promise<void> {}
	async destroy(): Promise<void> {}
	override async getSchemas(): Promise<SchemaDefinition[]> {
		return [
			{
				name: "media",
				fields: {
					filename: text,
					originalName: text,
					mimeType: text,
					key: text,
					variants: { type: "json" },
				},
			},
		];
	}
}

const schemas: SchemaDefinition[] = [
	{
		name: "company",
		display: { label: "legalName", image: "logo" },
		fields: { legalName: text, vat: text, logo: link("photo") },
	},
	{
		name: "photo",
		display: { image: "https://cdn.example.com/img/{path}" },
		fields: { path: text },
	},
	{
		name: "person",
		display: { label: "{first} {last}", image: "avatar" },
		fields: {
			first: text,
			last: text,
			secret: { ...text, sensitive: true } as FieldDefinition,
			avatar: { type: "file" },
		},
	},
	{
		name: "payment",
		display: { label: "Payment {kind} · {amount}", image: "receipt" },
		fields: {
			kind: { type: "enum", values: ["card", "cash"] },
			amount: { type: "number" },
			receipt: text,
			payer: link("person"),
			company: link("company"),
			friends: { type: "relation", kind: "manyToMany", model: "person" },
		},
	},
	{ name: "place", fields: { name: { type: "json" }, slug: text } },
	{
		name: "article",
		fields: { body: text, sku: { ...text, unique: true } as FieldDefinition },
	},
	{ name: "tag", fields: { code: text, key: text, label: text } },
	{
		name: "token",
		fields: {
			name: { ...text, sensitive: true } as FieldDefinition,
			key: { ...text, sensitive: true, unique: true } as FieldDefinition,
			owner: text,
		},
	},
	{ name: "visit", fields: { place: link("place"), note: text } },
];

let datrix: Datrix;
let panel: PanelHandle;
let described: readonly PanelSchema[];

async function rpc<T>(method: string, ...args: unknown[]): Promise<T> {
	const response = await fetch(`http://127.0.0.1:${panel.port}/rpc`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${panel.token}`,
			"content-type": "application/json",
		},
		body: encode({ method, args }),
	});
	const result = decode(await response.text()) as RpcResponse;
	if (!result.ok) throw new Error(JSON.stringify(result.error));
	return result.result as T;
}

const find = (name: string) =>
	described.find((schema) => schema.name === name)!;

beforeAll(async () => {
	const { adapter, idType } = await getTestEnv(getTmpDir("panel_display"));
	datrix = await defineConfig(() => ({
		adapter,
		idType,
		schemas,
		plugins: [new MediaPlugin({}) as unknown as DatrixPlugin],
	}))();
	await dropAllTables(datrix.getAdapter());
	await (await datrix.beginMigrate()).apply();
	panel = await startPanel(datrix, { port: 0, webRoot: "/nonexistent" });
	described = await rpc("meta.schemas");
});

afterAll(async () => {
	await panel?.close();
	await datrix?.shutdown();
});

describe("description of a schema", () => {
	it("uses the configured label", () => {
		expect(find("company").label).toEqual([{ field: "legalName" }]);
		expect(find("payment").label).toEqual([
			"Payment ",
			{ field: "kind" },
			" · ",
			{ field: "amount" },
		]);
	});

	it("falls back to usual names, then to a unique text, never to a secret", () => {
		const label = (name: string) => find(name).label;
		expect(label("place")).toEqual([{ field: "name" }]);
		expect(label("tag")).toEqual([{ field: "label" }]);
		expect(label("article")).toEqual([{ field: "sku" }]);
		expect(label("media")).toEqual([{ field: "originalName" }]);
		expect(label("token")).toEqual([]);
		expect(label("visit")).toEqual([]);
	});

	it("says where images come from", () => {
		const template: PanelImage = {
			kind: "template",
			template: ["https://cdn.example.com/img/", { field: "path" }],
			origin: "https://cdn.example.com",
		};
		expect(find("photo").image).toEqual(template);
		expect(find("company").image).toEqual({
			kind: "relation",
			field: "logo",
			image: template,
		});
		expect(find("person").image).toEqual({
			kind: "relation",
			field: "avatar",
			image: { kind: "media" },
		});
		expect(find("payment").image).toEqual({
			kind: "field",
			field: "receipt",
			origins: ["https://files.example.com", "https://cdn.example.com"],
		});
		expect(find("place").image).toBeNull();
	});

	it("allows images from the configured hosts only", async () => {
		const response = await fetch(`http://127.0.0.1:${panel.port}/`);
		const policy = response.headers.get("content-security-policy")!;
		expect(policy.split("; ")).toContain(
			"img-src 'self' data: https://files.example.com https://cdn.example.com",
		);
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
	});

	it("puts all fields of the label first in a table", () => {
		const names = defaultColumns(find("payment")).map(({ name }) => name);
		expect(names.slice(0, 2)).toEqual(["kind", "amount"]);
	});
});

describe("name of a record", () => {
	const label = (model: string, row: Row, ...languages: string[]) =>
		recordLabel(find(model), { id: 7, ...row }, languages);

	it("fills in the template", () => {
		expect(label("payment", { kind: "card", amount: 12.5 })).toBe(
			"Payment card · 12.5",
		);
		expect(label("payment", { kind: "card", amount: 0 })).toBe(
			"Payment card · 0",
		);
	});

	it("leaves out the text around empty fields", () => {
		expect(label("payment", { kind: "card", amount: null })).toBe(
			"Payment card",
		);
		expect(label("payment", { kind: null, amount: 5 })).toBe("5");
		expect(label("person", { first: " ", last: "Doe" })).toBe("Doe");
		expect(label("payment", {})).toBe("#7");
		expect(label("visit", {})).toBe("#7");
	});

	it("reads translations in the language of the browser", () => {
		const name = { nl: "Fabriek", en: "Factory", pt_BR: "Fábrica", de: "" };
		expect(label("place", { name }, "nl-NL", "en")).toBe("Fabriek");
		expect(label("place", { name }, "pt")).toBe("Fábrica");
		expect(label("place", { name }, "de")).toBe("Factory");
		expect(label("place", { name: { fr: "Usine" } }, "nl")).toBe("Usine");
	});

	it("makes other json readable or falls back to the id", () => {
		expect(label("place", { name: "Text" })).toBe("Text");
		expect(label("place", { name: ["a", 1, { b: 1 }] })).toBe("a, 1");
		for (const name of [null, {}, [], { a: { b: "c" } }, { en: " " }]) {
			expect(label("place", { name })).toBe("#7");
		}
	});

	it("is a short single line", () => {
		const long = `a\n${"x".repeat(100_000)}`;
		const result = label("company", { legalName: long });
		expect(result.length).toBeLessThan(200);
		expect(result).toMatch(/^a x+…$/);
	});
});

describe("image of a record", () => {
	const photo = (path: unknown) =>
		recordImage(find("photo"), { id: 1, path }, 56);

	it("encodes values and keeps the slashes of a key", () => {
		expect(photo("a b/ü?#&%.png").url).toBe(
			"https://cdn.example.com/img/a%20b/%C3%BC%3F%23%26%25.png",
		);
		expect(photo("/a.png").url).toBe("https://cdn.example.com/img/a.png");
		expect(photo("//evil.example/a.png").url).toBe(
			"https://cdn.example.com/img/evil.example/a.png",
		);
	});

	it("has no address for a value that cannot be one", () => {
		for (const path of [
			"",
			" ",
			null,
			undefined,
			{},
			"../a",
			"a/./b",
			"\ud800",
		]) {
			expect(photo(path)).toEqual({});
		}
	});

	it("encodes everything in a query", () => {
		const schema: PanelSchema = {
			...find("photo"),
			image: {
				kind: "template",
				template: ["https://img.example.com/?url=", { field: "path" }, "&w=80"],
				origin: "https://img.example.com",
			},
		};
		expect(
			recordImage(schema, { id: 1, path: "https://a.example/b?c=1&d" }, 56).url,
		).toBe(
			"https://img.example.com/?url=https%3A%2F%2Fa.example%2Fb%3Fc%3D1%26d&w=80",
		);
	});

	it("takes whole addresses on the host of a template that is only a host", () => {
		const schema: PanelSchema = {
			...find("photo"),
			image: {
				kind: "template",
				template: ["https://cdn.example.com/", { field: "path" }],
				origin: "https://cdn.example.com",
			},
		};
		const image = (path: string) => recordImage(schema, { id: 1, path }, 56);
		expect(image("https://cdn.example.com/a%20b.png?v=1")).toEqual({
			url: "https://cdn.example.com/a%20b.png?v=1",
		});
		expect(image("https://evil.example/a.png")).toEqual({
			refused: "https://evil.example",
		});
		expect(image("a.png").url).toBe("https://cdn.example.com/a.png");
	});

	it("loads stored addresses from known hosts only", () => {
		const image = (receipt: unknown) =>
			recordImage(find("payment"), { id: 1, receipt }, 56);
		expect(image("https://cdn.example.com/r.png").url).toBe(
			"https://cdn.example.com/r.png",
		);
		expect(image("http://192.168.0.1/reboot")).toEqual({
			refused: "http://192.168.0.1",
		});
		for (const value of [
			"javascript:alert(1)",
			"data:image/png;base64,AAAA",
			"//cdn.example.com/r.png",
			"https://me:pw@cdn.example.com/r.png",
			"r.png",
			null,
		]) {
			expect(image(value)).toEqual({});
		}
	});

	it("takes the smallest sharp variant of an uploaded file", () => {
		const url = "https://files.example.com/";
		const avatar = {
			id: 1,
			mimeType: "image/png",
			url: `${url}a.png`,
			variants: {
				tiny: { width: 20, url: `${url}t.png` },
				large: { width: 900, url: `${url}l.png` },
				small: { width: 80, url: `${url}s.png` },
			},
		};
		const image = (file: unknown) =>
			recordImage(find("person"), { id: 1, avatar: file }, 56);
		expect(image(avatar).url).toBe(`${url}s.png`);
		expect(image({ ...avatar, mimeType: "application/pdf" })).toEqual({});
		expect(image(null)).toEqual({});
	});
});

describe("search by the label", () => {
	it("looks for each word in every field of the label", () => {
		const payer = findField(find("payment"), "payer")!;
		const where = toCondition(
			{ field: payer.name, operator: "contains", value: "ann  doe" },
			find("payment"),
			described,
		);
		const word = (value: string) => ({
			$or: [{ first: { $icontains: value } }, { last: { $icontains: value } }],
		});
		expect(where).toEqual({ payer: { $and: [word("ann"), word("doe")] } });
	});

	it("compares numbers and skips the fixed text", () => {
		const payment = find("payment");
		const fields = searchFields(payment).filter(({ name }) =>
			["kind", "amount"].includes(name),
		);
		expect(textCondition(payment, fields, "Payment card · 12")).toEqual({
			$and: [
				{ kind: { $icontains: "card" } },
				{ $or: [{ kind: { $icontains: "12" } }, { amount: { $eq: 12 } }] },
			],
		});
	});
});

describe("against a database", () => {
	const relationTo = (field: string): PanelRelation =>
		findField(find("payment"), field)!.relation!;

	beforeAll(async () => {
		const logo = await datrix.create("photo", { path: "logos/acme 1.png" });
		const company = await datrix.create("company", {
			legalName: "Acme",
			vat: "NL1",
			logo: logo.id,
		});
		const avatar = await datrix.raw.create("media", {
			filename: "x.png",
			originalName: "ann.png",
			mimeType: "image/png",
			key: "x.png",
			variants: { small: { key: "s.png", width: 100 } },
		});
		const people = [];
		for (const [first, last] of [
			["Ann", "Doe"],
			["Ann", "Smith"],
			["Bob", null],
		]) {
			people.push(
				await datrix.create("person", {
					first,
					last,
					secret: "hunter22",
					avatar: last === "Doe" ? avatar.id : null,
				}),
			);
		}
		for (let amount = 1; amount <= 20; amount++) {
			await datrix.create("payment", {
				kind: amount % 2 ? "card" : "cash",
				amount,
				payer: people[amount % 3]!.id,
				company: company.id,
				friends: [people[0]!.id, people[1]!.id],
			});
		}
		const place = await datrix.create("place", {
			name: { en: "Factory", nl: "Fabriek" },
		});
		await datrix.create("visit", { place: place.id });
	});

	it("loads names and images with the rows, in the same queries for any number", async () => {
		const adapter = datrix.getAdapter();
		const load = async (limit: number) => {
			const spy = vi.spyOn(adapter, "executeQuery");
			const columns = ["payer", "company", "friends"].map((name) =>
				findField(find("payment"), name)!,
			);
			const rows = await rpc<Row[]>("findMany", "payment", {
				...columnOptions(columns, described),
				orderBy: [{ field: "id", direction: "asc" }],
				limit,
			});
			const queries = spy.mock.calls.length;
			spy.mockRestore();
			return { rows, queries };
		};
		const { rows, queries } = await load(20);
		expect(rows).toHaveLength(20);
		expect((await load(1)).queries).toBe(queries);
		expect(queries).toBe(1);

		const [first, , third] = rows;
		const company = first!["company"] as Row;
		expect(recordLabel(find("company"), company)).toBe("Acme");
		expect(recordImage(find("company"), company, 56).url).toBe(
			"https://cdn.example.com/img/logos/acme%201.png",
		);
		const ann = third!["payer"] as Row;
		expect(recordLabel(find("person"), ann)).toBe("Ann Doe");
		expect(recordImage(find("person"), ann, 28).url).toBe(
			"https://files.example.com/s.png",
		);
		const friends = first!["friends"] as Row[];
		expect(friends.map((row) => recordLabel(find("person"), row))).toEqual([
			"Ann Doe",
			"Ann Smith",
		]);
		expect(recordImage(find("person"), friends[0]!, 28).url).toBe(
			"https://files.example.com/s.png",
		);
		expect(JSON.stringify(rows)).not.toContain("hunter22");
	});

	it("selects only what is needed", () => {
		expect(linkOptions(find("company"))).toEqual({
			select: ["id", "legalName"],
			populate: { logo: { select: ["id", "path"] } },
		});
		expect(linkOptions(find("photo"))).toEqual({ select: ["id", "path"] });
		expect(linkOptions(find("visit"))).toEqual({ select: ["id"] });
	});

	it("reads a translated name through a relation", async () => {
		const [visit] = await rpc<Row[]>(
			"findMany",
			"visit",
			columnOptions([findField(find("visit"), "place")!], described),
		);
		expect(recordLabel(find("place"), visit!["place"] as Row, ["nl"])).toBe(
			"Fabriek",
		);
	});

	it.each([
		["payer", "ann", 2],
		["payer", "Ann Smith", 1],
		["payer", "doe, ann", 1],
		["payer", "ann bob", 0],
		["company", "acm", 1],
		["company", "nl1", 1],
	])("finds records of %s by %j", async (field, search, count) => {
		const relation = relationTo(field);
		const target = find(relation.model);
		const rows = await rpc<Row[]>("findMany", target.name, {
			...linkOptions(target),
			where: pickerWhere(relation, target, search),
		});
		expect(rows).toHaveLength(count);
	});

	it("finds a record by the text its label shows", async () => {
		const target = find("payment");
		const relation = { ...relationTo("payer"), model: "payment" };
		const rows = await rpc<Row[]>("findMany", "payment", {
			...linkOptions(target),
			where: pickerWhere(relation, target, "Payment cash · 12"),
		});
		expect(rows.map((row) => recordLabel(target, row))).toEqual([
			"Payment cash · 12",
		]);
	});

	it.each([
		["ann", 13],
		["ann smith", 7],
	])("filters by the name %j of a related record", async (value, count) => {
		const where = toCondition(
			{ field: "payer", operator: "contains", value },
			find("payment"),
			described,
		);
		expect(await rpc("count", "payment", where)).toBe(count);
	});
});
