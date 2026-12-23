/**
 * Multi Update Tests
 *
 * Tests for datrix.updateMany(). Every test compares the whole table, so a
 * record that is missed or changed by mistake fails.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Datrix } from "@datrix/core";
import type { DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import { createTestConfig, getTmpDir, inOrder, setupTables } from "../setup";

const emails = (numbers: readonly number[]): string[] =>
	numbers.map((number) => `multi${number}@test.com`);

describe("Multi Update", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("multi_update");

	let orgId: DatrixId;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		const org = await datrix.create("organization", {
			name: "Multi Update Org",
			country: "USA",
		});
		orgId = org.id;
	});

	beforeEach(async () => {
		await datrix.deleteMany("user", {});
		await datrix.createMany("user", [
			{
				email: "multi1@test.com",
				name: "User 1",
				age: 25,
				isActive: true,
				organization: orgId,
			},
			{
				email: "multi2@test.com",
				name: "User 2",
				age: 30,
				isActive: true,
				organization: orgId,
			},
			{
				email: "multi3@test.com",
				name: "User 3",
				age: 35,
				isActive: false,
				organization: orgId,
			},
			{ email: "multi4@test.com", name: "User 4", age: 40, isActive: true },
			{ email: "multi5@test.com", name: "User 5", age: 45, isActive: false },
		]);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const allUsers = () => datrix.findMany("user", { orderBy: { email: "asc" } });

	/** Changes exactly the users with these numbers, and returns them */
	const expectUpdated = async (
		where: Record<string, unknown>,
		data: Record<string, unknown>,
		numbers: readonly number[],
	): Promise<void> => {
		const changed = emails(numbers);
		const before = await allUsers();
		const updated = await datrix.updateMany("user", where, data);

		const expected = before.map((user) =>
			changed.includes(user["email"] as string)
				? { ...user, ...data, updatedAt: expect.any(Date) }
				: user,
		);
		expect(await allUsers()).toEqual(expected);
		expect(
			[...updated].sort((a, b) =>
				String(a["email"]) < String(b["email"]) ? -1 : 1,
			),
		).toEqual(expected.filter((_, i) => numbers.includes(i + 1)));
	};

	describe("Basic Multi Update", () => {
		it("should update multiple records by simple where", async () => {
			await expectUpdated({ isActive: true }, { name: "Active" }, [1, 2, 4]);
		});

		it("should return empty array when no matches", async () => {
			await expectUpdated({ age: 999 }, { name: "No One" }, []);
		});

		it("should update single record when where matches one", async () => {
			await expectUpdated(
				{ email: "multi5@test.com" },
				{ name: "Updated User 5" },
				[5],
			);
		});
	});

	describe("Update with Operators", () => {
		it("should update with $gt operator", async () => {
			await expectUpdated({ age: { $gt: 35 } }, { isActive: false }, [4, 5]);
		});

		it("should update with $in operator", async () => {
			await expectUpdated(
				{ age: { $in: [25, 35] } },
				{ isActive: false },
				[1, 3],
			);
		});

		it("should update with $like operator", async () => {
			await expectUpdated(
				{ email: { $like: "%3@test.com" } },
				{ metadata: { source: "bulk-update" } },
				[3],
			);
		});
	});

	describe("Update with Complex Where", () => {
		it("should update with $and", async () => {
			await expectUpdated(
				{ $and: [{ isActive: false }, { age: { $gte: 40 } }] },
				{ name: "Inactive Senior" },
				[5],
			);
		});

		it("should update with $or", async () => {
			await expectUpdated(
				{ $or: [{ age: 25 }, { age: 45 }] },
				{ metadata: { ageGroup: "extreme" } },
				[1, 5],
			);
		});

		it("should update with implicit AND", async () => {
			await expectUpdated(
				{ isActive: true, age: { $gte: 30 } },
				{ name: "Older Active" },
				[2, 4],
			);
		});
	});

	describe("Update with Relation Where", () => {
		it("should update by belongsTo relation id", async () => {
			await expectUpdated(
				{ organization: { id: orgId } },
				{ name: "Org Member" },
				[1, 2, 3],
			);
		});

		it("should update by belongsTo relation field", async () => {
			await expectUpdated(
				{ organization: { name: "Multi Update Org" } },
				{ metadata: { fromOrg: true } },
				[1, 2, 3],
			);
		});

		it("should combine relation and field filters", async () => {
			await expectUpdated(
				{ organization: { id: orgId }, age: { $lt: 35 } },
				{ name: "Young Org Member" },
				[1, 2],
			);
		});
	});

	describe("Update All", () => {
		it("should update all records with empty where", async () => {
			await expectUpdated({}, { isActive: true }, [1, 2, 3, 4, 5]);
		});
	});

	describe("Return Values", () => {
		it("should return records that no longer match the filter", async () => {
			await expectUpdated({ age: 25 }, { age: 26 }, [1]);
		});

		it("should update updatedAt timestamp", async () => {
			const before = await allUsers();
			// Small delay to ensure timestamp difference
			await new Promise((r) => setTimeout(r, 10));

			await datrix.updateMany("user", { age: 25 }, { name: "Timestamp Test" });

			const after = await allUsers();
			const time = (user: object) =>
				(user as { updatedAt: Date }).updatedAt.getTime();
			expect(time(after[0]!)).toBeGreaterThan(time(before[0]!));
			expect(after.slice(1)).toEqual(before.slice(1));
		});

		it("should return records with populate", async () => {
			const updated = await datrix.updateMany(
				"user",
				{ organization: { id: orgId } },
				{ name: "Populated Update" },
				{ populate: { organization: { select: "*" } } },
			);

			expect(inOrder(updated, "email").sort()).toEqual(emails([1, 2, 3]));
			expect(updated).toMatchObject(
				Array(3).fill({
					name: "Populated Update",
					organization: { id: orgId, name: "Multi Update Org" },
				}),
			);
		});
	});

	describe("Edge Cases", () => {
		it("should handle large batch update", async () => {
			const before = await allUsers();
			await datrix.createMany(
				"user",
				Array.from({ length: 50 }, (_, i) => ({
					email: `bulkupdate${i}@test.com`,
					name: `Bulk User ${i}`,
					age: 20 + (i % 30),
				})),
			);

			const updated = await datrix.updateMany(
				"user",
				{ email: { $like: "bulkupdate%@test.com" } },
				{ isActive: false },
			);

			expect(updated).toHaveLength(50);
			expect(
				await datrix.count("user", {
					email: { $like: "bulkupdate%" },
					isActive: false,
				}),
			).toBe(50);
			expect(
				await datrix.findMany("user", {
					where: { email: { $like: "multi%" } },
					orderBy: { email: "asc" },
				}),
			).toEqual(before);
		});
	});
});
