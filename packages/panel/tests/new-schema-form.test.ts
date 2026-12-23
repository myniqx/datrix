/** Form for a new schema: its description, errors by input, code and reload */

import { describe, expect, it } from "vitest";
import { readSchema } from "../src/project/schema-source";
import type { ProjectStatus, SchemaProblem } from "../src/shared/protocol";
import { ConnectionError, DatrixRpcError } from "../web/src/lib/client";
import { codeTokens } from "../web/src/lib/code";
import { textDraft } from "../web/src/lib/form";
import {
	describeSchema,
	FIELD_TYPES,
	type FieldDraft,
	type FieldOption,
	newField,
	newIndex,
	newSchema,
	optionsOf,
	RELATION_KINDS,
	type SchemaDraft,
	schemaErrors,
} from "../web/src/lib/new-schema";
import { type ReloadCalls, reloadConfig } from "../web/src/lib/project";

const field = (name: string, rest: Partial<FieldDraft> = {}): FieldDraft => ({
	...newField(),
	name,
	...rest,
});
const schema = (rest: Partial<SchemaDraft>): SchemaDraft => ({
	...newSchema(),
	name: "tag",
	...rest,
});
function described(draft: SchemaDraft) {
	const result = describeSchema(draft);
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	return result.schema;
}

describe("description of the schema", () => {
	it("leaves out what was not entered", () => {
		expect(described(schema({ fields: [field(" title ")] }))).toEqual({
			name: "tag",
			fields: [{ name: "title", type: "string" }],
		});
	});

	it("only offers options the server accepts", () => {
		const entered = ({ input, choices }: FieldOption): string | boolean => {
			if (choices) return Object.keys(choices)[0]!;
			if (input === "switch") return true;
			if (input === "date") return "2026-01-02T03:04";
			return input === "number" ? "3" : "a";
		};
		const drafts = FIELD_TYPES.flatMap((type) =>
			(type === "relation" ? Object.keys(RELATION_KINDS) : [""]).map((kind) =>
				field(`${type}${kind}`, { type, kind, model: "user" }),
			),
		).map((draft) => {
			const fill = (options: readonly FieldOption[]) =>
				Object.fromEntries(options.map((o) => [o.name, entered(o)]));
			const items = { ...draft.items, type: "enum" as const };
			return {
				...draft,
				options: fill(optionsOf(draft)),
				items: { ...items, options: fill(optionsOf(items)) },
			};
		});
		const read = readSchema(described(schema({ fields: drafts })));
		for (const draft of drafts) {
			expect(Object.keys(read.fields[draft.name]!)).toEqual(
				expect.arrayContaining(optionsOf(draft).map(({ name }) => name)),
			);
		}
	});

	it("reads text as values of the option", () => {
		const { fields } = described(
			schema({
				fields: [
					field("a", { options: { pattern: "/^x$/i", maxLength: "5" } }),
					field("b", { options: { pattern: "a/b" } }),
					field("c", {
						type: "enum",
						options: { values: " one \n\ntwo" },
						default: textDraft("two"),
					}),
					field("d", {
						type: "array",
						items: { type: "number", options: {} },
						default: { kind: "list", items: [textDraft("1")] },
					}),
				],
			}),
		);
		expect(fields).toEqual([
			{ name: "a", type: "string", pattern: /^x$/i, maxLength: 5 },
			{ name: "b", type: "string", pattern: /a\/b/ },
			{ name: "c", type: "enum", values: ["one", "two"], default: "two" },
			{ name: "d", type: "array", items: { type: "number" }, default: [1] },
		]);
	});

	it("does not send options of the type the field had before", () => {
		const draft = field("a", {
			type: "relation",
			kind: "hasMany",
			model: "user",
			options: { required: true, maxLength: "x", through: "y" },
		});
		expect(described(schema({ fields: [draft] })).fields).toEqual([
			{ name: "a", type: "relation", kind: "hasMany", model: "user" },
		]);
	});

	it("names the current fields in indexes", () => {
		const title = field("title");
		const index = { ...newIndex(), fields: [title.key, "createdAt"] };
		const draft = schema({
			fields: [{ ...title, name: "headline" }],
			indexes: [{ ...index, unique: true, type: "hash" }],
		});
		expect(described(draft).indexes).toEqual([
			{ fields: ["headline", "createdAt"], unique: true, type: "hash" },
		]);
	});

	it("reports text that is no value where it was entered", () => {
		const result = describeSchema(
			schema({
				fields: [
					field("a", { options: { minLength: "x", pattern: "(" } }),
					field("b", {
						type: "array",
						items: { type: "number", options: { max: "y" } },
						default: { kind: "list", items: [textDraft("1"), textDraft("z")] },
					}),
				],
			}),
		);
		expect(result.ok ? [] : Object.keys(result.errors).sort()).toEqual([
			"fields[0].minLength",
			"fields[0].pattern",
			"fields[1].default[1]",
			"fields[1].items.max",
		]);
	});
});

describe("errors of the server", () => {
	const draft = schema({
		fields: [
			field("name"),
			field("state", { type: "enum" }),
			field("list", { type: "array", items: { type: "enum", options: {} } }),
			field("owner", { type: "relation" }),
		],
		indexes: [newIndex()],
	});
	const refusal = (code: string, details: readonly SchemaProblem[] = []) =>
		new DatrixRpcError(
			{ type: "PanelError", message: "no", code, context: { details } },
			400,
		);

	it.each<[string | undefined, string, string | undefined]>([
		["name", "INVALID_OPTION", "name"],
		["fields[0].name", "INVALID_OPTION", "fields[0].name"],
		["fields[0]", "RESERVED_FIELD_NAME", "fields[0].name"],
		["fields[1]", "EMPTY_ENUM", "fields[1].values"],
		["fields[1].values[2]", "INVALID_OPTION", "fields[1].values"],
		["fields[2].items.values[0]", "INVALID_OPTION", "fields[2].items.values"],
		["fields[2].default[1]", "INVALID_OPTION", "fields[2].default[1]"],
		["fields[3]", "MISSING_RELATION_MODEL", "fields[3].model"],
		["fields[3]", "FOREIGN_KEY_COLLISION", "fields[3].foreignKey"],
		["indexes[0].fields[1]", "INVALID_OPTION", "indexes[0].fields"],
		["display.label", "INVALID_DISPLAY", "display.label"],
		[undefined, "NO_FIELDS", "fields"],
		[undefined, "DUPLICATE_SCHEMA", undefined],
		["hooks", "INVALID_OPTION", undefined],
	])("shows %s (%s) at %s", (path, code, input) => {
		const problem = {
			message: "is wrong",
			code,
			...(path !== undefined && { field: path }),
		};
		expect(
			schemaErrors(refusal("PANEL_INVALID_SCHEMA", [problem]), draft),
		).toEqual(
			input === undefined
				? { fields: {}, form: ["Is wrong"] }
				: { fields: { [input]: ["Is wrong"] }, form: [] },
		);
	});

	it("shows problems with the path at the file, others at the top", () => {
		for (const code of ["PANEL_FILE_EXISTS", "PANEL_PATH_REFUSED"]) {
			expect(schemaErrors(refusal(code), draft).fields).toEqual({
				file: ["no"],
			});
		}
		expect(schemaErrors(refusal("PANEL_OUTDATED"), draft).form).toEqual(["no"]);
		expect(schemaErrors(new ConnectionError("Gone"), draft).form[0]).toContain(
			"nothing entered here is lost",
		);
	});
});

describe("code in colors", () => {
	const kinds = (source: string) =>
		codeTokens(source)
			.filter(({ text }) => text.trim() !== "")
			.map(({ kind, text }) => `${kind} ${text}`);

	it("tells names, keywords and values apart", () => {
		expect(kinds('export const a = { b: "c\\"", d: -1.5 }; // e')).toEqual([
			"keyword export",
			"keyword const",
			"text a",
			"punctuation =",
			"punctuation {",
			"key b",
			"punctuation :",
			'string "c\\""',
			"punctuation ,",
			"key d",
			"punctuation :",
			"punctuation -",
			"number 1.5",
			"punctuation };",
			"comment // e",
		]);
		expect(kinds('a: /[/]"/i, b')).toContain('string /[/]"/i');
		expect(kinds("x / y / z")).not.toContain("string / y /");
	});

	it("never loses or changes text", () => {
		for (const source of [
			"",
			'<img src=x onerror="a()">\n\t`${b}`',
			"'open\n\"open\n/open\n/* open ü 🙂 \\",
		]) {
			expect(
				codeTokens(source)
					.map(({ text }) => text)
					.join(""),
			).toBe(source);
		}
	});
});

describe("loading the config again", () => {
	/** Answers in this order, then the last one again */
	function calls(
		answers: readonly (string | Error)[],
		reload: () => Promise<unknown> = () => Promise.resolve(),
	): ReloadCalls & { asked: () => number } {
		let time = 0;
		let asked = 0;
		return {
			asked: () => asked,
			reload,
			status: () => {
				const answer = answers[Math.min(asked++, answers.length - 1)]!;
				return answer instanceof Error
					? Promise.reject(answer)
					: Promise.resolve({ instance: answer } as ProjectStatus);
			},
			wait: (milliseconds) => {
				time += milliseconds;
				return Promise.resolve();
			},
			now: () => time,
		};
	}
	const gone = new ConnectionError("gone");

	it("waits until another instance answers", async () => {
		const server = calls(["old", "old", gone, gone, "new"]);
		await reloadConfig(server);
		expect(server.asked()).toBe(5);
	});

	it("goes on when the answer of the old panel is lost", async () => {
		await reloadConfig(calls(["old", gone, "new"], () => Promise.reject(gone)));
	});

	it("reports the error of the config at once", async () => {
		const error = new DatrixRpcError(
			{ type: "x", message: "broken", code: "PANEL_RELOAD_FAILED" },
			400,
		);
		const server = calls(["old"], () => Promise.reject(error));
		await expect(reloadConfig(server)).rejects.toBe(error);
		expect(server.asked()).toBe(1);
	});

	it("gives up when nothing comes back", async () => {
		await expect(reloadConfig(calls(["old", gone]))).rejects.toThrow(
			"did not come back within 30 seconds",
		);
	});
});
