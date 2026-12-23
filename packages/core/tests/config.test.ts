/**
 * A wrong config is refused before anything is connected, and the message
 * names every mistake at once.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
		["a folder that is no text", { migration: { directory: 1 } }, /directory/],
		["an empty folder", { migration: { directory: " " } }, /directory/],
		["dev as a flag", { dev: true }, /dev.*object/],
		["dev.logging as text", { dev: { logging: "yes" } }, /dev\.logging/],
		["dev.validateQueries", { dev: { validateQueries: 1 } }, /validateQueries/],
		["dev.prettyErrors", { dev: { prettyErrors: null } }, /prettyErrors/],
	])("refuses %s", async (_, change, message) => {
		await expect(open({ ...valid(), ...change })).rejects.toThrow(message);
	});

	it.each([undefined, null, "config"])("refuses %j", async (config) => {
		await expect(open(config)).rejects.toThrow(/object/);
	});

	it("names every mistake at once", async () => {
		const error = await open({ schemas: {}, idType: "x", dev: 1 }).catch(
			(reason: Error) => reason.message,
		);
		for (const part of ["adapter", "schemas", "idType", "dev"]) {
			expect(error).toContain(part);
		}
	});

	it("fills in what is left out", async () => {
		const datrix = await open({ ...valid(), dev: { logging: true } });
		expect(datrix.getDevConfig().logging).toBe(true);
		expect(datrix.getDevConfig()).toHaveProperty("prettyErrors");
		expect(datrix.getMigrationConfig().auto).toBe(false);
		expect(datrix.hasSchema("user")).toBe(false);
		await datrix.shutdown();
	});
});
