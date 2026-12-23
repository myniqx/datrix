/** Validation of the `display` option when the registry is finalized */

import { describe, expect, it } from "vitest";
import { SchemaRegistry } from "../../src/schema";
import {
	getTemplateOrigin,
	parseDisplayTemplate,
} from "../../src/schema/display";
import type {
	FieldDefinition,
	SchemaDefinition,
} from "../../src/types/core/schema";

const text: FieldDefinition = { type: "string" };
const photo: SchemaDefinition = {
	name: "photo",
	fields: { path: text },
	display: { image: "https://cdn.example.com/{path}" },
};
const media: SchemaDefinition = {
	name: "media",
	fields: { key: text, mimeType: text },
};
const link = (
	model: string,
	kind: "belongsTo" | "hasMany" = "belongsTo",
): FieldDefinition => ({ type: "relation", kind, model });

function finalize(
	display: unknown,
	others: readonly SchemaDefinition[] = [],
): SchemaRegistry {
	const registry = new SchemaRegistry();
	registry.registerMany([
		{
			name: "item",
			fields: {
				name: text,
				count: { type: "number" },
				translations: { type: "json" },
				tags: { type: "array", items: text },
				secret: { type: "string", sensitive: true },
				photo: link("photo"),
				photos: link("photo", "hasMany"),
				boss: { ...link("plain"), sensitive: true } as FieldDefinition,
				plain: link("plain"),
				chain: link("chain"),
				cover: { type: "file" },
				files: { type: "file", multiple: true },
			},
			display: display as NonNullable<SchemaDefinition["display"]>,
		},
		photo,
		media,
		{ name: "plain", fields: { title: text } },
		{
			name: "chain",
			fields: { photo: link("photo") },
			display: { image: "photo" },
		},
		...others,
	]);
	registry.finalizeRegistry();
	return registry;
}

function problem(display: unknown): string {
	try {
		finalize(display);
	} catch (error) {
		expect(error).toMatchObject({
			code: "INVALID_DISPLAY",
			schemaName: "item",
		});
		return (error as Error).message;
	}
	return "valid";
}

describe("display option", () => {
	it.each([
		{ label: "name" },
		{ label: "translations" },
		{ label: "{name} · {count} ({id}, {createdAt})" },
		{ image: "name" },
		{ image: "photo" },
		{ image: "cover" },
		{ image: "https://cdn.example.com/{name}?w={count}" },
		{ label: "name", image: "http://localhost:9000/bucket/{name}" },
		{},
	])("accepts %j", (display) => {
		expect(finalize(display).get("item")?.display).toEqual(display);
	});

	it.each<[unknown, string]>([
		[{ label: "nam" }, "display.label: field 'nam' does not exist"],
		[{ label: "{name} {nam}" }, "field 'nam' does not exist"],
		[{ label: "toString" }, "field 'toString' does not exist"],
		// Generated columns
		[{ label: "plainId" }, "field 'plainId' does not exist"],
		[{ label: "tags" }, "has the type 'array'"],
		[{ label: "photo" }, "has the type 'relation'"],
		[{ label: "{name" }, "braces"],
		[{ label: "name}" }, "braces"],
		[{ label: "{}" }, "braces"],
		[{ label: "{{name}}" }, "braces"],
		[{ label: "" }, "has to be the name of a field"],
		[{ label: 5 }, "has to be the name of a field"],
		[{ lable: "name" }, "unknown option"],
		["name", "has to be an object"],
		[{ label: "secret" }, "field 'secret' is sensitive"],
		[{ label: "{name} {secret}" }, "field 'secret' is sensitive"],
		[{ label: "{bossId}" }, "field 'bossId' is sensitive"],
		[{ image: "secret" }, "field 'secret' is sensitive"],
		[{ image: "boss" }, "field 'boss' is sensitive"],
		[{ image: "https://x.org/{secret}" }, "field 'secret' is sensitive"],
		[{ image: "count" }, "has the type 'number'"],
		[{ image: "translations" }, "has the type 'json'"],
		[{ image: "https://x.org/{translations}" }, "has the type 'json'"],
		[{ image: "https://x.org/logo.png" }, "no placeholder"],
		[{ image: "photos" }, "several records"],
		[{ image: "files" }, "several records"],
		[{ image: "plain" }, "'plain', which has no display.image"],
		[{ image: "chain" }, "Only one relation"],
		[{ image: "{name}" }, "fixed host"],
		[{ image: "/files/{name}" }, "fixed host"],
		[{ image: "javascript:{name}" }, "fixed host"],
		[{ image: "https://{name}.example.com/a" }, "fixed host"],
		[{ image: "https://example.com{name}" }, "fixed host"],
		[{ image: "https://me:pw@example.com/{name}" }, "fixed host"],
		[{ image: "https://*.example.com/{name}" }, "fixed host"],
		[{ image: "https://a;script-src/{name}" }, "fixed host"],
	])("refuses %j", (display, message) => {
		expect(problem(display)).toContain(message);
	});

	it("reports all problems at once", () => {
		const message = problem({ label: "{a} {b}", image: "c" });
		for (const name of ["a", "b", "c"]) {
			expect(message).toContain(`field '${name}' does not exist`);
		}
	});

	it("sees fields that a plugin changed after registration", () => {
		const registry = new SchemaRegistry();
		const item = registry.register({
			name: "item",
			fields: { name: text },
			display: { label: "name" },
		});
		registry.replace({
			...item,
			fields: { ...item.fields, name: { type: "string", sensitive: true } },
		});
		expect(() => registry.finalizeRegistry()).toThrow("sensitive");
	});
});

describe("display templates", () => {
	it("are split into text and fields", () => {
		expect(parseDisplayTemplate("name")).toEqual([{ field: "name" }]);
		expect(parseDisplayTemplate("{a}{b} - {a}.")).toEqual([
			{ field: "a" },
			{ field: "b" },
			" - ",
			{ field: "a" },
			".",
		]);
	});

	it("have a fixed origin", () => {
		const origin = (template: string) =>
			getTemplateOrigin(parseDisplayTemplate(template) ?? []);
		expect(origin("HTTPS://CDN.Example.com:443/a/{b}")).toBe(
			"https://cdn.example.com",
		);
		expect(origin("http://127.0.0.1:9000?{b}")).toBe("http://127.0.0.1:9000");
		expect(origin("http://[::1]:9000/{b}")).toBe("http://[::1]:9000");
		expect(origin("photo")).toBeUndefined();
	});
});
