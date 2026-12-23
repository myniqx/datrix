/** What login and register reveal, and what they leave in the database */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAuthApi, type ApiAnswer, type AuthApi } from "./data/auth-api";

const EMAIL = "account@test.com";
const PASSWORD = "password-1";

let api: AuthApi;
let registered: ApiAnswer;

beforeAll(async () => {
	api = await startAuthApi("auth-accounts", {
		// Everything not configured otherwise is open to every account
		defaultPermission: { create: true, read: true, update: true, delete: true },
	});
	registered = await api.register(EMAIL, PASSWORD);
});
afterAll(() => api.stop());

const withoutTime = ({ status, body }: ApiAnswer) => ({
	status,
	error: { ...body["error"], timestamp: undefined },
});

describe("accounts", () => {
	it("answers the same for a wrong password and an unknown user", async () => {
		const wrong = await api.login(EMAIL, "password-2");
		expect(wrong).toMatchObject({ status: 401, code: "INVALID_CREDENTIALS" });
		const unknown = await api.login("nobody@test.com", PASSWORD);
		expect(withoutTime(unknown)).toEqual(withoutTime(wrong));
	});

	it("leaves an account alone when its email is registered again", async () => {
		const before = await api.authRecord(EMAIL);
		expect(await api.register(EMAIL, "password-2")).toMatchObject({
			status: 409,
			code: "CONFLICT",
		});
		expect(await api.authRecord(EMAIL)).toEqual(before);
		expect(await api.datrix.raw.count("user", { email: EMAIL })).toBe(1);
	});

	it("creates nothing when the password is too short", async () => {
		const email = "short@test.com";
		expect(await api.register(email, "short")).toMatchObject({
			status: 400,
			code: "PASSWORD_TOO_SHORT",
		});
		expect(await api.authRecord(email)).toBeNull();
		expect(await api.datrix.raw.count("user", { email })).toBe(0);
	});

	it("does not let a new user choose the role", async () => {
		const email = "role@test.com";
		const body = { email, password: PASSWORD, name: "Role", role: "admin" };
		await api.post("/api/auth/register", body);
		expect((await api.authRecord(email))?.role ?? "user").toBe("user");
	});

	it("creates nothing when registration is disabled", async () => {
		const closed = await startAuthApi("auth-accounts-closed", {
			endpoints: { disableRegister: true },
		});
		try {
			expect(await closed.register(EMAIL, PASSWORD)).toMatchObject({
				status: 403,
				code: "FORBIDDEN",
			});
			expect(await closed.datrix.raw.count("user")).toBe(0);
			expect(await closed.datrix.raw.count("authentication")).toBe(0);
		} finally {
			await closed.stop();
		}
	});

	it("never returns the password, its hash or its salt", async () => {
		const { password, passwordSalt } = (await api.authRecord(EMAIL))!;
		const login = await api.login(EMAIL, PASSWORD);
		const { token } = login.body["data"];
		const answers = [
			registered,
			login,
			await api.call("/api/auth/me", { token }),
			await api.call("/api/users", { token }),
			await api.login(EMAIL, "password-2"),
			await api.register(EMAIL, PASSWORD),
		];
		expect(answers.map((answer) => answer.status)).toEqual([
			201, 200, 200, 200, 401, 409,
		]);
		for (const { text } of answers) {
			for (const secret of [PASSWORD, password, passwordSalt]) {
				expect(text).not.toContain(secret);
			}
			expect(text).not.toMatch(/"(password|passwordSalt|resetToken\w*)"/);
		}
	});

	it("does not serve the authentication records", async () => {
		const { token, user } = (await api.login(EMAIL, PASSWORD)).body["data"];
		const before = await api.authRecord(EMAIL);
		const url = "/api/authentications";
		const answers = [
			await api.call(url),
			await api.call(url, { token }),
			await api.call(`${url}/${user.id}`, { token }),
			await api.call(`${url}?where[password][$startsWith]=a`, { token }),
			await api.call(`${url}/query`, { method: "POST", token, body: {} }),
			await api.call(url, { method: "POST", token, body: { email: "x" } }),
			await api.call(`${url}/${user.id}`, {
				method: "PATCH",
				token,
				body: { role: "admin" },
			}),
			await api.call(`${url}/${user.id}`, { method: "DELETE", token }),
		];
		for (const answer of answers) {
			expect(answer).toMatchObject({ status: 404, code: "SCHEMA_NOT_FOUND" });
		}
		expect(await api.authRecord(EMAIL)).toEqual(before);
	});

	it("refuses a body that is not a JSON object", async () => {
		const paths = ["login", "register", "reset-password"];
		for (const path of paths) {
			for (const body of ["{broken", "", "null", "[]", '"text"']) {
				const request = new Request(`http://localhost/api/auth/${path}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body,
				});
				expect(await api.send(request)).toMatchObject({
					status: 400,
					code: "INVALID_BODY",
				});
			}
		}
	});
});
