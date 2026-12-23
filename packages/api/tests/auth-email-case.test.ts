/** Emails of accounts ignore case, also those older versions stored as typed */

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { startAuthApi, type AuthApi, type AuthRecord } from "./data/auth-api";

const PASSWORD = "password-1";
const OTHER = "password-2";

const mails: { email: string; token: string }[] = [];
let api: AuthApi;

beforeAll(async () => {
	api = await startAuthApi("auth-email-case", {
		defaultPermission: { create: true, read: true, update: true, delete: true },
		passwordReset: {
			onForgotPassword: async ({ email }, token) => {
				mails.push({ email, token });
			},
		},
	});
});
afterAll(() => api.stop());
afterEach(() => {
	mails.length = 0;
	vi.restoreAllMocks();
});

/** An account as older versions stored it: with the email as typed */
async function oldAccount(email: string, password = PASSWORD) {
	const { hash, salt } = await api.plugin
		.getAuthManager()!
		.hashPassword(password);
	const user = await api.datrix.raw.create("user", { email });
	const record = await api.datrix.raw.create<AuthRecord>("authentication", {
		user: user.id,
		email,
		password: hash,
		passwordSalt: salt,
		role: "user",
	});
	return { userId: user.id, id: record.id };
}

const forgot = (email: string) =>
	api.post("/api/auth/forgot-password", { email });

const authOf = (userId: string | number) =>
	api.datrix.raw.findOne<AuthRecord>("authentication", {
		user: { id: { $eq: userId } },
	});

/** The id of the account that this login opens */
async function loginId(email: string, password = PASSWORD) {
	const { status, body } = await api.login(email, password);
	return status === 200 ? body["data"].user.id : status;
}

/** Emails of all authentication records that differ only in case */
async function storedEmails(email: string) {
	const records = await api.datrix.raw.findMany<AuthRecord>("authentication");
	return records
		.map((record) => record.email)
		.filter((stored) => stored.toLowerCase() === email.toLowerCase())
		.sort();
}

describe("new accounts", () => {
	it("stores the email of the account and its user in lower case", async () => {
		const answer = await api.register("Ann@Test.com", PASSWORD);
		expect(answer.status).toBe(201);
		expect(answer.body["data"].user.email).toBe("ann@test.com");
		expect(await api.authRecord("ann@test.com")).not.toBeNull();
		expect(await api.datrix.raw.count("user", { email: "ann@test.com" })).toBe(
			1,
		);
	});

	it("finds the account in any spelling", async () => {
		const { body } = await api.register("Bob@test.com", PASSWORD);
		const { id } = body["data"].user;
		for (const email of ["Bob@test.com", "bob@test.com", "BOB@TEST.COM"]) {
			expect(await loginId(email)).toBe(id);
			expect(await loginId(email, OTHER)).toBe(401);
			expect((await forgot(email)).status).toBe(200);
			expect(mails.at(-1)!.email).toBe("bob@test.com");
			expect(await api.register(email, OTHER)).toMatchObject({
				status: 409,
				code: "CONFLICT",
			});
		}
		expect(mails).toHaveLength(3);
	});

	it("creates one account when two spellings register at once", async () => {
		for (let round = 0; round < 10; round++) {
			const emails = [`Race${round}@test.com`, `rACE${round}@test.com`];
			const answers = await Promise.all(
				emails.map((email) => api.register(email, PASSWORD)),
			);
			expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
			const email = `race${round}@test.com`;
			expect(await storedEmails(email)).toEqual([email]);
			expect(await api.datrix.raw.count("user", { email })).toBe(1);
			expect(await loginId(email)).not.toBe(401);
		}
	});
});

describe("accounts of older versions", () => {
	it("finds an account with capitals in any spelling", async () => {
		const { id } = await oldAccount("Carl@Test.com");
		for (const email of ["Carl@Test.com", "carl@test.com", "CARL@TEST.COM"]) {
			expect(await loginId(email)).toBe(id);
			expect(await loginId(email, OTHER)).toBe(401);
			expect((await api.register(email, OTHER)).status).toBe(409);
		}

		await forgot("carl@test.com");
		expect(mails).toMatchObject([{ email: "Carl@Test.com" }]);
		const { token } = mails[0]!;
		const reset = { token, password: OTHER };
		expect((await api.post("/api/auth/reset-password", reset)).status).toBe(
			200,
		);
		expect(await loginId("carl@test.com", OTHER)).toBe(id);
		expect(await storedEmails("carl@test.com")).toEqual(["Carl@Test.com"]);
	});

	it("keeps two accounts apart that differ only in case", async () => {
		const upper = await oldAccount("Dora@test.com", PASSWORD);
		const lower = await oldAccount("dora@test.com", OTHER);

		expect(await loginId("Dora@test.com", PASSWORD)).toBe(upper.id);
		expect(await loginId("Dora@test.com", OTHER)).toBe(401);
		expect(await loginId("dora@test.com", OTHER)).toBe(lower.id);
		expect(await loginId("dora@test.com", PASSWORD)).toBe(401);
		// Neither spelling: the one that new accounts have
		expect(await loginId("DORA@test.com", OTHER)).toBe(lower.id);

		for (const email of ["Dora@test.com", "dora@test.com"]) {
			await forgot(email);
			expect(mails.at(-1)!.email).toBe(email);
		}
		const body = { token: mails[0]!.token, password: "password-3" };
		await api.post("/api/auth/reset-password", body);
		expect(await loginId("Dora@test.com", "password-3")).toBe(upper.id);
		expect(await loginId("dora@test.com", OTHER)).toBe(lower.id);

		expect((await api.register("DORA@test.com", OTHER)).status).toBe(409);
	});

	it("does not guess between two accounts with capitals", async () => {
		const first = await oldAccount("Emil@test.com", PASSWORD);
		const second = await oldAccount("EMIL@test.com", OTHER);

		expect(await loginId("Emil@test.com", PASSWORD)).toBe(first.id);
		expect(await loginId("EMIL@test.com", OTHER)).toBe(second.id);
		expect(await loginId("emil@test.com", PASSWORD)).toBe(401);
		expect(await loginId("emil@test.com", OTHER)).toBe(401);
		expect((await forgot("emil@test.com")).status).toBe(200);
		expect(mails).toHaveLength(0);
		expect((await api.register("emil@test.com", OTHER)).status).toBe(409);
	});

	it("does not take characters of an email for wildcards", async () => {
		await oldAccount("FaXb@test.com");
		const { id } = await oldAccount("Fa_b@test.com");
		await oldAccount("Fa%c@test.com");

		expect(await loginId("fa_b@test.com")).toBe(id);
		expect(await loginId("fa%c@test.com")).not.toBe(401);
		for (const email of [
			"fa%b@test.com",
			"fa%",
			"%",
			"____@test.com",
			"f__b@test.com",
			"fa\\_b@test.com",
			"fa.b@test.com",
			".*",
		]) {
			expect(await loginId(email)).toBe(401);
			await forgot(email);
		}
		expect(mails).toHaveLength(0);
		expect((await api.register("fa_c@test.com", PASSWORD)).status).toBe(201);
	});

	it("answers an email of any length", async () => {
		const email = `${"a".repeat(50_000)}@test.com`;
		expect(await loginId(email)).toBe(401);
		expect((await forgot(email)).status).toBe(200);
	});
});

describe("Turkish letters", () => {
	it("lowers them the same way for every language", async () => {
		const { body } = await api.register("IŞIK@test.com", PASSWORD);
		const { id, email } = body["data"].user;
		expect(email).toBe("işik@test.com");
		expect(await loginId("IŞIK@test.com")).toBe(id);
		expect(await loginId("işik@test.com")).toBe(id);

		// ı is another letter than i, so this is another address
		expect(await loginId("ışık@test.com")).toBe(401);
		const other = await api.register("ışık@test.com", OTHER);
		expect(other.status).toBe(201);
		expect(await loginId("ışık@test.com", OTHER)).not.toBe(id);
		expect(await loginId("IŞIK@test.com")).toBe(id);
	});

	it("finds a new account with İ", async () => {
		const { body } = await api.register("İpek@test.com", PASSWORD);
		const { id } = body["data"].user;
		expect(await loginId("İpek@test.com")).toBe(id);
		expect(await loginId("İPEK@test.com")).toBe(id);
		expect(await loginId("ipek@test.com")).toBe(401);
		expect((await api.register("İpek@test.com", OTHER)).status).toBe(409);
	});

	it("finds old accounts", async () => {
		const sule = await oldAccount("ŞuleÇÖ@test.com");
		expect(await loginId("şuleçö@test.com")).toBe(sule.id);
		expect(await loginId("ŞULEÇÖ@test.com")).toBe(sule.id);
		expect(await loginId("suleco@test.com")).toBe(401);

		const isa = await oldAccount("İsa@test.com");
		expect(await loginId("İsa@test.com")).toBe(isa.id);
		expect(await loginId("isa@test.com")).toBe(401);
	});
});

describe("users the application writes", () => {
	it("keeps their email and lowers only the account", async () => {
		const user = await api.datrix.create("user", { email: "Gina@test.com" });
		expect((await api.datrix.raw.findById("user", user.id))!["email"]).toBe(
			"Gina@test.com",
		);
		expect((await authOf(user.id))!.email).toBe("gina@test.com");
	});

	it("lowers the accounts of createMany and upsert", async () => {
		for (const size of [2, 12]) {
			const emails = Array.from(
				{ length: size },
				(_, index) => `Many${size}-${index}@Test.com`,
			);
			const users = await api.datrix.createMany(
				"user",
				emails.map((email) => ({ email })),
			);
			for (const user of users) {
				expect(emails).toContain(user["email"]);
				expect((await authOf(user.id))!.email).toBe(
					String(user["email"]).toLowerCase(),
				);
			}
		}

		const data = { email: "Upsert@test.com", name: "Upsert" };
		const options = { conflictOn: ["email"], update: ["name"] };
		for (let round = 0; round < 2; round++) {
			await api.datrix.upsert("user", data, options as never);
			expect(await storedEmails(data.email)).toEqual(["upsert@test.com"]);
		}
	});

	it("creates no second account beside an old one", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await oldAccount("Hans@test.com");
		await api.datrix.create("user", { email: "hans@test.com" });
		expect(await storedEmails("hans@test.com")).toEqual(["Hans@test.com"]);

		const emails = ["HANS@test.com"];
		for (let index = 0; index < 11; index++) emails.push(`h${index}@test.com`);
		emails.push("H3@test.com");
		await api.datrix.createMany(
			"user",
			emails.map((email) => ({ email })),
		);
		expect(await storedEmails("hans@test.com")).toEqual(["Hans@test.com"]);
		expect(await storedEmails("h3@test.com")).toEqual(["h3@test.com"]);
		expect(warn).toHaveBeenCalledTimes(3);
	});

	it("lowers a changed email", async () => {
		const user = await api.datrix.create("user", { email: "ida@test.com" });
		await api.datrix.update("user", user.id, { email: "Ida.New@test.com" });
		expect((await authOf(user.id))!.email).toBe("ida.new@test.com");
	});

	it("leaves old accounts alone when the address stays the same", async () => {
		const upper = await oldAccount("Jan@test.com", PASSWORD);
		const lower = await oldAccount("jan@test.com", OTHER);
		const data = { email: "Jan@test.com", name: "Jan" };
		await api.datrix.update("user", upper.userId, data);
		expect(await loginId("Jan@test.com", PASSWORD)).toBe(upper.id);
		expect(await loginId("jan@test.com", OTHER)).toBe(lower.id);
	});

	it("does not give a user the email of an old account", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { id } = await oldAccount("Kim@test.com");
		const user = await api.datrix.create("user", { email: "lea@test.com" });
		await api.datrix.update("user", user.id, { email: "kim@test.com" });
		expect(warn).toHaveBeenCalledTimes(1);
		expect(await loginId("kim@test.com")).toBe(id);
		expect((await authOf(user.id))!.email).toBe("lea@test.com");
	});

	it("lowers the email of authentication records", async () => {
		const { id } = await oldAccount("Mia@test.com");
		await api.datrix.update("authentication", id, { email: "Mia2@test.com" });
		expect(await storedEmails("mia2@test.com")).toEqual(["mia2@test.com"]);
	});
});
