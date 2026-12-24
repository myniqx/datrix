/** What filters and sorting reveal about fields the caller may not read */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	defineSchema,
	type DatrixId,
	type PermissionContext,
} from "@datrix/core";
import { JwtStrategy } from "../src/auth/jwt";
import { startAuthApi, type AuthApi } from "./data/auth-api";
import {
	roles,
	seedTestAuthUsers,
	testJwtSecret,
	testUsers,
	type TestRoles,
} from "./data/config-auth";

type Caller = TestRoles | "anonymous";

let calls = 0;
const isOwn = ({ user, record }: PermissionContext) => {
	calls++;
	return user !== undefined && record?.["owner"] === user.role;
};

const fields = {
	owner: { type: "string" },
	email: {
		type: "string",
		unique: true,
		maxLength: 100,
		permission: { read: ["admin", isOwn] },
	},
	phone: { type: "string", permission: { read: ["admin", isOwn] } },
	salary: { type: "number", permission: { read: ["admin", "editor"] } },
	internal: { type: "string", permission: { read: false } },
} as const;

const schemas = [
	defineSchema({
		name: "user",
		fields: { name: { type: "string" }, email: { type: "string" } },
	}),
	defineSchema({
		name: "member",
		fields: {
			...fields,
			boss: { type: "relation", kind: "belongsTo", model: "member" },
			secretBoss: {
				type: "relation",
				kind: "belongsTo",
				model: "member",
				permission: { read: ["admin"] },
			},
			notes: { type: "relation", kind: "hasMany", model: "note" },
		},
	}),
	defineSchema({
		name: "note",
		fields: {
			text: { type: "string" },
			hidden: { type: "string", permission: { read: ["admin"] } },
			member: { type: "relation", kind: "belongsTo", model: "member" },
		},
	}),
	/** More records than functions are called for */
	defineSchema({ name: "crowd", fields }),
];

const mail = (owner: string) => `${owner}@firm.test`;

describe("Filters and sorting by restricted fields", () => {
	let api: AuthApi;
	const tokens = {} as Record<TestRoles, string>;
	const ids = {} as Record<TestRoles, DatrixId>;

	const ask = (caller: Caller, url: string) =>
		api.call(`/api/${url}`, {
			...(caller !== "anonymous" && { token: tokens[caller] }),
		});
	/** Owners in the order of the answer, and the total */
	const list = async (caller: Caller, url: string) => {
		const answer = await ask(caller, url);
		expect(answer.status, answer.text).toBe(200);
		const { data, meta } = answer.body as {
			data: { owner: string }[];
			meta: { total: number; totalPages: number };
		};
		return { owners: data.map(({ owner }) => owner), total: meta.total };
	};
	const NOTHING = { owners: [], total: 0 };
	const only = (...owners: string[]) => ({ owners, total: owners.length });

	beforeAll(async () => {
		api = await startAuthApi("query-permissions", {}, schemas);
		await seedTestAuthUsers(api.datrix);
		const jwt = new JwtStrategy({
			secret: testJwtSecret,
			expiresIn: "1h",
			algorithm: "HS256",
		});
		const { raw } = api.datrix;
		for (const [index, role] of roles.entries()) {
			tokens[role] = await jwt.sign({ userId: testUsers[role].id, role });
			const { id } = await raw.create("member", {
				owner: role,
				email: mail(role),
				phone: `555-${index}`,
				salary: 100 * (index + 1),
				internal: "x",
				...(role !== "admin" && { boss: ids.admin, secretBoss: ids.admin }),
			});
			ids[role] = id;
			await raw.create("note", { text: role, hidden: role, member: id });
		}
		await raw.createMany(
			"crowd",
			Array.from({ length: 1001 }, (_, index) => ({
				owner: roles[index] ?? "nobody",
				email: mail(roles[index] ?? String(index)),
				phone: `555-${index}`,
			})),
		);
	}, 60_000);

	afterAll(() => api.stop());

	describe("by role", () => {
		it.each([
			"members?where[salary][$gt]=1",
			"members?where[salary][$gt]=100000",
			"members?where[$or][0][salary][$gt]=1&where[$or][1][owner]=guest",
			"members?where[$not][salary][$gt]=1",
			"members?where[$and][0][salary]=100",
			"members?sort=-salary",
			"members?sort=owner,salary",
			"members?where[internal]=x",
			"members?where[secretBoss][$notNull]=true",
			"members?where[secretBoss][owner]=admin",
			"members?where[boss][salary][$gt]=1",
			"members?where[notes][hidden]=guest",
			"notes?where[member][boss][salary]=100",
		])("a guest learns nothing from %s", async (url) => {
			for (const caller of ["guest", "anonymous"] as const) {
				const answer = await ask(caller, url);
				expect(answer.status, answer.text).toBe(200);
				expect(answer.body).toMatchObject({
					data: [],
					meta: { total: 0, totalPages: 0 },
				});
			}
		});

		it("works for roles that may read the field", async () => {
			expect(await list("editor", "members?where[salary][$gte]=300")).toEqual(
				only("user", "guest"),
			);
			expect(await list("admin", "members?sort=-salary&pageSize=2")).toEqual({
				owners: ["guest", "user"],
				total: 4,
			});
			expect(
				await list("admin", "members?where[secretBoss][owner]=admin"),
			).toMatchObject({ total: 3 });
		});

		it("does not restrict `read: false` less for an admin", async () => {
			expect(await list("admin", "members?where[internal]=x")).toEqual(NOTHING);
		});
	});

	describe("by function", () => {
		it("finds the own record, and no other", async () => {
			for (const caller of ["editor", "user", "guest"] as const) {
				for (const owner of roles) {
					expect(
						await list(caller, `members?where[email]=${mail(owner)}`),
					).toEqual(owner === caller ? only(owner) : NOTHING);
				}
			}
			expect(
				await list("anonymous", `members?where[email]=${mail("guest")}`),
			).toEqual(NOTHING);
		});

		it("answers a hit and a miss on other records alike", async () => {
			const own = `where[$or][0][id]=${ids.guest}`;
			for (const pages of ["", "&pageSize=1", "&pageSize=1&sort=owner"]) {
				const [hit, miss] = await Promise.all(
					["admin", "nobody"].map((start) =>
						ask(
							"guest",
							`members?${own}&where[$or][1][email][$startsWith]=${start}${pages}`,
						),
					),
				);
				expect(hit!.text).toBe(miss!.text);
				expect(hit!.body["meta"]).toMatchObject({ total: 1, page: 1 });
				expect(hit!.body["data"]).toHaveLength(1);
			}
		});

		it("sorts and negates only over the own records", async () => {
			expect(await list("guest", "members?sort=email")).toEqual(only("guest"));
			expect(await list("guest", "members?where[email][$ne]=nobody")).toEqual(
				only("guest"),
			);
			expect(
				await list("guest", `members?where[$not][email]=${mail("guest")}`),
			).toEqual(NOTHING);
		});

		it("pages over what is left", async () => {
			const url = "members?where[phone][$startsWith]=555&pageSize=1&page=";
			expect(await list("guest", `${url}1`)).toEqual(only("guest"));
			expect(await list("guest", `${url}2`)).toEqual({ owners: [], total: 1 });
			expect(await list("admin", `${url}2`)).toEqual({
				owners: ["editor"],
				total: 4,
			});
		});

		it("does not ask the function for a role that may read", async () => {
			calls = 0;
			await list("admin", "members?where[email][$contains]=firm");
			expect(calls).toBe(0);
		});

		it("only leaves out the field if it is not in the filter", async () => {
			const answer = await ask("guest", "members?where[owner]=admin");
			expect(answer.body["data"]).toHaveLength(1);
			expect(answer.body["data"][0]).not.toHaveProperty("email");
		});

		it("does not decide for related records", async () => {
			for (const owner of ["admin", "nobody"]) {
				expect(
					await list("guest", `members?where[boss][email]=${mail(owner)}`),
				).toEqual(NOTHING);
			}
		});
	});

	describe("in populate, which only a query in the body can filter", () => {
		const populated = async (caller: TestRoles, populate: object) => {
			const answer = await api.call("/api/members/query", {
				method: "POST",
				token: tokens[caller],
				body: { where: { owner: "guest" }, populate },
			});
			expect(answer.status, answer.text).toBe(200);
			expect(answer.body["data"]).toHaveLength(1);
			return answer.body["data"][0];
		};

		it.each<[object, object]>([
			[{ boss: { where: { salary: { $gt: 1 } } } }, { boss: null }],
			[
				{ boss: { where: { email: { $startsWith: "admin" } } } },
				{ boss: null },
			],
			[{ notes: { where: { hidden: "guest" } } }, { notes: [] }],
			[{ notes: { orderBy: ["-hidden"], limit: 1 } }, { notes: [] }],
			[
				{ notes: { orderBy: [{ field: "hidden", direction: "asc" }] } },
				{ notes: [] },
			],
			[
				{ notes: { populate: { member: { where: { salary: 400 } } } } },
				{ notes: [{ text: "guest", member: null }] },
			],
		])("%j gives an empty relation", async (populate, expected) => {
			expect(await populated("guest", populate)).toMatchObject(expected);
		});

		it("works for readable fields and roles that may read", async () => {
			expect(
				await populated("guest", { notes: { where: { text: "guest" } } }),
			).toMatchObject({ notes: [{ text: "guest" }] });
			expect(
				await populated("admin", {
					notes: { where: { hidden: "guest" }, orderBy: ["hidden"] },
				}),
			).toMatchObject({ notes: [{ hidden: "guest" }] });
		});
	});

	describe("in a table with more than 1000 records", () => {
		it("finds the exact value of a unique field", async () => {
			calls = 0;
			expect(
				await list("guest", `crowds?where[email]=${mail("guest")}`),
			).toEqual(only("guest"));
			expect(
				await list("guest", `crowds?where[email]=${mail("admin")}`),
			).toEqual(NOTHING);
			expect(calls).toBeLessThan(5);
		});

		it.each([
			"where[phone]=555-3",
			"where[phone]=none",
			"where[email][$ne]=x",
			`where[$or][0][email]=${mail("guest")}&where[$or][1][owner]=guest`,
			"where[owner][$ne]=x&where[phone]=555-3",
			"sort=email",
		])("refuses %s, whatever it would find", async (query) => {
			calls = 0;
			const answer = await ask("guest", `crowds?${query}`);
			expect(answer.status, answer.text).toBe(400);
			expect(answer.code).toBe("PERMISSION_SCAN_EXCEEDED");
			expect(calls).toBe(0);
		});

		it("works if other conditions leave few records", async () => {
			expect(
				await list("guest", "crowds?where[owner]=guest&where[phone]=555-3"),
			).toEqual(only("guest"));
			expect(await list("admin", "crowds?where[phone]=555-3")).toEqual(
				only("guest"),
			);
		});
	});

	it("applies to a query in the body", async () => {
		const query = (where: object) =>
			api.call("/api/members/query", {
				method: "POST",
				token: tokens.guest,
				body: { where },
			});
		expect((await query({ salary: 100 })).body["meta"].total).toBe(0);
		expect((await query({ email: mail("guest") })).body["meta"].total).toBe(1);
		expect((await query({ email: mail("admin") })).body["meta"].total).toBe(0);
	});
});
