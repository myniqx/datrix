import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	defineSchema,
	type DatrixId,
	type IDatrix,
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

const isOwnUser = ({ user, record }: PermissionContext) =>
	user !== undefined && record?.id === user.user.id;

const isOwnProfile = async ({ user, id, datrix }: PermissionContext) =>
	user !== undefined &&
	(await (datrix as IDatrix).raw.findOne("profile", {
		id: id!,
		user: user.user.id,
	})) !== null;

const contexts: PermissionContext[] = [];

const schemas = [
	defineSchema({
		name: "user",
		fields: {
			name: { type: "string" },
			email: {
				type: "string",
				required: true,
				permission: { read: ["admin", isOwnUser] },
			},
		},
	}),
	defineSchema({
		name: "profile",
		fields: {
			user: { type: "relation", kind: "belongsTo", model: "user" },
			bio: { type: "string" },
			email: { type: "string", permission: { read: isOwnProfile } },
			salary: {
				type: "number",
				permission: { read: ["admin", "editor"], write: ["admin"] },
			},
			nickname: { type: "string", permission: { write: isOwnProfile } },
			internal: { type: "string", permission: { read: false, write: false } },
			document: {
				type: "file",
				permission: { read: ["admin"], write: ["admin", "editor"] },
			},
			gallery: {
				type: "file",
				multiple: true,
				permission: { read: ["admin"] },
			},
		},
		permission: { create: true, read: true, update: true, delete: ["admin"] },
	}),
	defineSchema({
		name: "media",
		fields: { key: { type: "string", required: true } },
	}),
	defineSchema({
		name: "probe",
		fields: {
			title: { type: "string" },
			value: {
				type: "string",
				permission: {
					read: (ctx) => {
						contexts.push(ctx);
						return true;
					},
				},
			},
		},
		permission: { create: true, read: true, update: true, delete: true },
	}),
];

describe("Field permissions over HTTP", () => {
	let api: AuthApi;
	let mediaId: DatrixId;
	const tokens = {} as Record<TestRoles, string>;
	const userIds = {} as Record<TestRoles, DatrixId>;
	const profileIds = {} as Record<TestRoles, DatrixId>;

	const request = (
		caller: Caller,
		url: string,
		method?: string,
		body?: Record<string, unknown>,
	) =>
		api.call(url, {
			...(method && { method }),
			...(body && { body }),
			...(caller !== "anonymous" && { token: tokens[caller] }),
		});
	const get = async (caller: Caller, url: string) => {
		const answer = await request(caller, url);
		expect(answer.status, answer.text).toBe(200);
		return answer.body["data"];
	};
	const update = (
		caller: Caller,
		owner: TestRoles,
		body: Record<string, unknown>,
	) => request(caller, `/api/profiles/${profileIds[owner]}`, "PATCH", body);
	const stored = (owner: TestRoles, populate = {}) =>
		api.datrix.raw.findById("profile", profileIds[owner], { populate });

	beforeAll(async () => {
		api = await startAuthApi("field-permissions", {}, schemas);
		const { raw } = api.datrix;
		// Shifts the ids, so that a profile never has the id of its user
		await raw.create("profile", { bio: "nobody" });

		await seedTestAuthUsers(api.datrix);
		mediaId = (await raw.create("media", { key: "contract.pdf" })).id;
		const jwt = new JwtStrategy({
			secret: testJwtSecret,
			expiresIn: "1h",
			algorithm: "HS256",
		});
		for (const role of roles) {
			const { id, email } = testUsers[role];
			tokens[role] = await jwt.sign({ userId: id, role });
			userIds[role] = (await raw.findOne("user", { email }))!.id;
			profileIds[role] = (
				await raw.create("profile", {
					user: userIds[role],
					bio: role,
					email,
					salary: 100,
					internal: "note",
					document: mediaId,
					gallery: [mediaId],
				})
			).id;
		}
	});

	afterAll(() => api.stop());

	describe("reading by role", () => {
		it.each<[Caller, boolean]>([
			["admin", true],
			["editor", true],
			["user", false],
			["guest", false],
			["anonymous", false],
		])("%s sees salary: %s", async (caller, visible) => {
			const one = await get(caller, `/api/profiles/${profileIds.user}`);
			expect("salary" in one).toBe(visible);
			for (const profile of await get(caller, "/api/profiles")) {
				expect("salary" in profile).toBe(visible);
			}
		});

		it("shows a field with `read: false` to nobody", async () => {
			for (const caller of [...roles, "anonymous"] as const) {
				const profile = await get(caller, `/api/profiles/${profileIds.user}`);
				expect(profile).toMatchObject({ bio: "user" });
				expect(profile).not.toHaveProperty("internal");
			}
		});

		it("does not return a denied field that the request selects", async () => {
			const url = `/api/profiles/${profileIds.user}?fields=bio,salary`;
			expect(await get("guest", url)).not.toHaveProperty("salary");
			expect(await get("editor", url)).toMatchObject({ salary: 100 });
		});
	});

	describe("reading by function: only the own email", () => {
		it.each(roles)("%s sees only the email of the own profile", async (me) => {
			for (const owner of roles) {
				const profile = await get(me, `/api/profiles/${profileIds[owner]}`);
				expect(profile.bio).toBe(owner);
				expect(profile.email).toBe(
					owner === me ? testUsers[owner].email : undefined,
				);
			}
		});

		it.each(roles)("%s sees only the own email in a list", async (me) => {
			const profiles = await get(me, "/api/profiles");
			expect(profiles).toHaveLength(roles.length + 1);
			expect(
				profiles.flatMap((p: { email?: string }) => p.email ?? []),
			).toEqual([testUsers[me].email]);
		});

		it("shows no email to anonymous requests", async () => {
			const answer = await request("anonymous", "/api/profiles?populate=user");
			expect(answer.status).toBe(200);
			expect(answer.text).not.toContain("@test.com");
		});

		it("decides for the populated record, not for the one around it", async () => {
			const profiles = await get("user", "/api/profiles?populate=user");
			const emails = profiles.flatMap(
				(p: { user: { email?: string } | null }) => p.user?.email ?? [],
			);
			expect(emails).toEqual([testUsers.user.email]);

			// The id in the URL is the one of the caller's user, the user behind it is not
			const foreign = roles.find(
				(role) => role !== "user" && profileIds[role] === userIds.user,
			);
			if (foreign !== undefined) {
				const profile = await get(
					"user",
					`/api/profiles/${profileIds[foreign]}?populate=user`,
				);
				expect(profile.user.id).toBe(userIds[foreign]);
				expect(profile.user).not.toHaveProperty("email");
			}
		});

		it("combines roles and functions: the admin sees all, others their own", async () => {
			const emails = async (caller: Caller) =>
				(await get(caller, "/api/users")).flatMap(
					(user: { email?: string }) => user.email ?? [],
				);
			expect((await emails("admin")).sort()).toEqual(
				roles.map((role) => testUsers[role].email).sort(),
			);
			expect(await emails("guest")).toEqual([testUsers.guest.email]);
			expect(await emails("anonymous")).toEqual([]);
		});

		it("works when only the field itself is selected", async () => {
			const users = await get("user", "/api/users?fields=email");
			expect(
				users.flatMap((user: { email?: string }) => user.email ?? []),
			).toEqual([testUsers.user.email]);
		});
	});

	describe("what a function receives", () => {
		it("gets the record, its id and the caller for each record", async () => {
			const created = [];
			for (const title of ["a", "b"]) {
				const answer = await request("editor", "/api/probes", "POST", {
					title,
					value: title,
				});
				expect(answer.status, answer.text).toBe(201);
				created.push(answer.body["data"].id);
			}

			contexts.length = 0;
			await get("user", "/api/probes");
			expect(contexts.map(({ id }) => id).sort()).toEqual([...created].sort());
			for (const { action, id, record, user } of contexts) {
				expect(action).toBe("read");
				expect(record).toMatchObject({ id, title: expect.any(String) });
				expect(user).toMatchObject({
					role: "user",
					user: { id: userIds.user },
				});
			}

			contexts.length = 0;
			await get("anonymous", `/api/probes/${created[0]}`);
			expect(contexts).toHaveLength(1);
			expect(contexts[0]!.user).toBeUndefined();
			expect(contexts[0]!.record).toMatchObject({ id: created[0] });
		});
	});

	describe("writing", () => {
		it.each<[Caller, number]>([
			["admin", 200],
			["editor", 403],
			["user", 403],
			["anonymous", 403],
		])("%s changes a salary: %i", async (caller, status) => {
			const before = await stored("guest");
			const answer = await update(caller, "guest", {
				bio: "changed",
				salary: 500,
			});
			expect(answer.status, answer.text).toBe(status);
			if (status === 403) {
				expect(answer.text).toContain("salary");
				expect(await stored("guest")).toEqual(before);
			} else {
				expect(await stored("guest")).toMatchObject({ salary: 500 });
				await update("admin", "guest", { bio: "guest", salary: 100 });
			}
		});

		it("lets a function allow only the own profile", async () => {
			expect((await update("user", "user", { nickname: "me" })).status).toBe(
				200,
			);
			for (const caller of ["admin", "guest", "anonymous"] as const) {
				const answer = await update(caller, "user", { nickname: "you" });
				expect(answer.status).toBe(403);
			}
			expect(await stored("user")).toMatchObject({ nickname: "me" });
		});

		it("refuses denied fields on create and writes nothing", async () => {
			const count = await api.datrix.raw.count("profile");
			const answer = await request("editor", "/api/profiles", "POST", {
				bio: "new",
				internal: "x",
				salary: 1,
			});
			expect(answer.status).toBe(403);
			expect(answer.text).toContain("internal");
			expect(answer.text).toContain("salary");
			expect(await api.datrix.raw.count("profile")).toBe(count);
		});

		it("does not return fields the writer may not read", async () => {
			const answer = await update("user", "guest", { bio: "guest" });
			expect(answer.status).toBe(200);
			expect(answer.body["data"]).toMatchObject({ bio: "guest" });
			for (const field of ["email", "salary", "internal", "document"]) {
				expect(answer.body["data"]).not.toHaveProperty(field);
			}
		});
	});

	describe("file fields", () => {
		const url = () =>
			`/api/profiles/${profileIds.user}?populate[document]=*&populate[gallery]=*`;

		it("shows the files to allowed roles", async () => {
			expect(await get("admin", url())).toMatchObject({
				document: { key: "contract.pdf" },
			});
		});

		it.each<Caller>(["editor", "user", "guest", "anonymous"])(
			"hides single and multiple files from %s",
			async (caller) => {
				const profile = await get(caller, url());
				expect(profile).not.toHaveProperty("document");
				expect(profile).not.toHaveProperty("gallery");
			},
		);

		it("checks who can link a file", async () => {
			for (const [caller, status] of [
				["user", 403],
				["anonymous", 403],
				["editor", 200],
				["admin", 200],
			] as const) {
				const answer = await update(caller, "guest", { document: mediaId });
				expect(answer.status, answer.text).toBe(status);
			}
		});

		it.each(["guest", "admin"] as const)(
			"does not know the foreign key: %s",
			async (caller) => {
				const answers = [
					await update(caller, "guest", { documentId: null }),
					await request(caller, "/api/profiles?fields=documentId"),
					await request(caller, "/api/profiles?sort=documentId"),
					await request(
						caller,
						`/api/profiles?where[documentId][$eq]=${mediaId}`,
					),
				];
				for (const answer of answers) {
					expect(answer.status, answer.text).toBe(400);
				}
				expect(
					(await stored("guest", { document: true }))!["document"],
				).toMatchObject({ id: mediaId });
			},
		);
	});
});
