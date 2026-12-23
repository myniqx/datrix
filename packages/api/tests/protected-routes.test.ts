import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import type { Datrix } from "@datrix/core";
import type { ApiPlugin } from "../src/api";
import { createTestConfigWithAuth, type TestRoles } from "./data/config-auth";
import { createRequest } from "./data/helper";

describe("routes and query parameters that must be refused", () => {
	const dir = path.join(
		process.cwd(),
		`packages/api/tests/.tmp-protected-routes-${process.pid}`,
	);
	let datrix: Datrix;

	const call = async (
		url: string,
		options?: Parameters<typeof createRequest>[1],
	) => {
		const plugin = datrix.getPlugin("api") as unknown as ApiPlugin<TestRoles>;
		const response = await plugin.handleRequest(
			createRequest(url, options),
			datrix,
		);
		return { status: response.status, text: await response.text() };
	};

	beforeAll(async () => {
		await fs.rm(dir, { recursive: true, force: true });
		await fs.mkdir(dir, { recursive: true });
		datrix = await (await createTestConfigWithAuth(dir))();
		await (await datrix.beginMigrate()).apply();
		const { status } = await call("/api/auth/register", {
			method: "POST",
			body: { email: "ann@example.com", password: "Secret-12345", name: "Ann" },
		});
		expect(status).toBe(201);
	});

	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(dir, { recursive: true, force: true });
	});

	it("has no CRUD routes for the authentication schema", async () => {
		const record = await datrix.raw.findOne<{ id: number; role: string }>(
			"authentication",
			{ email: "ann@example.com" },
		);
		const url = "/api/authentications";
		const answers = [
			await call(url),
			await call(`${url}/${record!.id}`),
			await call(url, { method: "POST", body: { email: "b@example.com" } }),
			await call(`${url}/${record!.id}`, {
				method: "PATCH",
				body: { role: "admin" },
			}),
			await call(`${url}/${record!.id}`, { method: "DELETE" }),
		];
		expect(answers.map((answer) => answer.status)).toEqual(
			Array(5).fill(404),
		);
		expect(answers.map((answer) => answer.text).join()).not.toContain("Salt");
		expect(
			await datrix.raw.findOne("authentication", { email: "ann@example.com" }),
		).toMatchObject({ role: record!.role });
	});

	it.each([
		"populate[__proto__][fields]=polluted",
		"populate[__proto__][populate][constructor]=polluted",
		"populate[author][populate][__proto__][fields]=polluted",
		"populate[author][populate]=__proto__",
		"populate[constructor][fields]=polluted",
		"where[__proto__][polluted]=1",
		"where[author][__proto__][polluted]=1",
	])("refuses %s", async (query) => {
		const before = Object.keys(Object.prototype);
		const { status } = await call(`/api/users?${query}`);
		const after = Object.keys(Object.prototype);
		for (const key of after) {
			delete (Object.prototype as Record<string, unknown>)[key];
		}
		expect(after).toEqual(before);
		expect(status).toBe(400);
	});
});
