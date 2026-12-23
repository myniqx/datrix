/** Which JWTs the API accepts */

import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JwtStrategy } from "../src/auth/jwt";
import { startAuthApi, type AuthApi } from "./data/auth-api";
import { testJwtSecret } from "./data/config-auth";

const ISSUER = "datrix-tests";
const AUDIENCE = "datrix-clients";
const HEADER = { alg: "HS256", typ: "JWT" };

let api: AuthApi;
let jwt: JwtStrategy;
/** A token of a login, and its payload */
let valid: string;
let payload: Record<string, unknown>;

const encode = (value: unknown) =>
	Buffer.from(
		typeof value === "string" ? value : JSON.stringify(value),
	).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

/** A token made without the code under test */
function makeToken(
	changes: Record<string, unknown> = {},
	{ header = HEADER as unknown, secret = testJwtSecret, hash = "sha256" } = {},
): string {
	const data = `${encode(header)}.${encode({ ...payload, ...changes })}`;
	const hmac = createHmac(hash, secret).update(data);
	return `${data}.${hmac.digest("base64url")}`;
}

const me = (token: string) => api.call("/api/auth/me", { token });

async function expectRefused(token: string, code: string) {
	expect(await me(token)).toMatchObject({ status: 401, code: "INVALID_TOKEN" });
	// The response does not tell the reason, the strategy does
	for (const use of [() => jwt.verify(token), () => jwt.refresh(token)]) {
		expect(use).toThrow(expect.objectContaining({ code }));
	}
}

beforeAll(async () => {
	api = await startAuthApi("jwt", {
		jwt: {
			secret: testJwtSecret,
			expiresIn: "1h",
			issuer: ISSUER,
			audience: AUDIENCE,
		},
	});
	jwt = api.plugin.getAuthManager()!.getJwtStrategy()!;
	const { body } = await api.register("jwt@test.com", "password-1");
	valid = body["data"].token;
	payload = JSON.parse(
		Buffer.from(valid.split(".")[1]!, "base64url").toString(),
	);
});
afterAll(() => api.stop());

describe("JWT", () => {
	it("accepts the token of a login, which holds only the claims", async () => {
		const answer = await me(valid);
		expect(answer.status).toBe(200);
		expect(answer.body["data"].email).toBe("jwt@test.com");
		expect(payload).toEqual({
			userId: answer.body["data"].id,
			role: "user",
			iat: expect.any(Number),
			exp: (payload["iat"] as number) + 3600,
			iss: ISSUER,
			aud: AUDIENCE,
		});
		// The tokens below differ from an accepted one only in what they change
		expect((await me(makeToken())).status).toBe(200);
	});

	it("refuses an expired token", () =>
		expectRefused(
			makeToken({ iat: now() - 7200, exp: now() - 1 }),
			"JWT_EXPIRED",
		));

	it("refuses a token issued in the future, except for clock skew", async () => {
		await expectRefused(makeToken({ iat: now() + 300 }), "JWT_INVALID_IAT");
		expect((await me(makeToken({ iat: now() + 30 }))).status).toBe(200);
	});

	it("refuses a signature made with another secret", () =>
		expectRefused(
			makeToken({}, { secret: "x".repeat(40) }),
			"JWT_INVALID_SIGNATURE",
		));

	it("refuses a payload that was changed after signing", async () => {
		const [header, , signature] = valid.split(".");
		const changed = encode({ ...payload, role: "admin" });
		await expectRefused(
			`${header}.${changed}.${signature}`,
			"JWT_INVALID_SIGNATURE",
		);
	});

	it("refuses unsigned tokens", async () => {
		const data = `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}`;
		await expectRefused(`${data}.`, "JWT_INVALID_FORMAT");
		await expectRefused(data, "JWT_INVALID_FORMAT");
		await expectRefused(`${data}.none`, "JWT_INVALID_SIGNATURE");
	});

	it("refuses another algorithm, even with the right secret", async () => {
		const other = { alg: "HS512", typ: "JWT" };
		await expectRefused(
			makeToken({}, { header: other, hash: "sha512" }),
			"JWT_INVALID_SIGNATURE",
		);
		for (const header of [other, { alg: "none", typ: "JWT" }]) {
			await expectRefused(makeToken({}, { header }), "JWT_INVALID_HEADER");
		}
	});

	it("refuses a broken header or payload", async () => {
		for (const header of ["{not json", "null", { alg: "HS256" }]) {
			await expectRefused(makeToken({}, { header }), "JWT_INVALID_HEADER");
		}
		for (const changes of [{ userId: undefined }, { exp: "never" }]) {
			await expectRefused(makeToken(changes), "JWT_INVALID_PAYLOAD");
		}
	});

	it("refuses another or a missing issuer and audience", async () => {
		for (const iss of ["other", undefined]) {
			await expectRefused(makeToken({ iss }), "JWT_INVALID_ISSUER");
		}
		for (const aud of ["other", undefined]) {
			await expectRefused(makeToken({ aud }), "JWT_INVALID_AUDIENCE");
		}
	});

	it("takes the role from the database, not from the token", async () => {
		const token = makeToken({ role: "admin" });
		const body = { name: "New category" };
		const create = () =>
			api.call("/api/categories", { method: "POST", token, body });

		expect(await create()).toMatchObject({ status: 403, code: "FORBIDDEN" });
		expect(await api.datrix.raw.count("category")).toBe(0);
	});

	it("refuses the token of an account that was deleted", async () => {
		const { body } = await api.register("gone@test.com", "password-1");
		const { token, user } = body["data"];
		await api.datrix.raw.delete("authentication", user.id);
		expect(await me(token)).toMatchObject({ status: 404 });
		const answer = await api.call("/api/categories", {
			method: "POST",
			token,
			body: { name: "New category" },
		});
		expect(answer).toMatchObject({ status: 401, code: "UNAUTHORIZED" });
	});

	it("refreshes a token with a new expiry and the same claims", async () => {
		const old = makeToken({ iat: now() - 3000, exp: now() + 60, team: "a" });
		const token = jwt.refresh(old);
		const { iat, exp, ...claims } = jwt.verify(token);

		expect(exp - iat).toBe(3600);
		expect(iat).toBeGreaterThanOrEqual(now() - 5);
		expect(claims).toEqual({
			userId: payload["userId"],
			role: "user",
			team: "a",
			iss: ISSUER,
			aud: AUDIENCE,
		});
		expect((await me(token)).status).toBe(200);
	});
});
