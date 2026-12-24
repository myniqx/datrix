/**
 * A wrong config is refused before anything is connected, and the message
 * names every mistake at once.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { defineConfig } from "@datrix/core";
import type { DatrixConfig } from "@datrix/core";
import { JsonAdapter } from "../../adapter-json/src/index";

const root = mkdtempSync(join(tmpdir(), "datrix-config-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const valid = () => ({ adapter: new JsonAdapter({ root }), schemas: [] });
const open = (config: unknown) => defineConfig(() => config as DatrixConfig)();

const user = { name: "user", fields: {} };

describe("defineConfig", () => {
	it.each<[string, Record<string, unknown>, RegExp]>([
		["no adapter", { adapter: undefined }, /adapter must be a valid/],
		["an adapter by name", { adapter: "postgres" }, /adapter must be a valid/],
		["schemas as an object", { schemas: { user } }, /schemas.*array/],
		[
			"a schema that is no object",
			{ schemas: [user, "post"] },
			/\b1\b.*object/,
		],
		["a schema without name", { schemas: [{ fields: {} }] }, /"name"/],
		[
			"a schema without fields",
			{ schemas: [{ name: "a" }] },
			/\(a\).*"fields"/,
		],
		["one plugin instead of a list", { plugins: {} }, /plugins.*array/],
		["something that is no plugin", { plugins: [{}] }, /DatrixPlugin/],
		["an unknown idType", { idType: "ulid" }, /"int" or "uuid", got "ulid"/],
		["migration as a flag", { migration: true }, /migration.*object/],
		[
			"migration.auto as text",
			{ migration: { auto: "no" } },
			/migration\.auto/,
		],
	])("refuses %s", async (_, change, message) => {
		await expect(open({ ...valid(), ...change })).rejects.toThrow(message);
	});

	it.each([undefined, null, "config"])("refuses %j", async (config) => {
		await expect(open(config)).rejects.toThrow(/object/);
	});

	it("names every mistake at once", async () => {
		const error = await open({ schemas: {}, idType: "x" }).catch(
			(reason: Error) => reason.message,
		);
		for (const part of ["adapter", "schemas", "idType"]) {
			expect(error).toContain(part);
		}
	});

	it("fills in what is left out", async () => {
		const datrix = await open(valid());
		expect(datrix.getMigrationConfig().auto).toBe(false);
		expect(datrix.hasSchema("user")).toBe(false);
		await datrix.shutdown();
	});

	const post = {
		name: "post",
		fields: { title: { type: "string" as const } },
	};
	const withTables = (name: string): DatrixConfig => ({
		adapter: new JsonAdapter({ root: join(root, name) }),
		schemas: [post],
		migration: { auto: true },
	});
	const plugin = (destroy: () => Promise<void> = async () => {}) => ({
		name: "test",
		version: "1.0.0",
		options: {},
		init: vi.fn(async () => {}),
		destroy: vi.fn(destroy),
	});

	it("lets a caller during the auto-migration wait for the tables", async () => {
		const config = withTables("wait");
		const getDatrix = defineConfig(() => config);
		const getTables = config.adapter.getTables.bind(config.adapter);
		let during: Promise<unknown> | undefined;
		vi.spyOn(config.adapter, "getTables").mockImplementation(() => {
			during ??= getDatrix().then((datrix) => datrix.findMany("post"));
			return getTables();
		});
		const datrix = await getDatrix();
		expect(during).toBeDefined();
		expect(await during).toEqual([]);
		expect(await getDatrix()).toBe(datrix);
		await datrix.shutdown();
	});

	it("tries again after the factory failed", async () => {
		const factory = vi
			.fn(valid as () => DatrixConfig)
			.mockImplementationOnce(() => {
				throw new Error("no DATABASE_URL");
			});
		const getDatrix = defineConfig(factory);
		await expect(getDatrix()).rejects.toThrow("no DATABASE_URL");
		const datrix = await getDatrix();
		expect(datrix.isInitialized()).toBe(true);
		expect(factory).toHaveBeenCalledTimes(2);
		await datrix.shutdown();
	});

	it("starts again with its plugins after a shutdown", async () => {
		const config = { ...withTables("again"), plugins: [plugin()] };
		const getDatrix = defineConfig(() => config);
		const first = await getDatrix();
		await first.create("post", { title: "a" });
		await first.shutdown();
		expect(first.isInitialized()).toBe(false);

		const second = await getDatrix();
		expect(second.getPlugins()).toEqual(config.plugins);
		expect(config.plugins[0]!.init).toHaveBeenCalledTimes(2);
		expect(await second.findMany("post")).toMatchObject([{ title: "a" }]);
		await second.shutdown();
	});

	it("disconnects although a plugin fails to stop", async () => {
		const failing = plugin(async () => {
			throw new Error("still busy");
		});
		const other = { ...plugin(), name: "other" };
		const config = { ...withTables("failing"), plugins: [failing, other] };
		const getDatrix = defineConfig(() => config);
		const datrix = await getDatrix();
		await expect(datrix.shutdown()).rejects.toMatchObject({
			code: "SHUTDOWN_FAILED",
			message: expect.stringContaining("still busy"),
		});
		expect(other.destroy).toHaveBeenCalledTimes(1);
		expect(config.adapter.isConnected()).toBe(false);

		failing.destroy.mockResolvedValue(undefined);
		await (await getDatrix()).shutdown();
	});
});
