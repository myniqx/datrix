/**
 * What `BasePlugin` offers to authors of plugins, through a real instance.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BasePlugin, defineConfig, defineSchema } from "@datrix/core";
import type {
	Datrix,
	DatrixConfig,
	DatrixEntry,
	DatrixPlugin,
	PluginContext,
	SchemaExtension,
	SchemaExtensionContext,
} from "@datrix/core";
import { JsonAdapter } from "../../adapter-json/src/index";

type Extend = (context: SchemaExtensionContext) => SchemaExtension[];
interface Options {
	readonly extend?: Extend;
	readonly failAfter?: unknown;
	readonly limit?: number;
}

class TestPlugin extends BasePlugin<Options> {
	readonly name = "test";
	readonly version = "1.0.0";

	async init(context: PluginContext): Promise<void> {
		this.context = context;
		this.validateOptions(
			(options): options is Options =>
				typeof ((options as Options).limit ?? 0) === "number",
			"limit must be a number",
		);
	}
	async destroy(): Promise<void> {}

	override async extendSchemas(context: SchemaExtensionContext) {
		return this.options.extend?.(context) ?? [];
	}
	override async onAfterQuery<T extends DatrixEntry>(result: T): Promise<T> {
		if (this.options.failAfter) throw this.options.failAfter;
		return result;
	}

	schemaNames = () =>
		this.getContext()
			.schemas.getAll()
			.map(({ name }) => name);
	fail = () => this.createError("over the limit", "LIMIT", { limit: 1 });
}

const schemas = ["blogPost", "blogTag", "shopItem"].map((name) =>
	defineSchema({ name, fields: { title: { type: "string" } } }),
);

describe("BasePlugin", () => {
	let root: string;
	let datrix: Datrix | undefined;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "datrix-plugin-"));
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await datrix?.shutdown();
		datrix = undefined;
		rmSync(root, { recursive: true, force: true });
	});

	async function open(options: Options) {
		const plugin = new TestPlugin(options);
		datrix = await defineConfig(() => ({
			adapter: new JsonAdapter({ root }) as unknown as DatrixConfig["adapter"],
			schemas,
			plugins: [plugin as unknown as DatrixPlugin],
		}))();
		return { plugin, datrix };
	}

	const owner = () => ({ fields: { owner: { type: "string" as const } } });

	it.each<[string, Extend, string[]]>([
		[
			"all schemas",
			(context) => context.extendAll(owner),
			["blogPost", "blogTag", "shopItem"],
		],
		[
			"by name",
			(context) => context.extendByPattern({ names: ["blogTag"] }, owner),
			["blogTag"],
		],
		[
			"by the start of the name",
			(context) => context.extendByPattern({ prefix: "blog" }, owner),
			["blogPost", "blogTag"],
		],
		[
			"by the end of the name",
			(context) => context.extendByPattern({ suffix: "Item" }, owner),
			["shopItem"],
		],
		[
			"all but some",
			(context) =>
				context.extendByPattern(
					{ prefix: "blog", exclude: ["blogPost"] },
					owner,
				),
			["blogTag"],
		],
		[
			"by a condition",
			(context) =>
				context.extendByPattern(
					{ custom: ({ name }) => name.includes("o") && name !== "shopItem" },
					owner,
				),
			["blogPost", "blogTag"],
		],
	])("extends %s", async (_, extend, expected) => {
		// Tables of Datrix itself are not part of the question
		const { datrix } = await open({ extend });
		expect(
			schemas
				.map(({ name }) => name)
				.filter((name) => "owner" in datrix.getSchema(name)!.fields),
		).toEqual(expected);
	});

	it("refuses options that its author does not allow", async () => {
		await expect(open({ limit: "5" as never })).rejects.toThrow(
			/limit must be a number/,
		);
	});

	it("has no context before it is started", async () => {
		const plugin = new TestPlugin({});
		expect(plugin.schemaNames).toThrow(/test not initialized/);
		const { plugin: started, datrix } = await open({});
		expect(started.schemaNames()).toEqual(
			expect.arrayContaining(schemas.map(({ name }) => name)),
		);
		expect(datrix.hasPlugin("test")).toBe(true);
		expect(datrix.hasPlugin("other")).toBe(false);
	});

	it("creates errors that name the plugin", () => {
		expect(new TestPlugin({}).fail()).toMatchObject({
			message: "over the limit",
			code: "LIMIT",
			pluginName: "test",
			details: { limit: 1 },
		});
	});

	it("does not fail a finished query with an error after it", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const failAfter = new Error("no connection to the log");
		const { datrix } = await open({ failAfter });
		await (await datrix.beginMigrate()).apply();
		const created = await datrix.create("shopItem", { title: "a" });
		expect(created).toMatchObject({ title: "a" });
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("Plugin 'test' onAfterQuery"),
			failAfter,
		);
	});
});
