/** Sessions: expiry, extension and removal */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemorySessionStore, SessionStrategy } from "../src/auth/session";

const MAX_AGE = 60;
let store: MemorySessionStore;
let sessions: SessionStrategy;

beforeEach(() => {
	vi.useFakeTimers();
	store = new MemorySessionStore();
	sessions = new SessionStrategy({ store, maxAge: MAX_AGE, checkPeriod: 100 });
});
afterEach(() => {
	sessions.stopCleanup();
	vi.useRealTimers();
});
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

describe("SessionStrategy", () => {
	it("refuses and removes a session after its time", async () => {
		const { id } = await sessions.create(1, "user");
		await pass(MAX_AGE - 1);
		expect(await sessions.validate(id)).toBe(true);
		// Being used does not extend it
		await pass(2);
		expect(await sessions.validate(id)).toBe(false);
		expect(await store.get(id)).toBeUndefined();
	});

	it("extends a session when it is refreshed, but not one that ended", async () => {
		const { id } = await sessions.create(1, "user");
		await pass(MAX_AGE - 1);
		await sessions.refresh(id);
		await pass(MAX_AGE - 1);
		expect(await sessions.validate(id)).toBe(true);
		await pass(2);
		await expect(sessions.refresh(id)).rejects.toThrow();
	});

	it("keeps the id and the time of creation when it is updated", async () => {
		const { id, createdAt } = await sessions.create(1, "user");
		await pass(1);
		const other = { role: "admin", id: "other", createdAt: new Date(0) };
		await sessions.update(id, other);
		expect(await sessions.get(id)).toMatchObject({
			id,
			createdAt,
			userId: 1,
			role: "admin",
		});
	});

	it("removes only sessions that ended when it cleans up", async () => {
		const old = await sessions.create(1, "user");
		sessions.startCleanup();
		await pass(50);
		const recent = await sessions.create(2, "user");
		await pass(51);
		expect(await store.get(old.id)).toBeUndefined();
		expect(await store.get(recent.id)).toBeDefined();

		sessions.stopCleanup();
		await pass(200);
		expect(await store.get(recent.id)).toBeDefined();
		await sessions.clear();
		expect(await store.get(recent.id)).toBeUndefined();
	});
});
