/** The bridge to Node.js requests and responses, on a plain http server */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleRequest, sendWebResponse, toWebRequest } from "../src";
import { startAuthApi, type AuthApi } from "./data/auth-api";

const ACCOUNT = { email: "node@test.com", password: "password-1" };

let api: AuthApi;
let server: http.Server;
let url: string;

beforeAll(async () => {
	api = await startAuthApi("node-server");
	server = http.createServer(async (req, res) => {
		// What a body parser leaves behind, if the test asks for one
		const parser = req.headers["x-parser"];
		if (parser) {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk);
			const raw = Buffer.concat(chunks);
			const body = parser === "json" ? JSON.parse(raw.toString()) : raw;
			Object.assign(req, { body });
		}
		await sendWebResponse(
			res,
			await handleRequest(api.datrix, toWebRequest(req)),
		);
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
	await api.stop();
});

const post = (path: string, body?: unknown, headers = {}) =>
	fetch(`${url}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		...(body !== undefined && { body: JSON.stringify(body) }),
	});

describe("a plain http server", () => {
	it("reads bodies, headers and cookies, and answers", async () => {
		expect((await post("/auth/register", ACCOUNT)).status).toBe(201);
		const login = await post("/auth/login", ACCOUNT);
		expect(login.status).toBe(200);
		expect(login.headers.get("content-type")).toBe("application/json");
		const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

		const me = await fetch(`${url}/auth/me`, { headers: { cookie } });
		expect(await me.json()).toMatchObject({ data: { email: ACCOUNT.email } });
		expect((await post("/auth/logout", undefined, { cookie })).status).toBe(
			200,
		);
		expect(
			(await fetch(`${url}/auth/me`, { headers: { cookie } })).status,
		).toBe(401);
	});

	it("takes the body from a parser", async () => {
		for (const parser of ["raw", "json"]) {
			const headers = { "X-Parser": parser };
			expect((await post("/auth/login", ACCOUNT, headers)).status).toBe(200);
		}
	});

	it("answers 400 to a missing body", async () => {
		expect((await post("/auth/login")).status).toBe(400);
	});

	it("reads a long body", async () => {
		const answer = await post("/auth/login", {
			...ACCOUNT,
			filler: "x".repeat(2_000_000),
		});
		expect(answer.status).toBe(200);
	});
});
