/**
 * What an error of each kind tells: as JSON for a client, and in full for the
 * log. Both must name what was wrong, not only that something was.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatrixError, defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixConfig } from "@datrix/core";
import { JsonAdapter } from "../../adapter-json/src/index";

const root = mkdtempSync(join(tmpdir(), "datrix-errors-"));

const schemas = [
	defineSchema({
		name: "user",
		fields: {
			email: { type: "string", required: true, unique: true },
			age: { type: "number", min: 0 },
		},
	}),
];

const open = (config: Partial<DatrixConfig>) =>
	defineConfig(() => ({
		adapter: new JsonAdapter({ root }) as unknown as DatrixConfig["adapter"],
		schemas,
		...config,
	}))();

describe("Errors", () => {
	let datrix: Datrix;

	beforeAll(async () => {
		datrix = await open({});
		await (await datrix.beginMigrate()).apply();
		await datrix.create("user", { email: "a@x.org" });
	});
	afterAll(async () => {
		await datrix.shutdown();
		rmSync(root, { recursive: true, force: true });
	});

	it.each<[string, () => Promise<unknown>, string, RegExp[]]>([
		[
			"a wrong value",
			() => datrix.create("user", { age: -1 }),
			"DatrixValidationError",
			[/Model: user|user/, /- email: .*\(REQUIRED\)/, /- age: .*\(MIN_VALUE\)/],
		],
		[
			"a wrong query",
			() => datrix.findMany("user", { where: { nope: 1 } }),
			"DatrixQueryBuilderError",
			[/Component: where/, /Field: nope/, /Code: INVALID_FIELD/, /email/],
		],
		[
			"a missing record",
			() => datrix.update("user", 99, { age: 1 }),
			"DatrixCrudError",
			[/Operation: update/, /Model: user/, /99/],
		],
		[
			"a value that exists already",
			() => datrix.create("user", { email: "a@x.org" }),
			"DatrixAdapterError",
			[/Adapter: json/, /email/],
		],
		[
			"a wrong config",
			() => open({ idType: "ulid" as never }),
			"DatrixConfigValidationError",
			[/Code: CONFIG_VALIDATION_FAILED/, /Validation Errors:\n {2}- .*ulid/],
		],
	])("of %s", async (_, run, type, details) => {
		const error = await run().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		if (!DatrixError.isDatrixError(error)) throw new Error("not refused");

		const json = JSON.parse(JSON.stringify(error));
		expect(json).toMatchObject({
			type,
			message: error.message,
			code: error.code,
		});
		expect(json).not.toHaveProperty("stack");

		const text = error.toDetailedMessage();
		expect(text.startsWith(`[${type}] ${error.message}`)).toBe(true);
		expect(text).toContain(`Code: ${error.code}`);
		for (const detail of details) expect(text).toMatch(detail);
	});

	it("does not take other errors for its own", () => {
		expect(DatrixError.isDatrixError(new Error("x"))).toBe(false);
		expect(DatrixError.isDatrixError({ code: "X" })).toBe(false);
	});
});
