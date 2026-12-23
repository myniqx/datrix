/** Queries the API cannot understand are errors of the client: 400, not 500 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startAuthApi, type AuthApi } from "./data/auth-api";

let api: AuthApi;
beforeAll(async () => {
	api = await startAuthApi("invalid-queries");
	await api.register("query@test.com", "password-1");
});
afterAll(() => api.stop());

const get = (query: string) => api.call(`/api/users?${query}`);
const query = (body: Record<string, unknown>) =>
	api.post("/api/users/query", body);
const nest = (key: string, times: number, inner: unknown): any =>
	times === 0 ? inner : { [key]: nest(key, times - 1, inner) };

describe("query string", () => {
	it.each([
		["where[0]=a", "ARRAY_INDEX_ERROR"],
		["where[name][0]=a", "ARRAY_INDEX_ERROR"],
		["where[$or][x][name]=a", "ARRAY_INDEX_ERROR"],
		["where[$or][00][name]=a", "ARRAY_INDEX_ERROR"],
		["where[$or][1][name]=a", "CONSECUTIVE_INDEX_ERROR"],
		["where[$or][0][name]=a&where[$or][2][name]=b", "CONSECUTIVE_INDEX_ERROR"],
		["where[name][$in][5]=a", "CONSECUTIVE_INDEX_ERROR"],
		["where[$or][0]=null", "INVALID_VALUE"],
		["where[$not]=null", "INVALID_VALUE"],
		["where[$not]=text", "INVALID_VALUE"],
		["where[name]=a&where[name][$ne]=b", "INVALID_SYNTAX"],
		["where[name][$ne]=b&where[name]=a", "INVALID_SYNTAX"],
		["where[name]=null&where[name][$ne]=b", "INVALID_SYNTAX"],
		["page=0", "INVALID_PAGINATION"],
		["page=2abc", "INVALID_PAGINATION"],
		["page=1.5", "INVALID_PAGINATION"],
		["page=1&page=2", "INVALID_PAGINATION"],
		["pageSize=1e3", "INVALID_PAGINATION"],
		["pageSize=-1", "INVALID_PAGINATION"],
		["pageSize=101", "MAX_VALUE_VIOLATION"],
		["page=1000001", "PAGE_OUT_OF_RANGE"],
		["limit=5", "UNKNOWN_PARAMETER"],
		["offset=5", "UNKNOWN_PARAMETER"],
	])("refuses %s", async (value, code) => {
		expect(await get(value)).toMatchObject({ status: 400, code });
	});

	it("refuses conditions and relations that are nested too deeply", async () => {
		for (const [part, times] of [
			["[$and][0]", 11],
			["[$not]", 11],
			["[$not]", 3000],
			["[name]", 3000],
		] as const) {
			const answer = await get(`where${part.repeat(times)}[name]=a`);
			expect(answer).toMatchObject({ status: 400, code: "MAX_DEPTH_EXCEEDED" });
		}
		const populate = "populate[posts]" + "[populate][posts]".repeat(5);
		expect(await get(`${populate}=*`)).toMatchObject({
			status: 400,
			code: "MAX_DEPTH_EXCEEDED",
		});
	});

	it("reads relations at very large indexes without delay", async () => {
		const start = Date.now();
		const answer = await get("populate[90000000]=b&populate[7]=a");
		expect(answer).toMatchObject({ status: 400, code: "INVALID_FIELD" });
		// In the order of the indexes
		expect(answer.body["error"].received).toBe("a");
		expect(Date.now() - start).toBeLessThan(500);
	});
});

describe("names of built-in properties as relations", () => {
	const shared = Object.prototype as Record<string, unknown>;
	const names = ["fields", "populate", "isWildcard"];
	afterEach(() => names.forEach((name) => delete shared[name]));

	it.each(["__proto__", "constructor", "prototype"])(
		"refuses %s and changes nothing outside of the request",
		async (name) => {
			for (const value of [
				`populate[${name}]=*`,
				`populate[${name}][fields]=a`,
				`populate[posts][populate]=${name}`,
				`populate[posts][populate][${name}]=*`,
				`populate[posts][populate][${name}][fields]=a`,
				`populate[posts][populate][${name}][populate][a]=*`,
			]) {
				expect(await get(value)).toMatchObject({
					status: 400,
					code: "INVALID_FIELD_NAME",
				});
			}
			for (const key of names) expect(shared).not.toHaveProperty(key);
		},
	);
});

describe("query body", () => {
	it.each([
		[{ page: "1" }, "INVALID_PAGINATION"],
		[{ pageSize: 1.5 }, "INVALID_PAGINATION"],
		[{ pageSize: 101 }, "MAX_VALUE_VIOLATION"],
		[{ limit: 5 }, "UNKNOWN_PARAMETER"],
		[{ populate: { posts: { limit: 0 } } }, "INVALID_PAGINATION"],
		[{ populate: { posts: { limit: "5" } } }, "INVALID_PAGINATION"],
		[{ populate: { posts: { offset: -1 } } }, "INVALID_PAGINATION"],
		[{ populate: { posts: 5 } }, "INVALID_VALUE_TYPE"],
		[{ where: { $or: { name: "a" } } }, "INVALID_VALUE_TYPE"],
		[{ where: { $or: [null] } }, "INVALID_VALUE"],
		[{ where: { $not: null } }, "INVALID_VALUE"],
		[{ where: { $not: [{ name: "a" }] } }, "INVALID_VALUE"],
		[{ where: nest("$not", 11, { name: "a" }) }, "MAX_DEPTH_EXCEEDED"],
		[{ where: nest("name", 3000, "a") }, "MAX_DEPTH_EXCEEDED"],
	])("refuses body %#", async (body, code) => {
		expect(await query(body)).toMatchObject({ status: 400, code });
	});

	it("still accepts ten levels of conditions", async () => {
		const where = nest("$not", 10, { email: { $eq: "query@test.com" } });
		const answer = await query({ where });
		expect(answer.status).toBe(200);
		expect(answer.body["data"]).toHaveLength(1);
		const inUrl = `where${"[$not]".repeat(10)}[email][$eq]=query@test.com`;
		expect((await get(inUrl)).body["data"]).toEqual(answer.body["data"]);
	});
});
