/**
 * Doctor: constraints for enum values that differ from `_datrix`, as versions
 * up to 0.3.2 left them behind.
 */

import { afterEach, describe, expect, it } from "vitest";
import { diagnose, fixIssues } from "@datrix/core";
import type { Datrix, SchemaDefinition } from "@datrix/core";
import { createDatrixWithSchemas, getTmpDir } from "./setup/config";
import { dropAllTables } from "./setup/helpers";

const VALUES = ["draft", "it's", "back\\slash", "ş"];

const post: SchemaDefinition = {
	name: "post",
	fields: {
		status: { type: "enum", values: VALUES, required: true, default: "draft" },
		kind: { type: "enum", values: ["only"] },
	},
};

describe("Doctor: enum values", () => {
	const tmpDir = getTmpDir("enum_checks");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function setup(): Promise<void> {
		datrix = await createDatrixWithSchemas(tmpDir, [post]);
		await dropAllTables(datrix.getAdapter());
		await (await datrix.beginMigrate()).apply();
	}

	/** @returns false if the database has no constraints */
	async function replaceCheck(values: readonly string[]): Promise<boolean> {
		const adapter = datrix.getAdapter();
		if (!adapter.inspector?.getEnumChecks) return false;
		const name = "chk_posts_status_enum";
		await adapter.executeRawQuery(
			`ALTER TABLE posts DROP CONSTRAINT ${name}`,
			[],
		);
		if (values.length > 0) {
			await adapter.executeRawQuery(
				`ALTER TABLE posts ADD CONSTRAINT ${name} CHECK (status IN (${values.map((v) => `'${v}'`).join(", ")}))`,
				[],
			);
		}
		return true;
	}

	const issues = async () =>
		(await diagnose(datrix)).flatMap((result) => result.issues);

	it("reports nothing on a healthy table", async () => {
		await setup();
		expect(await issues()).toEqual([]);
	});

	it.each([
		{
			title: "refuses new values and accepts old ones",
			check: ["draft", "gone"],
			message:
				"the database refuses 'it's', 'back\\slash', 'ş' and still accepts 'gone' in 'status'",
		},
		{
			title: "is missing",
			check: [],
			message: "the database does not check the values of 'status'",
		},
	])("repairs a constraint that $title", async ({ check, message }) => {
		await setup();
		const hasChecks = await replaceCheck(check);

		const found = await issues();
		expect(found).toMatchObject(
			hasChecks ? [{ check: "enum-values", table: "posts", message }] : [],
		);
		const results = await fixIssues(found);
		expect(results.map(({ status }) => status)).toEqual(
			hasChecks ? ["fixed"] : [],
		);

		expect(await issues()).toEqual([]);
		for (const status of VALUES) {
			await datrix.create("post", { status } as never);
		}
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
	});

	it("leaves rows with an unknown value to the user", async () => {
		await setup();
		if (!(await replaceCheck(["draft", "gone"]))) return;
		await datrix
			.getAdapter()
			.executeRawQuery("INSERT INTO posts (status) VALUES ('gone')", [])
			.catch(() =>
				datrix
					.getAdapter()
					.executeRawQuery(
						`INSERT INTO posts (id, status, ${quoted("createdAt")}, ${quoted("updatedAt")}) VALUES (${idValue()}, 'gone', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
						[],
					),
			);

		const [issue] = await issues();
		expect(issue!.fix).toBeUndefined();
		expect(issue!.details![0]).toMatch(/^1 row\(s\) \(ids: .+\) have a value/);
	});

	const quoted = (name: string) =>
		datrix.getAdapter().name === "mysql" ? `\`${name}\`` : `"${name}"`;
	const idValue = () =>
		process.env["ID_TYPE"] === "uuid"
			? "'0192d3a4-5b6c-7d8e-9f01-23456789abcd'"
			: "1";
});
