/**
 * Cascade Delete Tests
 *
 * Tests for delete behavior with relations
 *
 * Covers:
 * - Delete with nested where
 * - Bulk delete with relations
 *
 * For links and foreign keys see relation-write-matrix.test.ts.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	anyOrder,
	allRecords,
} from "../setup";

describe("Cascade Delete", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("cascade_delete");

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// ManyToMany Junction Cleanup
	// ==========================================================================

	// ==========================================================================
	// BelongsTo Orphan Behavior
	// ==========================================================================

	// ==========================================================================
	// Delete with Nested Where
	// ==========================================================================

	describe("Delete with Nested Where", () => {
		it("should delete records by nested relation filter", async () => {
			// Create orgs
			const activeOrg = await datrix.create("organization", {
				name: "Active Delete Org",
				country: "USA",
				isActive: true,
			});
			const inactiveOrg = await datrix.create("organization", {
				name: "Inactive Delete Org",
				country: "UK",
				isActive: false,
			});

			// Create users in each org
			await datrix.createMany("user", [
				{
					email: "active-org-user1@test.com",
					name: "Active 1",
					organization: activeOrg.id,
				},
				{
					email: "active-org-user2@test.com",
					name: "Active 2",
					organization: activeOrg.id,
				},
				{
					email: "inactive-org-user@test.com",
					name: "Inactive",
					organization: inactiveOrg.id,
				},
			]);

			// Delete users in inactive org
			const deleted = await datrix.deleteMany("user", {
				organization: { isActive: false },
			});

			expect(deleted).toHaveLength(1);
			expect(deleted[0].name).toBe("Inactive");

			// Users in active org should remain
			const remaining = await datrix.findMany("user", {
				where: { organization: { id: activeOrg.id } },
			});
			expect(anyOrder(remaining)).toEqual(["Active 1", "Active 2"]);
		});

		it("should delete by deep nested where", async () => {
			// Setup hierarchy
			const country = await datrix.create("organization", {
				name: "Deep Delete Org",
				country: "Germany",
			});

			const dept = await datrix.create("department", {
				name: "Deep Delete Dept",
				code: "DEEP",
				organization: country.id,
			});

			await datrix.createMany("user", [
				{ email: "deep1@test.com", name: "Deep User 1", department: dept.id },
				{ email: "deep2@test.com", name: "Deep User 2", department: dept.id },
			]);

			// Delete users where department's org is in Germany
			const deleted = await datrix.deleteMany("user", {
				department: {
					organization: { country: "Germany" },
				},
			});

			expect(anyOrder(deleted)).toEqual(["Deep User 1", "Deep User 2"]);
			expect(
				await datrix.count("user", { name: { $like: "Deep User%" } }),
			).toBe(0);
		});
	});

	// ==========================================================================
	// Bulk Delete Scenarios
	// ==========================================================================

	describe("Bulk Delete Scenarios", () => {
		it("should delete posts and clean all tag junctions", async () => {
			// Create shared resources
			const category = await datrix.create("category", {
				name: "Bulk Post Cat",
				slug: "bulk-post-cat",
			});
			const author = await datrix.create("user", {
				email: "bulk-post-author@test.com",
				name: "Bulk Post Author",
			});
			const tags = await datrix.createMany("tag", [
				{ name: "Bulk Tag A", color: "#AAAAAA" },
				{ name: "Bulk Tag B", color: "#BBBBBB" },
			]);

			// Create multiple posts with per-post tags (bulk insert shares one
			// relation set across all items, so create them individually)
			await datrix.create("post", {
				title: "Bulk Delete Post 1",
				content: "Content",
				slug: "bulk-del-1",
				isPublished: false,
				author: author.id,
				category: category.id,
				tags: { connect: tags.map((t) => t.id) },
			});
			await datrix.create("post", {
				title: "Bulk Delete Post 2",
				content: "Content",
				slug: "bulk-del-2",
				isPublished: false,
				author: author.id,
				category: category.id,
				tags: { connect: [tags[0].id] },
			});

			const before = await allRecords(datrix);
			const filled = Object.keys(before).filter((name) => before[name]!.length);

			// Delete all unpublished posts
			const deleted = await datrix.deleteMany("post", { isPublished: false });
			expect(anyOrder(deleted, "slug")).toEqual(["bulk-del-1", "bulk-del-2"]);

			// Only the posts and their links to tags are gone
			const after = await allRecords(datrix);
			const links = datrix
				.getAllSchemas()
				.filter((schema) => schema._isJunctionTable)
				.map((schema) => schema.name)
				.filter((name) => filled.includes(name));
			expect(links).toHaveLength(1);
			expect(before[links[0]!]).toHaveLength(3);
			expect(after).toEqual({ ...before, post: [], [links[0]!]: [] });
		});
	});

	// ==========================================================================
	// Self-Referencing Delete
	// ==========================================================================

	describe("Self-Referencing Delete", () => {
		it("should delete parent category and keep its children", async () => {
			const parent = await datrix.create("category", {
				name: "SR Delete Parent",
				slug: "sr-delete-parent",
			});
			const child = await datrix.create("category", {
				name: "SR Delete Child",
				slug: "sr-delete-child",
				parent: parent.id,
			});

			await datrix.delete("category", parent.id);

			expect(await datrix.findById("category", parent.id)).toBeNull();
			expect(
				await datrix.findById("category", child.id, {
					populate: { parent: true },
				}),
			).toMatchObject({ slug: "sr-delete-child", parent: null });
		});

		it("should delete child without affecting parent", async () => {
			const parent = await datrix.create("category", {
				name: "SR Keep Parent",
				slug: "sr-keep-parent",
			});
			const child = await datrix.create("category", {
				name: "SR Delete Child 2",
				slug: "sr-delete-child-2",
				parent: parent.id,
			});

			await datrix.delete("category", child.id);

			expect(await datrix.findById("category", child.id)).toBeNull();
			expect(await datrix.findById("category", parent.id)).toEqual(parent);
		});

		it("should delete by parent filter", async () => {
			const parent = await datrix.create("category", {
				name: "Filter Parent",
				slug: "filter-parent",
			});

			await datrix.createMany("category", [
				{ name: "Filter Child 1", slug: "filter-child-1", parent: parent.id },
				{ name: "Filter Child 2", slug: "filter-child-2", parent: parent.id },
			]);

			// Delete all children of this parent
			const deleted = await datrix.deleteMany("category", {
				parent: { id: parent.id },
			});

			expect(anyOrder(deleted)).toEqual(["Filter Child 1", "Filter Child 2"]);

			// Parent should still exist
			const existingParent = await datrix.findById("category", parent.id);
			expect(existingParent).not.toBeNull();
		});
	});

	// ==========================================================================
	// Edge Cases
	// ==========================================================================

	describe("Edge Cases", () => {
		it("should handle delete of record with no relations", async () => {
			const role = await datrix.create("role", {
				name: "Isolated Role",
				level: 99,
			});

			const deleted = await datrix.delete("role", role.id);
			expect(deleted.name).toBe("Isolated Role");
		});

		it("should handle deleteMany returning empty when no match", async () => {
			const deleted = await datrix.deleteMany("organization", {
				name: "Absolutely Non Existent Organization Name 12345",
			});

			expect(deleted).toHaveLength(0);
		});

		it("should handle delete with complex $and/$or in where", async () => {
			await datrix.createMany("user", [
				{
					email: "complex-del-a@test.com",
					name: "Complex A",
					age: 20,
					isActive: true,
				},
				{
					email: "complex-del-b@test.com",
					name: "Complex B",
					age: 40,
					isActive: true,
				},
				{
					email: "complex-del-c@test.com",
					name: "Complex C",
					age: 30,
					isActive: false,
				},
			]);

			// Delete: (young AND active) OR (old AND active)
			const deleted = await datrix.deleteMany("user", {
				$or: [
					{ $and: [{ age: { $lt: 25 } }, { isActive: true }] },
					{ $and: [{ age: { $gt: 35 } }, { isActive: true }] },
				],
			});

			expect(anyOrder(deleted)).toEqual(["Complex A", "Complex B"]);
			expect(
				anyOrder(
					await datrix.findMany("user", {
						where: { name: { $like: "Complex%" } },
					}),
				),
			).toEqual(["Complex C"]);
		});
	});
});
