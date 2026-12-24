/**
 * Finding the list of schemas in source code, and adding to it without
 * touching anything else. In doubt: null.
 */

import { describe, expect, it } from "vitest";
import {
	applyInsertions,
	readConfig,
	readModule,
	type SchemaList,
} from "../src/project/schema-list";

const CORE = `import { defineConfig } from "@datrix/core";\n`;
const USER = `import { userSchema } from "./schemas/user.schema";\n`;

function config(schemas: string, imports = USER): string {
	return `${CORE}${imports}
export default defineConfig(() => ({
	adapter,
	schemas: ${schemas},
}));
`;
}

function add(source: string, list: SchemaList | null): string | null {
	const insertions = list?.add({
		name: "tagSchema",
		from: "./schemas/tag.schema",
		byDefault: false,
	});
	return insertions ? applyInsertions(source, insertions) : null;
}

function addToConfig(source: string): string | null {
	const layout = readConfig(source);
	return layout?.kind === "here" ? add(source, layout.list) : null;
}

const TAG = `import { tagSchema } from "./schemas/tag.schema";\n`;

describe("a list in the config", () => {
	it.each([
		["one line", "[userSchema]", "[userSchema, tagSchema]"],
		["trailing comma", "[userSchema,]", "[userSchema, tagSchema,]"],
		["empty", "[]", "[tagSchema]"],
		["empty with a comment", "[ /* none */ ]", "[tagSchema /* none */ ]"],
		["empty on two lines", "[\n\t]", "[\n\t\ttagSchema,\n\t]"],
		[
			"the template of `datrix generate config`",
			"[\n    // Add your schemas here\n    // userSchema,\n  ]",
			"[\n    // Add your schemas here\n    // userSchema,\n    tagSchema,\n  ]",
		],
		[
			"one per line",
			"[\n\t\tuserSchema,\n\t]",
			"[\n\t\tuserSchema,\n\t\ttagSchema,\n\t]",
		],
		[
			"one per line without a trailing comma",
			"[\n    userSchema\n  ]",
			"[\n    userSchema,\n    tagSchema\n  ]",
		],
		[
			"comments",
			"[\n\t\t// people\n\t\tuserSchema, // the [first], one\n\t\t// oldSchema,\n\t]",
			"[\n\t\t// people\n\t\tuserSchema, // the [first], one\n\t\ttagSchema,\n\t\t// oldSchema,\n\t]",
		],
		[
			"a comment after an entry without a comma",
			"[\n\t\tuserSchema // first\n\t]",
			"[\n\t\tuserSchema, // first\n\t\ttagSchema\n\t]",
		],
		["as const", "[userSchema] as const", "[userSchema, tagSchema] as const"],
	])("%s", (_name, before, after) => {
		expect(addToConfig(config(before))).toBe(config(after, USER + TAG));
	});

	it("keeps CRLF, quotes, missing semicolons and the byte order mark", () => {
		const source = `\ufeffimport {defineConfig} from '@datrix/core'\r\nimport {userSchema} from './user' // it's the user\r\n\r\nexport default defineConfig(() => ({\r\n  schemas: [\r\n    userSchema,\r\n  ],\r\n}))`;
		expect(addToConfig(source)).toBe(
			`\ufeffimport {defineConfig} from '@datrix/core'\r\nimport {userSchema} from './user' // it's the user\r\nimport {tagSchema} from './schemas/tag.schema'\r\n\r\nexport default defineConfig(() => ({\r\n  schemas: [\r\n    userSchema,\r\n    tagSchema,\r\n  ],\r\n}))`,
		);
	});

	it.each([
		["a body", "() => {\n\treturn { schemas: [userSchema] };\n}"],
		[
			"an object with a type",
			"() => {\n\tconst config: DatrixConfig = { schemas: [userSchema] };\n\treturn config;\n}",
		],
		["a spread before it", "() => ({ ...base, schemas: [userSchema] })"],
		[
			"awkward code around it",
			"() => ({ a: `}${{ b: '`' }.b}`, r: /[/\"]]/, schemas: [userSchema] })",
		],
	])("reads %s", (_name, factory) => {
		const source = `${CORE}${USER}export default defineConfig(${factory});\n`;
		expect(addToConfig(source)).toBe(
			source
				.replace(USER, USER + TAG)
				.replace("[userSchema]", "[userSchema, tagSchema]"),
		);
	});

	it("reads a constant of the same file", () => {
		const source = `${CORE}${USER}const schemas: SchemaDefinition[] = [userSchema]\nexport default defineConfig(() => ({ schemas }))\n`;
		expect(addToConfig(source)).toContain("= [userSchema, tagSchema]\nexport");
	});

	it("reads entries declared in the same file", () => {
		const source = `${CORE}const userSchema = defineSchema({});\nexport default defineConfig(() => ({ schemas: [userSchema] }));\n`;
		expect(addToConfig(source)).toBe(
			source
				.replace(CORE, CORE + TAG)
				.replace("[userSchema]", "[userSchema, tagSchema]"),
		);
	});
});

it("reads the config of a whole project", () => {
	const source = `/**
 * Datrix Configuration - Next.js Example
 *
 * Updated to use new integrated auth system (no more auth plugin!)
 */

import { defineConfig } from "@datrix/core";
import { JsonAdapter } from "@datrix/adapter-json";

// Import schema definitions
import { userSchema } from "./src/schemas/user.schema";
import { topicSchema } from "./src/schemas/topic.schema";
import { commentSchema } from "./src/schemas/comment.schema";
import { likeSchema } from "./src/schemas/like.schema";
import { DatrixConfig } from "@datrix/core";
import { ApiPlugin } from "@datrix/api";

export default defineConfig(() => {
	const config: DatrixConfig = {
		adapter: new JsonAdapter({
			root: "./data",
		}),

		schemas: [userSchema, topicSchema, commentSchema, likeSchema],

		plugins: [
			new ApiPlugin({
				enabled: true,
				prefix: "/api",
			}),
		],

		/**
		 * Migration configuration
		 */
		migration: {
			auto: process.env.NODE_ENV === "development",
		},
	};
	return config;
});
`;
	expect(addToConfig(source)).toBe(
		source
			.replace(/(import \{ likeSchema.*\n)/, `$1${TAG}`)
			.replace("likeSchema],", "likeSchema, tagSchema],"),
	);
});

describe("not recognized", () => {
	it.each([
		["a spread", config("[...all]")],
		["a call", config("[userSchema].concat(more)")],
		["an entry that is made here", config("[userSchema, make()]")],
		["a property", config("[schemas.user]")],
		["a hole", config("[userSchema,,]")],
		["a condition", config("[userSchema, isDev && userSchema]")],
		["an entry from nowhere", config("[otherSchema]")],
		["the same entry twice", config("[userSchema, userSchema]")],
		[
			"a type import",
			config("[userSchema]", USER.replace("import", "import type")),
		],
		["a namespace", config("all", `import * as all from "./schemas";\n`)],
		[
			"a path alias",
			config("schemas", `import { schemas } from "@/schemas";\n`),
		],
		["an unknown variable", config("schemas")],
		[
			"import attributes",
			config("[userSchema]", USER.replace(";", " with { type: 'x' };")),
		],
		[
			"code after an import",
			config("[userSchema]", USER.replace("\n", " run();\n")),
		],
		["a spread that can replace it", config("[userSchema],\n\t...more")],
		["two lists", config("[userSchema],\n\tschemas: [userSchema]")],
		["a computed key", config("[userSchema],\n\t[key]: 1")],
		[
			"a method",
			config("[userSchema]").replace("schemas: [userSchema]", "schemas() {}"),
		],
		[
			"another defineConfig",
			config("[userSchema]").replace("@datrix/core", "vite"),
		],
		["two configs", `${config("[userSchema]")}defineConfig(() => ({}));`],
		[
			"require",
			`const { defineConfig } = require("@datrix/core");\nmodule.exports = defineConfig(() => ({ schemas: [] }));`,
		],
		[
			"a list of a plugin",
			config("[userSchema]").replace(
				"schemas: [userSchema]",
				"...base, plugins: [x({ schemas: [userSchema] })]",
			),
		],
		[
			"several returns",
			`${CORE}${USER}export default defineConfig(() => { if (a) { return { schemas: [] }; } return { schemas: [userSchema] }; });`,
		],
		[
			"an object that is changed",
			`${CORE}${USER}export default defineConfig(() => { const c = { schemas: [userSchema] }; c.schemas = []; return c; });`,
		],
		[
			"a hidden variable",
			`${CORE}${USER}const schemas = [userSchema];\nexport default defineConfig(() => { const schemas = load(); return { schemas }; });`,
		],
		["code that does not end", `${config("[userSchema]")}\n(`],
		["an unclear slash", `${config("[userSchema]")}\nif (a) /'/.test(b);`],
		["decorators", `${config("[userSchema]")}\n@a class B {}`],
		["not code", "<<<<<<< HEAD"],
		["nothing", ""],
	])("%s", (_name, source) => {
		expect(addToConfig(source)).toBeNull();
	});

	it("only appears in a comment or a text", () => {
		const source = `${CORE}// schemas: [userSchema]\nconst a = "schemas: [userSchema]";\nexport default defineConfig(() => ({ plugins: [] }));\n`;
		expect(readConfig(source)).toBeNull();
	});
});

describe("a list in another file", () => {
	it("is found through the config", () => {
		expect(
			readConfig(config("schemas", `import { schemas } from "./schemas";\n`)),
		).toEqual({ kind: "module", from: "./schemas", imported: "schemas" });
		expect(
			readConfig(config("list", `import list from "../list.js";\n`)),
		).toEqual({ kind: "module", from: "../list.js", imported: "default" });
		expect(
			readConfig(config("all", `import { schemas as all } from "./a";\n`)),
		).toEqual({ kind: "module", from: "./a", imported: "schemas" });
	});

	it.each([
		["a constant", "schemas", "export const schemas = [userSchema];"],
		[
			"satisfies",
			"schemas",
			"export const schemas = [userSchema] satisfies SchemaDefinition[]\nexport type A = 1",
		],
		[
			"a type",
			"schemas",
			"export const schemas: readonly SchemaDefinition[] = [userSchema];",
		],
		["the default export", "default", "export default [userSchema];"],
	])("reads %s", (_name, exported, code) => {
		const source = `${USER}\n${code}\n`;
		expect(add(source, readModule(source, exported))).toBe(
			`${USER}${TAG}\n${code.replace("userSchema]", "userSchema, tagSchema]")}\n`,
		);
	});

	it.each([
		["a re-export", `export { schemas } from "./list";`],
		["everything of another file", `export * from "./list";`],
		["not exported", `${USER}const schemas = [userSchema];`],
		[
			"changed right away",
			`${USER}export const schemas = [userSchema].filter(Boolean);`,
		],
		["let", `${USER}export let schemas = [userSchema];`],
		["no import to put the new one after", "export const schemas = [];"],
		["a function", `${USER}export const schemas = () => [userSchema];`],
	])("not recognized: %s", (_name, source) => {
		expect(add(source, readModule(source, "schemas"))).toBeNull();
	});
});
