import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { type IncomingHttpHeaders, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Datrix } from "@datrix/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type PanelHandle, startPanel } from "../src/index";
import { decode, encode } from "../src/shared/codec";
import {
	type PanelSchema,
	type RpcResponse,
	SENSITIVE_MASK,
} from "../src/shared/protocol";
import { createProject, type TestProject } from "./project";

let project: TestProject;
let datrix: Datrix;
let panel: PanelHandle;
let webRoot: string;

beforeAll(async () => {
	webRoot = await mkdtemp(join(tmpdir(), "datrix-panel-web-"));
	await mkdir(join(webRoot, "assets"));
	await writeFile(join(webRoot, "index.html"), "<p>index</p>");
	await writeFile(join(webRoot, "assets", "a.js"), "1");

	project = await createProject();
	datrix = project.datrix;
	panel = await startPanel(datrix, { port: 0, webRoot });
});

afterAll(async () => {
	await panel.close();
	await project.cleanup();
	await rm(webRoot, { recursive: true, force: true });
});

interface RawResponse {
	readonly status: number;
	readonly headers: IncomingHttpHeaders;
	readonly body: string;
}

/** node:http, because fetch does not let us set Host */
function send(
	path: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
	} = {},
): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port: panel.port,
				path,
				method: options.method ?? "GET",
				headers: options.headers ?? {},
			},
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => (body += chunk));
				res.on("end", () =>
					resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
				);
			},
		);
		req.on("error", reject);
		req.end(options.body);
	});
}

function post(
	request: unknown,
	headers: Record<string, string> = {},
): Promise<RawResponse> {
	return send("/rpc", {
		method: "POST",
		headers: {
			authorization: `Bearer ${panel.token}`,
			"content-type": "application/json",
			...headers,
		},
		body: encode(request),
	});
}

async function rpc(method: string, ...args: unknown[]): Promise<RpcResponse> {
	return decode((await post({ method, args })).body) as RpcResponse;
}

async function call<T = unknown>(
	method: string,
	...args: unknown[]
): Promise<T> {
	const response = await rpc(method, ...args);
	if (!response.ok) throw new Error(JSON.stringify(response.error));
	return response.result as T;
}

async function errorCode(method: string, ...args: unknown[]): Promise<string> {
	const response = await rpc(method, ...args);
	return response.ok ? "no error" : response.error.code;
}

describe("access checks", () => {
	const valid = { method: "count", args: ["user"] };

	it("accepts a call with the token", async () => {
		const response = await post(valid);
		expect(response.status).toBe(200);
		expect(decode(response.body)).toEqual({ ok: true, result: 0 });
	});

	it.each([
		["no token", ""],
		["a wrong token", "Bearer wrong"],
		["another scheme", "Basic abc"],
	])("refuses %s", async (_name, authorization) => {
		const response = await post(valid, { authorization });
		expect(response.status).toBe(401);
		expect(response.body).not.toContain(panel.token);
	});

	it.each(["evil.example", "evil.example:80", "127.0.0.1", "127.0.0.1:1"])(
		"refuses Host %s, for pages too",
		async (host) => {
			expect((await post(valid, { host })).status).toBe(403);
			expect((await send("/", { headers: { host } })).status).toBe(403);
		},
	);

	it("refuses a foreign Origin", async () => {
		for (const origin of [
			"http://evil.example",
			"null",
			`https://127.0.0.1:${panel.port}`,
			`http://localhost:${panel.port}`,
		]) {
			expect((await post(valid, { origin })).status).toBe(403);
		}
	});

	it("accepts its own address as Origin, also through localhost", async () => {
		for (const host of [`127.0.0.1:${panel.port}`, `localhost:${panel.port}`]) {
			const response = await post(valid, { host, origin: `http://${host}` });
			expect(response.status).toBe(200);
		}
	});

	it("sends no CORS headers and does not answer preflights", async () => {
		const preflight = await send("/rpc", {
			method: "OPTIONS",
			headers: { origin: "http://evil.example" },
		});
		expect(preflight.status).toBe(403);
		for (const { headers } of [preflight, await post(valid)]) {
			expect(
				Object.keys(headers).filter((name) =>
					name.startsWith("access-control-"),
				),
			).toEqual([]);
		}
	});

	it("needs POST and JSON", async () => {
		const authorization = `Bearer ${panel.token}`;
		expect((await send("/rpc", { headers: { authorization } })).status).toBe(
			405,
		);
		expect((await post(valid, { "content-type": "text/plain" })).status).toBe(
			415,
		);
	});

	it("reports a malformed body", async () => {
		const response = await send("/rpc", {
			method: "POST",
			headers: {
				authorization: `Bearer ${panel.token}`,
				"content-type": "application/json",
			},
			body: "{",
		});
		expect(response.status).toBe(400);
		expect(response.body).toContain("PANEL_INVALID_REQUEST");
		expect((await post({ method: "count" })).status).toBe(400);
		expect((await post(undefined)).status).toBe(400);
	});

	it("has a new token in the fragment of every run", async () => {
		expect(panel.url).toBe(
			`http://127.0.0.1:${panel.port}/#token=${panel.token}`,
		);
		const other = await startPanel(datrix, { port: 0, webRoot });
		await other.close();
		expect(other.token).not.toBe(panel.token);
	});

	it("reports a port that is in use", async () => {
		await expect(startPanel(datrix, { port: panel.port })).rejects.toThrow(
			`Port ${panel.port} is already in use`,
		);
	});
});

describe("web app", () => {
	it("serves files, and index.html for its routes", async () => {
		const asset = await send("/assets/a.js");
		expect(asset.headers["content-type"]).toContain("text/javascript");
		expect(asset.headers["cache-control"]).toContain("immutable");
		for (const path of ["/", "/data/user", "/data/a.b?x=1"]) {
			const page = await send(path);
			expect(page.body).toBe("<p>index</p>");
			expect(page.headers["content-security-policy"]).toContain(
				"default-src 'self'",
			);
		}
	});

	it("never leaves its directory", async () => {
		for (const path of [
			"/../package.json",
			"/%2e%2e/package.json",
			"/assets/../../package.json",
			"//etc/passwd",
		]) {
			expect((await send(path)).body).not.toMatch(/root:|"name"/);
		}
		expect((await send("/assets/missing.js")).status).toBe(404);
	});
});

describe("allowlist", () => {
	it.each([
		"raw",
		"raw.findMany",
		"transaction",
		"shutdown",
		"getConfig",
		"getAdapter",
		"constructor",
		"__proto__",
		"meta.config",
	])("refuses %s", async (method) => {
		expect(await errorCode(method, "user")).toBe("PANEL_UNKNOWN_METHOD");
	});

	it("refuses unknown models, options and extra arguments", async () => {
		expect(await errorCode("findMany", "nope")).toBe("PANEL_SCHEMA_NOT_FOUND");
		expect(await errorCode("findMany", ["user"])).toBe(
			"PANEL_SCHEMA_NOT_FOUND",
		);
		expect(
			await errorCode("create", "tag", { label: "a" }, { action: "findMany" }),
		).toBe("PANEL_INVALID_REQUEST");
		expect(await errorCode("count", "user", {}, {})).toBe(
			"PANEL_INVALID_REQUEST",
		);
		expect(await errorCode("delete", "tag", { $gt: 0 })).toBe(
			"PANEL_INVALID_REQUEST",
		);
	});
});

describe("meta", () => {
	it("describes the connection", async () => {
		const info = await call("meta.info");
		expect(info).toEqual(panel.info);
		const adapter = datrix.getAdapter().name;
		expect(info).toMatchObject({
			adapter,
			host: adapter === "json" ? null : expect.stringContaining(":"),
		});
	});

	it("describes the schemas without functions", async () => {
		const schemas = await call<PanelSchema[]>("meta.schemas");
		const find = (name: string) => schemas.find((s) => s.name === name)!;

		expect(
			Object.fromEntries(schemas.map((s) => [s.name, s.source])),
		).toMatchObject({
			user: "user",
			post: "user",
			tag: "user",
			media: "plugin",
			authentication: "plugin",
			post_tag: "junction",
			_datrix: "internal",
		});
		expect(schemas.every((s) => s.readOnly === (s.source !== "user"))).toBe(
			true,
		);
		expect(find("user").label).toEqual([{ field: "name" }]);
		expect(find("post").label).toEqual([{ field: "title" }]);
		expect(find("authentication").label).toEqual([{ field: "email" }]);
		expect(find("tag").label).toEqual([{ field: "label" }]);

		const field = (model: string, name: string) =>
			find(model).fields.find((f) => f.name === name)!;
		expect(field("tag", "label")).toMatchObject({ hasDefault: true });
		expect(field("tag", "label")).not.toHaveProperty("default");
		expect(field("post", "title")).toMatchObject({
			type: "string",
			required: true,
			minLength: 3,
		});
		expect(field("post", "cover").relation).toMatchObject({
			model: "media",
			kind: "belongsTo",
			file: { allowedTypes: ["image/*"] },
		});
		expect(
			find("authentication")
				.fields.filter((f) => f.sensitive)
				.map((f) => f.name),
		).toEqual(["password", "passwordSalt", "resetToken"]);
		expect(field("post", "reviewerId")).toMatchObject({
			sensitive: true,
			hidden: true,
		});
	});

	it("tells which relations can be changed", async () => {
		const schemas = await call<PanelSchema[]>("meta.schemas");
		const relation = (model: string, name: string) =>
			schemas
				.find((s) => s.name === model)!
				.fields.find((f) => f.name === name)!.relation;
		// Stored in the authentication table
		expect(relation("user", "login")).toMatchObject({ writable: false });
		expect(relation("post", "images")).toMatchObject({
			writable: true,
			unlinkable: true,
		});
		expect(relation("post", "tags")).toMatchObject({ writable: true });
		expect(relation("user", "comments")).toMatchObject({
			writable: true,
			unlinkable: false,
		});
	});

	it("lists what refers to a schema", async () => {
		const schemas = await call<PanelSchema[]>("meta.schemas");
		const references = (model: string) =>
			schemas.find((s) => s.name === model)!.referencedBy;
		expect(references("user")).toEqual(
			expect.arrayContaining([
				{ schema: "post", column: "authorId", onDelete: "setNull" },
				{ schema: "comment", column: "writerId", onDelete: "cascade" },
			]),
		);
		expect(references("tag")).toEqual([
			{ schema: "post_tag", column: "tagId", onDelete: "cascade" },
		]);
		expect(references("comment")).toEqual([]);
	});
});

describe("data", () => {
	it("returns the same as datrix and runs hooks", async () => {
		const publishedAt = new Date("2026-01-02T03:04:05.000Z");
		const user = await call<{ id: number }>("create", "user", {
			email: "ada@example.com",
			name: "Ada",
			password: "correct horse",
		});
		// Hook of the API plugin
		const login = await datrix.raw.findOne("authentication", {
			email: "ada@example.com",
		});
		expect(login?.["password"]).toBeTruthy();

		const created = await call<{ id: number }>(
			"create",
			"post",
			{
				title: "Hello",
				publishedAt,
				author: user.id,
				meta: { $datrix: "date", at: "x" },
				tags: { create: [{ label: "a" }, { label: "b" }] },
			},
			{ populate: { author: { select: ["name"] }, tags: true } },
		);
		// Hook of the schema
		expect(created).toMatchObject({ slug: "hello", publishedAt });

		const calls: [string, ...unknown[]][] = [
			["findById", "post", created.id, { populate: { tags: true } }],
			["findOne", "post", { publishedAt }],
			["findOne", "post", { title: "missing" }],
			[
				"findMany",
				"post",
				{
					where: { author: { name: "Ada" } },
					orderBy: ["-createdAt"],
					limit: 5,
				},
			],
			["findMany", "tag", { orderBy: { label: "desc" }, offset: 1, limit: 1 }],
			["count", "tag", { label: { $in: ["a", "z"] } }],
			["countMany", "tag", { groupBy: ["label"], where: { label: "a" } }],
			["findMany", "post_tag"],
		];
		for (const [method, ...args] of calls) {
			const direct = await (
				datrix[method as "findMany"] as (...a: unknown[]) => Promise<unknown>
			)(...args);
			expect(await call(method, ...args)).toStrictEqual(direct);
		}
	});

	it("writes through every write method", async () => {
		const [a, b] = await call<{ id: number }[]>("createMany", "tag", [
			{ label: "m1" },
			{ label: "m2" },
		]);
		expect(await call("update", "tag", a!.id, { label: "m3" })).toMatchObject({
			id: a!.id,
			label: "m3",
		});
		expect(
			await call("updateMany", "tag", { label: "m2" }, { label: "m4" }),
		).toMatchObject([{ id: b!.id, label: "m4" }]);
		expect(await call("delete", "tag", a!.id)).toMatchObject({ id: a!.id });
		expect(await call("deleteMany", "tag", { label: "m4" })).toHaveLength(1);
		expect(await datrix.count("tag", { label: { $like: "m%" } })).toBe(0);

		const upsert = (name: string) =>
			call(
				"upsert",
				"user",
				{ email: "up@example.com", name },
				{ conflictOn: ["email"] },
			);
		await upsert("One");
		expect(await upsert("Two")).toMatchObject({ name: "Two" });
		expect(
			await call(
				"upsertMany",
				"user",
				[{ email: "up@example.com", name: "Three" }],
				{ conflictOn: ["email"], update: ["name"] },
			),
		).toMatchObject([{ name: "Three" }]);
		expect(await datrix.count("user", { email: "up@example.com" })).toBe(1);
	});

	it("sends validation errors with their field and hook errors as they are", async () => {
		const invalid = await rpc("create", "post", { title: "x" });
		expect(invalid.ok).toBe(false);
		expect(JSON.stringify(invalid)).toContain('"title"');
		expect(JSON.stringify(invalid)).toContain("MIN_LENGTH");

		const post = await datrix.create("post", { title: "Keep me" });
		const refused = await rpc("delete", "post", post.id);
		expect(refused.ok).toBe(false);
		expect(JSON.stringify(refused)).toContain("Posts cannot be deleted");
	});

	it("answers when the result cannot be encoded", async () => {
		const spy = vi
			.spyOn(datrix, "findMany")
			.mockResolvedValueOnce([{ id: 1, fn: () => 1 }] as never);
		expect(await errorCode("findMany", "tag")).toBe("UNKNOWN_ERROR");
		spy.mockRestore();
	});
});

describe("system tables", () => {
	it.each([
		["create", "authentication", { email: "x" }],
		["createMany", "media", [{ filename: "x" }]],
		["update", "authentication", 1, { role: "admin" }],
		["updateMany", "authentication", {}, { role: "admin" }],
		["upsert", "media", { filename: "x" }, { conflictOn: ["id"] }],
		["upsertMany", "media", [{ filename: "x" }], { conflictOn: ["id"] }],
		["delete", "post_tag", 1],
		["deleteMany", "_datrix", {}],
	] as [string, ...unknown[]][])(
		"refuses %s on %s",
		async (method, ...args) => {
			expect(await errorCode(method, ...args)).toBe("PANEL_READ_ONLY");
		},
	);

	it("can be read", async () => {
		expect(await call("count", "_datrix")).toBeGreaterThan(0);
	});

	it("cannot be written through a relation", async () => {
		const user = await datrix.create("user", { email: "rel@example.com" });
		const login = await datrix.findOne("authentication", { user: user.id });
		const other = await datrix.create("user", { email: "rel2@example.com" });
		const where = { id: login!.id };
		for (const data of [
			{ login: { update: { where, data: { role: "admin" } } } },
			{ login: { create: { email: "x", password: "x", passwordSalt: "x" } } },
			{ login: { delete: login!.id } },
			{ login: { connect: login!.id } },
			{ login: login!.id },
			{ login: null },
		]) {
			expect(await errorCode("update", "user", other.id, data)).toBe(
				"PANEL_READ_ONLY",
			);
		}
		// Two levels deep, and in a list
		expect(
			await errorCode("createMany", "post", [
				{ title: "ok one" },
				{
					title: "nested",
					author: { create: { email: "n@example.com", login: login!.id } },
				},
			]),
		).toBe("PANEL_READ_ONLY");
	});

	it("allows linking existing media", async () => {
		const files = await datrix.raw.createMany("media", [
			{ filename: "a" },
			{ filename: "b" },
		]);
		const post = await call<{ images: unknown[]; cover: unknown }>(
			"create",
			"post",
			{
				title: "Pictures",
				images: files.map((file) => file.id),
				cover: files[0]!.id,
			},
			{ populate: ["images", "cover"] },
		);
		expect(post.images).toHaveLength(2);
		expect(post.cover).toMatchObject({ filename: "a" });
		expect(
			await errorCode("create", "post", {
				title: "Pictures",
				images: { create: { filename: "c" } },
			}),
		).toBe("PANEL_READ_ONLY");
	});
});

describe("sensitive fields", () => {
	let userId: number;
	let postId: number;

	beforeAll(async () => {
		const user = await datrix.create("user", {
			email: "secret@example.com",
			name: "Secret",
			password: "plain-secret",
			keys: ["key-secret"],
		});
		userId = user.id as number;
		const post = await datrix.create("post", {
			title: "Secret post",
			author: userId,
			reviewer: userId,
		});
		postId = post.id as number;
	});

	it("are masked on read, null stays null", async () => {
		expect(await call("findById", "user", userId)).toMatchObject({
			name: "Secret",
			password: SENSITIVE_MASK,
			keys: SENSITIVE_MASK,
		});
		expect(
			await call("findOne", "authentication", { user: userId }),
		).toMatchObject({
			email: "secret@example.com",
			password: SENSITIVE_MASK,
			passwordSalt: SENSITIVE_MASK,
			resetToken: null,
		});
		expect(
			await call("findById", "post", postId, { populate: ["reviewer"] }),
		).toMatchObject({ reviewer: SENSITIVE_MASK });
	});

	it("counts references, but not through a secret relation", async () => {
		const count = (schema: string, column: unknown, ids: unknown = [userId]) =>
			call("records.countReferences", schema, column, ids);
		expect(await count("post", "authorId")).toBe(1);
		expect(await count("post", "authorId", [])).toBe(0);
		expect(await count("comment", "writerId")).toBe(0);
		await expect(count("post", "reviewerId")).rejects.toThrow(/filtering/);
		for (const [column, ids] of [
			["title", [userId]],
			["missing", [userId]],
			[["authorId"], [userId]],
			["authorId", userId],
			["authorId", [{ $ne: 0 }]],
		]) {
			expect(
				await errorCode("records.countReferences", "post", column, ids),
			).toBe("PANEL_INVALID_REQUEST");
		}
	});

	it("are masked through populate and in write results", async () => {
		const login = await datrix.raw.findOne("authentication", { user: userId });
		const populate = {
			author: { populate: { login: { select: ["password", "email"] } } },
		};
		const results = [
			await call("findById", "post", postId, { populate }),
			await call("update", "post", postId, { meta: 1 }, { populate }),
			await call("update", "user", userId, { name: "S" }, { populate: "*" }),
			await call("findMany", "user", { populate: ["login"] }),
		];
		for (const result of results) {
			const text = JSON.stringify(result);
			expect(text).toContain(SENSITIVE_MASK);
			expect(text).not.toContain("plain-secret");
			expect(text).not.toContain("key-secret");
			expect(text).not.toContain(login!["password"]);
			expect(text).not.toContain(login!["passwordSalt"]);
		}
	});

	const secret = { password: { $like: "a%" } };
	it.each([
		["findOne", "user", secret],
		["findOne", "authentication", { passwordSalt: "x" }],
		["findOne", "authentication", { resetToken: { $notNull: true } }],
		["findOne", "user", { $or: [{ name: "a" }, { $not: secret }] }],
		["findOne", "post", { author: secret }],
		["findOne", "post", { author: { login: { $and: [secret] } } }],
		["findOne", "post", { reviewer: 1 }],
		["findOne", "post", { reviewerId: 1 }],
		["count", "user", secret],
		["countMany", "user", { groupBy: ["name"], where: secret }],
		["countMany", "user", { groupBy: ["password"] }],
		["countMany", "user", { groupBy: [["password"]] }],
		["countMany", "user", { groupBy: ["name"], having: secret }],
		["findMany", "user", { where: secret }],
		["findMany", "user", { orderBy: ["password"] }],
		["findMany", "user", { orderBy: ["name", "-password"] }],
		["findMany", "user", { orderBy: { password: "asc" } }],
		[
			"findMany",
			"user",
			{ orderBy: [{ field: "password", direction: "asc" }] },
		],
		["findMany", "user", { distinct: true, select: ["password"] }],
		["findMany", "post", { populate: { author: { where: secret } } }],
		["findMany", "user", { populate: { login: { orderBy: ["password"] } } }],
		[
			"findMany",
			"post",
			{
				populate: { author: { populate: { login: { where: secret } } } },
			},
		],
		["updateMany", "user", secret, { name: "x" }],
		["deleteMany", "user", secret],
		[
			"upsert",
			"user",
			{ email: "a", password: "x" },
			{ conflictOn: ["password"] },
		],
		[
			"update",
			"post",
			1,
			{ author: { update: { where: secret, data: { name: "x" } } } },
		],
		["findById", "post", 1, { populate: { author: { where: secret } } }],
	] as [string, ...unknown[]][])(
		"cannot be used to find records: %s %s %j",
		async (method, ...args) => {
			expect(await errorCode(method, ...args)).toBe("PANEL_SENSITIVE_FIELD");
		},
	);

	it("can be written in user schemas, but not with the mask", async () => {
		const updated = await call("update", "user", userId, {
			password: "new-secret",
		});
		expect(updated).toMatchObject({ password: SENSITIVE_MASK });
		expect((await datrix.findById("user", userId))?.["password"]).toBe(
			"new-secret",
		);
		expect(
			await errorCode("update", "user", userId, { password: SENSITIVE_MASK }),
		).toBe("PANEL_SENSITIVE_FIELD");
	});
});

describe("sensitive flag", () => {
	it("causes no migration on an existing database", async () => {
		// The database stores the definitions, with the flag. Remove it there.
		const { tableName } = datrix.getSchema("authentication")!;
		const storedField = async () =>
			(await datrix.getAdapter().getTableSchema(tableName!))?.fields[
				"password"
			];
		expect(await storedField()).toHaveProperty("sensitive", true);
		const rows = await datrix.raw.findMany("_datrix");
		for (const row of rows) {
			const value = String(row["value"]);
			if (!value.includes('"sensitive":true')) continue;
			// By key: MongoDB has no id in this table
			await datrix.raw.updateMany(
				"_datrix",
				{ key: String(row["key"]) },
				{ value: value.replaceAll(/,?"sensitive":true/g, "") },
			);
		}
		expect(await storedField()).not.toHaveProperty("sensitive");
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
	});
});
