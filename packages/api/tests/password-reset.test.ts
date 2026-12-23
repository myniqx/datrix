/** Password reset over HTTP: forgot-password and reset-password */

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { MemorySessionStore } from "../src/auth/session";
import type { SessionStore } from "../src/auth/types";
import { startAuthApi, type ApiAnswer, type AuthApi } from "./data/auth-api";

const EXPIRY_SECONDS = 600;
const OLD = "old-password";
const NEW = "new-password";

/** What the mail callback received */
const mails: { user: Record<string, unknown>; token: string }[] = [];
let mailError: Error | undefined;
let api: AuthApi;
let count = 0;

beforeAll(async () => {
	api = await startAuthApi("password-reset", {
		passwordReset: {
			tokenExpirySeconds: EXPIRY_SECONDS,
			onForgotPassword: async (user, token) => {
				mails.push({ user: { ...user }, token });
				if (mailError) throw mailError;
			},
		},
	});
});
afterAll(() => api.stop());
afterEach(() => {
	mailError = undefined;
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const forgot = (email: string) =>
	api.post("/api/auth/forgot-password", { email });
const reset = (body: Record<string, unknown>) =>
	api.post("/api/auth/reset-password", body);

async function newAccount() {
	const email = `reset${++count}@test.com`;
	const { body } = await api.register(email, OLD);
	return { email, sessionId: body["data"].sessionId as string };
}

async function requestToken(email: string): Promise<string> {
	expect((await forgot(email)).status).toBe(200);
	return mails.at(-1)!.token;
}

async function expectPassword(email: string, password: string, other: string) {
	expect((await api.login(email, password)).status).toBe(200);
	expect(await api.login(email, other)).toMatchObject({
		status: 401,
		code: "INVALID_CREDENTIALS",
	});
}

function expectInvalidToken(answer: ApiAnswer) {
	expect(answer).toMatchObject({ status: 400, code: "INVALID_BODY" });
	expect(answer.body["error"].message).toContain(
		"Invalid or expired reset token",
	);
}

describe("password reset", () => {
	it("replaces the password with the token from the mail, once", async () => {
		const { email } = await newAccount();
		const token = await requestToken(email);

		const answer = await reset({ token, password: NEW });
		expect(answer).toMatchObject({
			status: 200,
			body: { data: { success: true } },
		});
		await expectPassword(email, NEW, OLD);
		expect(await api.authRecord(email)).toMatchObject({
			resetToken: null,
			resetTokenExpiry: null,
		});

		expectInvalidToken(await reset({ token, password: "third-password" }));
		await expectPassword(email, NEW, "third-password");
	});

	it("gives the token only to the mail callback and stores a hash", async () => {
		const { email } = await newAccount();
		const answer = await forgot(email);
		const { user, token } = mails.at(-1)!;

		expect(token).toMatch(/^[0-9a-f]{64}$/);
		expect(answer.body).toEqual({ data: { success: true } });
		expect(user).toMatchObject({ email, role: "user" });
		for (const secret of ["password", "passwordSalt", "resetToken"]) {
			expect(user).not.toHaveProperty(secret);
		}

		const stored = (await api.authRecord(email))!.resetToken!;
		expect(stored).toMatch(/^[0-9a-f]{64}$/);
		expect(stored).not.toBe(token);
		// Who reads the database cannot use what is there
		expectInvalidToken(await reset({ token: stored, password: NEW }));
		await expectPassword(email, OLD, NEW);
	});

	it("answers the same for an unknown email", async () => {
		const { email } = await newAccount();
		const known = await forgot(email);
		const sent = mails.length;
		const unknown = await forgot("nobody@test.com");

		expect(unknown).toEqual(known);
		expect(mails).toHaveLength(sent);
	});

	it("answers the same when the mail callback fails", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { email } = await newAccount();
		mailError = new Error("smtp.internal refused the connection");

		expect(await forgot(email)).toEqual(await forgot("nobody@test.com"));
		expect(log).toHaveBeenCalledWith(expect.any(String), mailError);
		await expectPassword(email, OLD, NEW);
	});

	it("refuses a wrong token", async () => {
		const { email } = await newAccount();
		await requestToken(email);
		expectInvalidToken(await reset({ token: "0".repeat(64), password: NEW }));
		await expectPassword(email, OLD, NEW);
	});

	it("refuses a token after its time", async () => {
		const { email } = await newAccount();
		const token = await requestToken(email);
		const start = Date.now();

		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(start + (EXPIRY_SECONDS + 5) * 1000);
		expectInvalidToken(await reset({ token, password: NEW }));
		await expectPassword(email, OLD, NEW);

		vi.setSystemTime(start + (EXPIRY_SECONDS - 5) * 1000);
		expect((await reset({ token, password: NEW })).status).toBe(200);
	});

	it("accepts only the last token that was requested", async () => {
		const { email } = await newAccount();
		const first = await requestToken(email);
		const second = await requestToken(email);

		expectInvalidToken(await reset({ token: first, password: NEW }));
		expect((await reset({ token: second, password: NEW })).status).toBe(200);
	});

	it("changes only the account the token belongs to", async () => {
		const mine = await newAccount();
		const other = await newAccount();
		const token = await requestToken(mine.email);

		const answer = await reset({ token, password: NEW, email: other.email });
		expect(answer.status).toBe(200);
		await expectPassword(mine.email, NEW, OLD);
		await expectPassword(other.email, OLD, NEW);
	});

	it("refuses a missing or weak password and keeps the token", async () => {
		const { email } = await newAccount();
		const token = await requestToken(email);

		for (const password of [undefined, "", 12345678, ["long-enough"]]) {
			expect(await reset({ token, password })).toMatchObject({
				status: 400,
				code: "INVALID_BODY",
			});
		}
		expect(await reset({ token, password: "short" })).toMatchObject({
			status: 400,
			code: "PASSWORD_TOO_SHORT",
		});
		await expectPassword(email, OLD, "short");
		expect((await reset({ token, password: NEW })).status).toBe(200);
	});

	it("refuses requests without an email or a token", async () => {
		for (const value of [undefined, "", 5, { $ne: null }]) {
			const answers = [
				await api.post("/api/auth/forgot-password", { email: value }),
				await reset({ token: value, password: NEW }),
			];
			for (const answer of answers) {
				expect(answer).toMatchObject({ status: 400, code: "INVALID_BODY" });
			}
		}
	});

	it("ends the sessions of the account, not those of others", async () => {
		const mine = await newAccount();
		const other = await newAccount();
		const second = (await api.login(mine.email, OLD)).body["data"].sessionId;
		const me = (sessionId: string) =>
			api.call("/api/auth/me", { cookie: `sessionId=${sessionId}` });
		expect((await me(second)).status).toBe(200);

		const token = await requestToken(mine.email);
		expect((await me(second)).status).toBe(200);
		await reset({ token, password: NEW });

		for (const sessionId of [mine.sessionId, second]) {
			expect(await me(sessionId)).toMatchObject({
				status: 401,
				code: "INVALID_TOKEN",
			});
		}
		expect((await me(other.sessionId)).status).toBe(200);
	});

	it("activates an account that was created without a password", async () => {
		const email = "invited@test.com";
		await api.datrix.create("user", { email, name: "Invited" });
		expect((await api.login(email, OLD)).status).toBe(401);

		await reset({ token: await requestToken(email), password: NEW });
		await expectPassword(email, NEW, OLD);
	});
});

describe("password reset with other options", () => {
	it("is refused without a mail callback", async () => {
		const other = await startAuthApi("password-reset-off");
		try {
			await other.register("a@test.com", OLD);
			const answer = await other.post("/api/auth/forgot-password", {
				email: "a@test.com",
			});
			expect(answer).toMatchObject({ status: 403, code: "FORBIDDEN" });
			expect((await other.authRecord("a@test.com"))!.resetToken).toBeNull();
		} finally {
			await other.stop();
		}
	});

	it("works with a session store that cannot find sessions by user", async () => {
		const memory = new MemorySessionStore();
		const store: SessionStore = {
			get: (id) => memory.get(id),
			set: (id, data) => memory.set(id, data),
			delete: (id) => memory.delete(id),
			cleanup: () => memory.cleanup(),
			clear: () => memory.clear(),
		};
		let token = "";
		const other = await startAuthApi("password-reset-store", {
			session: { store },
			passwordReset: {
				onForgotPassword: async (_user, value) => {
					token = value;
				},
			},
		});
		try {
			const email = "a@test.com";
			await other.register(email, OLD);
			await other.post("/api/auth/forgot-password", { email });
			const body = { token, password: NEW };
			const answer = await other.post("/api/auth/reset-password", body);
			expect(answer.status).toBe(200);
			expect((await other.login(email, NEW)).status).toBe(200);
		} finally {
			await other.stop();
		}
	});
});
