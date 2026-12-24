/** Emails of accounts ignore case, except those older versions stored as typed */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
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
	it("opens an account with capitals with its own spelling", async () => {
		const { id } = await oldAccount("Carl@Test.com");
		expect(await loginId("Carl@Test.com")).toBe(id);
		expect(await loginId("Carl@Test.com", OTHER)).toBe(401);
		expect(await loginId("carl@test.com")).toBe(401);
		expect((await api.register("Carl@Test.com", OTHER)).status).toBe(409);

		await forgot("carl@test.com");
		expect(mails).toHaveLength(0);
		await forgot("Carl@Test.com");
		expect(mails).toMatchObject([{ email: "Carl@Test.com" }]);
		const reset = { token: mails[0]!.token, password: OTHER };
		await api.post("/api/auth/reset-password", reset);
		expect(await loginId("Carl@Test.com", OTHER)).toBe(id);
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

	it("does not take characters of an email for wildcards", async () => {
		await api.register("fa_b@test.com", PASSWORD);
		for (const email of ["fa%", "%", "____@test.com", "f__b@test.com", ".*"]) {
			expect(await loginId(email)).toBe(401);
			await forgot(email);
		}
		expect(mails).toHaveLength(0);
		expect((await api.register("faxb@test.com", PASSWORD)).status).toBe(201);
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
		const emails = ["Many1@Test.com", "Many2@Test.com"];
		const users = await api.datrix.createMany(
			"user",
			emails.map((email) => ({ email })),
		);
		expect(users.map((user) => user["email"]).sort()).toEqual(emails);
		for (const user of users) {
			expect((await authOf(user.id))!.email).toBe(
				String(user["email"]).toLowerCase(),
			);
		}

		const data = { email: "Upsert@test.com", name: "Upsert" };
		const options = { conflictOn: ["email"], update: ["name"] };
		for (let round = 0; round < 2; round++) {
			await api.datrix.upsert("user", data, options as never);
			expect(await storedEmails(data.email)).toEqual(["upsert@test.com"]);
		}
	});

	it("creates one account for users that differ only in case", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await api.datrix.createMany("user", [
			{ email: "Hans@test.com" },
			{ email: "hans@test.com" },
		]);
		expect(await storedEmails("hans@test.com")).toEqual(["hans@test.com"]);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("lowers a changed email", async () => {
		const user = await api.datrix.create("user", { email: "ida@test.com" });
		await api.datrix.update("user", user.id, { email: "Ida.New@test.com" });
		expect((await authOf(user.id))!.email).toBe("ida.new@test.com");
	});

	it("follows a changed email that is not in the result", async () => {
		const { datrix } = api;
		const user = await datrix.create("user", { email: "omit@test.com" });
		const change = (email: string) => ({ email, name: "Omit" });

		await datrix.update("user", user.id, change("omit-1@test.com"), {
			noReturning: true,
		});
		expect((await authOf(user.id))!.email).toBe("omit-1@test.com");

		await datrix.update("user", user.id, change("omit-2@test.com"), {
			select: ["id"],
		});
		expect((await authOf(user.id))!.email).toBe("omit-2@test.com");
	});

	it("leaves old accounts alone when the address stays the same", async () => {
		const upper = await oldAccount("Jan@test.com", PASSWORD);
		const lower = await oldAccount("jan@test.com", OTHER);
		const data = { email: "Jan@test.com", name: "Jan" };
		await api.datrix.update("user", upper.userId, data);
		expect(await loginId("Jan@test.com", PASSWORD)).toBe(upper.id);
		expect(await loginId("jan@test.com", OTHER)).toBe(lower.id);
	});

	it("does not give a user the email of another account", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { id, userId } = await oldAccount("Kim@test.com");
		// Emails of users are unique here as well
		await api.datrix.raw.update("user", userId, { email: "k@test.com" });
		const user = await api.datrix.create("user", { email: "lea@test.com" });
		await api.datrix.update("user", user.id, { email: "Kim@test.com" });
		expect(warn).toHaveBeenCalledTimes(1);
		expect(await loginId("Kim@test.com")).toBe(id);
		expect((await authOf(user.id))!.email).toBe("lea@test.com");
	});

	it("lowers the email of authentication records", async () => {
		const { id } = await oldAccount("Mia@test.com");
		await api.datrix.update("authentication", id, { email: "Mia2@test.com" });
		expect(await storedEmails("mia2@test.com")).toEqual(["mia2@test.com"]);
	});
});

describe("the script in the docs that lowers old accounts", () => {
	/** Runs the code from the docs, with this database as its configuration */
	async function runScript() {
		const docs = fs.readFileSync(
			path.resolve(__dirname, "../../../datrix-web/src/docs/api/auth.mdx"),
			"utf8",
		);
		const code = docs
			.split("#### Lowering existing accounts")[1]!
			.split("```typescript\n")[1]!
			.split("```")[0]!
			.replace(/^import .*$/gm, "")
			.replace("await db.shutdown();", "");
		const { outputText } = ts.transpileModule(code, {
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.ESNext,
			},
		});
		const lines: unknown[][] = [];
		const log = { log: (...line: unknown[]) => lines.push(line) };
		const run = new Function(
			"datrix",
			"console",
			`return (async () => {${outputText}})()`,
		);
		await run(async () => api.datrix, log);
		return lines;
	}

	const everything = async () => ({
		accounts: await api.datrix.raw.findMany<AuthRecord>("authentication", {
			orderBy: ["id"],
			populate: { user: { select: ["id"] } },
		}),
		users: await api.datrix.raw.findMany("user", { orderBy: ["id"] }),
	});

	it("changes emails that do not clash, and nothing else", async () => {
		await api.datrix.raw.deleteMany("authentication", {});
		await api.datrix.raw.deleteMany("user", {});
		const nora = await oldAccount("Nora@Test.com");
		await oldAccount("Şule@test.com");
		await oldAccount("Otto@test.com", PASSWORD);
		await oldAccount("otto@test.com", OTHER);
		await oldAccount("Paul@test.com");
		await oldAccount("PAUL@test.com");
		await oldAccount("quinn@test.com");
		// More than one page
		const filler = await api.datrix.raw.createMany(
			"user",
			Array.from({ length: 1010 }, (_, index) => ({
				email: `filler${index}@test.com`,
			})),
		);
		await api.datrix.raw.createMany(
			"authentication",
			filler.map((user) => ({
				user: user.id,
				email: user["email"],
				password: "x",
				passwordSalt: "x",
				role: "user",
			})),
		);
		await oldAccount("Zoe@test.com");
		const before = await everything();

		const lines = await runScript();
		const listed = lines.map(([, accounts]) =>
			(accounts as AuthRecord[]).map(({ email }) => email).sort(),
		);
		expect(listed.sort()).toEqual([
			["Otto@test.com", "otto@test.com"],
			["PAUL@test.com", "Paul@test.com"],
		]);

		const lowered = ["Nora@Test.com", "Şule@test.com", "Zoe@test.com"];
		const after = await everything();
		expect(after).toEqual({
			users: before.users,
			accounts: before.accounts.map((account) =>
				lowered.includes(account.email)
					? { ...account, email: account.email.toLowerCase() }
					: account,
			),
		});
		expect(await loginId("NORA@test.com")).toBe(nora.id);
		expect(await loginId("Otto@test.com", PASSWORD)).not.toBe(401);

		await runScript();
		expect(await everything()).toEqual(after);
	});
});
