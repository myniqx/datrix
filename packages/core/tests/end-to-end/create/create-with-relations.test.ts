/**
 * Create with Relations Tests
 *
 * Tests for creating records with relation API
 *
 * Covers:
 * - Nested creates in nested creates
 * - Several kinds of relation in one record
 *
 * For each operation on each relation see relation-write-matrix.test.ts.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import {
	createTestConfig,
	getTmpDir,
	setupTables,
	invalid,
	expectRefused,
} from "../setup";

describe("Create with Relations", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("create_with_relations");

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
	// BelongsTo Relations
	// ==========================================================================

	// ==========================================================================
	// BelongsTo - Nested Create
	// ==========================================================================

	describe("BelongsTo - Nested Create", () => {
		it("should create with deep nested belongsTo chain", async () => {
			const user = await datrix.create(
				"user",
				{
					email: "deep-nested@test.com",
					name: "Deep Nested User",
					department: {
						create: {
							name: "Deep Nested Dept",
							code: "DND",
							organization: {
								create: {
									name: "Deep Nested Org",
									country: "France",
								},
							},
						},
					},
				},
				{ populate: { department: { populate: { organization: true } } } },
			);

			expect(user).toMatchObject({
				name: "Deep Nested User",
				department: {
					name: "Deep Nested Dept",
					organization: { name: "Deep Nested Org", country: "France" },
				},
			});
			expect(await datrix.count("department")).toBe(1);
			expect(await datrix.count("organization")).toBe(1);
		});
	});

	// ==========================================================================
	// ManyToMany - Connect
	// ==========================================================================

	// ==========================================================================
	// ManyToMany - Create
	// ==========================================================================

	// ==========================================================================
	// ManyToMany - Mixed Connect and Create
	// ==========================================================================

	// ==========================================================================
	// Complex Scenarios
	// ==========================================================================

	describe("Complex Scenarios", () => {
		it("should create post with all relation types", async () => {
			// Setup
			const org = await datrix.create("organization", {
				name: "Complex Org",
				country: "Japan",
			});

			const existingTag = await datrix.create("tag", {
				name: "ExistingComplexTag",
				color: "#AABBCC",
			});

			// Create post with:
			// - belongsTo author (nested create user with nested create dept/org)
			// - belongsTo category (nested create)
			// - manyToMany tags (mixed connect + create)
			const post = await datrix.create(
				"post",
				{
					title: "Complex Relations Post",
					content: "Testing all relation types",
					slug: "complex-relations-post",
					author: {
						create: {
							email: "complex-author@test.com",
							name: "Complex Author",
							organization: org.id,
						},
					},
					category: {
						create: {
							name: "Complex Category",
							slug: "complex-category",
						},
					},
					tags: {
						connect: [existingTag.id],
						create: [{ name: "NewComplexTag", color: "#DDEEFF" }],
					},
				},
				{
					populate: {
						author: {
							select: ["email"],
							populate: { organization: true },
						},
						category: true,
						tags: { orderBy: { name: "asc" } },
					},
				},
			);

			expect(post).toMatchObject({
				title: "Complex Relations Post",
				author: {
					email: "complex-author@test.com",
					organization: { id: org.id, name: "Complex Org" },
				},
				category: { name: "Complex Category", slug: "complex-category" },
				tags: [
					{ id: existingTag.id, name: "ExistingComplexTag" },
					{ name: "NewComplexTag", color: "#DDEEFF" },
				],
			});
		});
	});

	// ==========================================================================
	// Error Cases
	// ==========================================================================

	describe("Error Cases", () => {
		it("should fail when nested create has invalid data", async () => {
			await expectRefused(
				datrix,
				() =>
					datrix.create("department", {
						name: "Bad Nested Dept",
						code: "BND",
						organization: {
							create: {
								name: "A", // minLength is 2
								country: "USA",
							},
						},
					}),
				invalid(["name", "MIN_LENGTH"]),
			);
		});
	});

	// ==========================================================================
	// HasOne Relations
	// ==========================================================================
});
