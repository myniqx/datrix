/**
 * Nested Where Tests
 *
 * Tests for filtering by related record fields (nested WHERE)
 *
 * Covers:
 * - Filter by belongsTo relation fields
 * - Filter by manyToMany relation fields
 * - Deep nested relation filtering
 * - Combine nested and local where
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import fs from "node:fs/promises";
import { createTestConfig, getTmpDir, setupTables } from "../setup";

describe("Nested Where", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("nested_where");

	// Store IDs for reference
	let orgs: { acme: number; tech: number };
	let depts: { eng: number; sales: number; hr: number };
	let users: { alice: number; bob: number; charlie: number };
	let roles: { admin: number; dev: number };
	let tags: { js: number; python: number };

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Create organizations
		const acme = await datrix.create("organization", {
			name: "Acme Corp",
			country: "USA",
			isActive: true,
		});
		const tech = await datrix.create("organization", {
			name: "Tech Ltd",
			country: "UK",
			isActive: false,
		});
		orgs = { acme: acme.id, tech: tech.id };

		// Create departments
		const eng = await datrix.create("department", {
			name: "Engineering",
			code: "ENG",
			budget: 100000,
			organization: acme.id,
		});
		const sales = await datrix.create("department", {
			name: "Sales",
			code: "SLS",
			budget: 50000,
			organization: acme.id,
		});
		const hr = await datrix.create("department", {
			name: "HR",
			code: "HR",
			budget: 30000,
			organization: tech.id,
		});
		depts = { eng: eng.id, sales: sales.id, hr: hr.id };

		// Create roles
		const adminRole = await datrix.create("role", {
			name: "Admin",
			level: 100,
		});
		const devRole = await datrix.create("role", {
			name: "Developer",
			level: 50,
		});
		roles = { admin: adminRole.id, dev: devRole.id };

		// Create users
		const alice = await datrix.create("user", {
			email: "alice@acme.com",
			name: "Alice",
			age: 30,
			isActive: true,
			organization: acme.id,
			department: eng.id,
			roles: { connect: [adminRole.id, devRole.id] },
		});
		const bob = await datrix.create("user", {
			email: "bob@acme.com",
			name: "Bob",
			age: 25,
			isActive: true,
			organization: acme.id,
			department: sales.id,
			roles: { connect: [devRole.id] },
		});
		const charlie = await datrix.create("user", {
			email: "charlie@tech.com",
			name: "Charlie",
			age: 35,
			isActive: false,
			organization: tech.id,
			department: hr.id,
		});
		users = { alice: alice.id, bob: bob.id, charlie: charlie.id };

		// Create categories and posts
		const techCat = await datrix.create("category", {
			name: "Technology",
			slug: "technology",
			isActive: true,
		});
		const sciCat = await datrix.create("category", {
			name: "Science",
			slug: "science",
			isActive: false,
		});

		const tag1 = await datrix.create("tag", {
			name: "JavaScript",
			color: "#F7DF1E",
		});
		const tag2 = await datrix.create("tag", {
			name: "Python",
			color: "#3776AB",
		});
		tags = { js: tag1.id, python: tag2.id };

		await datrix.create("post", {
			title: "JavaScript Tips",
			content: "JS content",
			slug: "js-tips",
			isPublished: true,
			author: alice.id,
			category: techCat.id,
			tags: { connect: [tag1.id] },
		});

		await datrix.create("post", {
			title: "Python Basics",
			content: "Python content",
			slug: "python-basics",
			isPublished: false,
			author: bob.id,
			category: sciCat.id,
			tags: { connect: [tag2.id] },
		});
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	// ==========================================================================
	// BelongsTo Nested Where
	// ==========================================================================

	describe("BelongsTo Relation Where", () => {
		it("should filter by direct belongsTo field", async () => {
			const results = await datrix.findMany("user", {
				where: {
					organization: { name: "Acme Corp" },
				},
			});

			expect(results).toHaveLength(2); // Alice and Bob
			for (const user of results) {
				expect(["Alice", "Bob"]).toContain(user.name);
			}
		});

		it("should filter by belongsTo with operator", async () => {
			const results = await datrix.findMany("department", {
				where: {
					organization: { isActive: true },
				},
			});

			expect(results).toHaveLength(2); // Engineering and Sales (from Acme)
			for (const dept of results) {
				expect(["Engineering", "Sales"]).toContain(dept.name);
			}
		});

		it("should filter by belongsTo country", async () => {
			const results = await datrix.findMany("user", {
				where: {
					organization: { country: "UK" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Charlie");
		});

		it("should filter by department budget", async () => {
			const results = await datrix.findMany("user", {
				where: {
					department: { budget: { $gte: 50000 } },
				},
			});

			expect(results).toHaveLength(2); // Alice (eng 100k) and Bob (sales 50k)
		});

		// core Issue 7 — a belongsTo relation accepts the same primitive id
		// shortcut in WHERE that it accepts on write (`category: 5`), not just
		// the nested-object form (`category: { id: 5 }` / `{ name: "..." }`)
		it("should filter by a raw id shortcut on a belongsTo relation", async () => {
			const results = await datrix.findMany("user", {
				where: { organization: orgs.acme },
			});

			expect(results).toHaveLength(2); // Alice and Bob
			for (const user of results) {
				expect(["Alice", "Bob"]).toContain(user.name);
			}
		});
	});

	// ==========================================================================
	// Deep Nested Where
	// ==========================================================================

	describe("Deep Nested Where", () => {
		it("should filter by 2-level deep relation", async () => {
			// Users where department's organization is in USA
			const results = await datrix.findMany("user", {
				where: {
					department: {
						organization: { country: "USA" },
					},
				},
			});

			expect(results).toHaveLength(2); // Alice and Bob
		});

		it("should filter posts by author's organization", async () => {
			const results = await datrix.findMany("post", {
				where: {
					author: {
						organization: { name: "Acme Corp" },
					},
				},
			});

			expect(results).toHaveLength(2); // Both posts by Acme users
		});

		it("should filter posts by category status", async () => {
			const results = await datrix.findMany("post", {
				where: {
					category: { isActive: true },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0].title).toBe("JavaScript Tips");
		});
	});

	// ==========================================================================
	// Combined Local and Nested Where
	// ==========================================================================

	describe("Combined Local and Nested Where", () => {
		it("should combine local field with nested relation", async () => {
			const results = await datrix.findMany("user", {
				where: {
					isActive: true,
					organization: { country: "USA" },
				},
			});

			expect(results).toHaveLength(2); // Alice and Bob (active + USA)
			for (const user of results) {
				expect(user.isActive).toBe(true);
			}
		});

		it("should combine multiple nested relations", async () => {
			const results = await datrix.findMany("user", {
				where: {
					organization: { isActive: true },
					department: { budget: { $gt: 75000 } },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Alice"); // Only eng dept has budget > 75k
		});

		it("should combine age filter with org filter", async () => {
			const results = await datrix.findMany("user", {
				where: {
					age: { $gte: 30 },
					organization: { name: "Acme Corp" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Alice");
		});
	});

	// ==========================================================================
	// Nested Where with Logical Operators
	// ==========================================================================

	describe("Nested Where with Logical Operators", () => {
		it("should use $or with nested where", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$or: [
						{ organization: { country: "UK" } },
						{ department: { code: "ENG" } },
					],
				},
			});

			// Charlie (UK) + Alice (ENG)
			expect(results).toHaveLength(2);
			const names = results.map((u) => u.name);
			expect(names).toContain("Alice");
			expect(names).toContain("Charlie");
		});

		it("should use $and with nested where", async () => {
			const results = await datrix.findMany("user", {
				where: {
					$and: [{ organization: { isActive: true } }, { isActive: true }],
				},
			});

			// Alice and Bob (both active user + active org)
			expect(results).toHaveLength(2);
		});
	});

	// ==========================================================================
	// Self-Referencing Nested Where
	// ==========================================================================

	describe("Self-Referencing Nested Where", () => {
		beforeAll(async () => {
			// Create hierarchical categories
			const parent = await datrix.create("category", {
				name: "Parent Category",
				slug: "parent-category",
				isActive: true,
			});

			await datrix.create("category", {
				name: "Child Category",
				slug: "child-category",
				isActive: true,
				parent: parent.id,
			});

			await datrix.create("category", {
				name: "Another Child",
				slug: "another-child",
				isActive: false,
				parent: parent.id,
			});
		});

		it("should filter by parent category", async () => {
			const results = await datrix.findMany("category", {
				where: {
					parent: { name: "Parent Category" },
				},
			});

			expect(results).toHaveLength(2);
			for (const cat of results) {
				expect(["Child Category", "Another Child"]).toContain(cat.name);
			}
		});

		it("should combine self-reference with local field", async () => {
			const results = await datrix.findMany("category", {
				where: {
					isActive: true,
					parent: { name: "Parent Category" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0].name).toBe("Child Category");
		});
	});

	// ==========================================================================
	// ManyToMany Nested Where
	// ==========================================================================

	describe("ManyToMany Relation Where", () => {
		it("should filter users by role name", async () => {
			const results = await datrix.findMany("user", {
				where: {
					roles: { name: "Admin" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.name).toBe("Alice");
		});

		it("should filter users by role level", async () => {
			const results = await datrix.findMany("user", {
				where: {
					roles: { level: { $gte: 50 } },
				},
			});

			// Alice has Admin(100) + Developer(50), Bob has Developer(50)
			expect(results).toHaveLength(2);
			const names = results.map((u) => u.name);
			expect(names).toContain("Alice");
			expect(names).toContain("Bob");
		});

		it("should filter users who have no matching role (empty result)", async () => {
			const results = await datrix.findMany("user", {
				where: {
					roles: { name: "NonExistentRole" },
				},
			});

			expect(results).toHaveLength(0);
		});

		// core Issue 8 — unlike belongsTo/hasOne, a hasMany/manyToMany relation
		// in WHERE must NOT accept a raw primitive id shortcut (ambiguous: does
		// `roles: 2` mean "has role 2" or something else across many rows?).
		// The query builder rejects it with a clear error pointing at the
		// supported `{ roles: { id: 2 } }` form, instead of silently coercing
		// or passing the raw value through to the adapter.
		it("should reject a raw id shortcut on a manyToMany relation", async () => {
			await expect(
				datrix.findMany("user", {
					where: { roles: roles.admin } as never,
				}),
			).rejects.toThrow();
		});

		it("should filter posts by tag name", async () => {
			const results = await datrix.findMany("post", {
				where: {
					tags: { name: "JavaScript" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.slug).toBe("js-tips");
		});

		it("should filter posts by tag color", async () => {
			const results = await datrix.findMany("post", {
				where: {
					tags: { color: "#3776AB" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.slug).toBe("python-basics");
		});
	});

	// ==========================================================================
	// HasMany Nested Where
	// ==========================================================================

	describe("HasMany Relation Where", () => {
		it("should filter organizations by department name", async () => {
			const results = await datrix.findMany("organization", {
				where: {
					departments: { name: "Engineering" },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.name).toBe("Acme Corp");
		});

		it("should filter organizations by department budget", async () => {
			const results = await datrix.findMany("organization", {
				where: {
					departments: { budget: { $gte: 100000 } },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.name).toBe("Acme Corp");
		});

		it("should filter organizations that have no matching department (empty result)", async () => {
			const results = await datrix.findMany("organization", {
				where: {
					departments: { code: "NONEXISTENT" },
				},
			});

			expect(results).toHaveLength(0);
		});

		it("should filter users by post published status", async () => {
			const results = await datrix.findMany("user", {
				where: {
					posts: { isPublished: true },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.name).toBe("Alice");
		});

		it("should combine hasMany where with local field", async () => {
			const results = await datrix.findMany("user", {
				where: {
					isActive: true,
					posts: { isPublished: false },
				},
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.name).toBe("Bob");
		});
	});

	// ==========================================================================
	// Relations whose foreign key is in the other table
	// ==========================================================================

	describe("Filter By Id Of hasOne / hasMany", () => {
		it("should filter by the id of a hasMany record", async () => {
			const [post] = await datrix.findMany("post", {
				where: { author: { id: { $eq: users.bob } } },
				limit: 1,
			});

			for (const id of [post!.id, { $eq: post!.id }, { $in: [post!.id] }]) {
				const where = { posts: { id } };
				const results = await datrix.findMany("user", { where });
				expect(results.map((user) => user.id)).toEqual([users.bob]);
				expect(await datrix.count("user", where)).toBe(1);
			}
		});

		it("should filter by the id of a hasOne record", async () => {
			const category = await datrix.create("category", {
				name: "Favorite",
				slug: "favorite",
			});
			await datrix.update("user", users.charlie, {
				favoriteCategory: category.id,
			});

			const results = await datrix.findMany("user", {
				where: { favoriteCategory: { id: { $eq: category.id } } },
			});

			expect(results.map((user) => user.id)).toEqual([users.charlie]);
		});

		it("should filter by a hasMany and populate a single relation", async () => {
			const [post] = await datrix.findMany("post", {
				where: { author: { id: { $eq: users.bob } } },
				limit: 1,
			});

			const results = await datrix.findMany("user", {
				where: { posts: { title: { $eq: post!["title"] as string } } },
				populate: { organization: { select: ["name"] } },
			});

			expect(results).toHaveLength(1);
			expect(results[0]!["organization"]).toMatchObject({
				name: expect.any(String),
			});
		});
	});

	describe("Junction Table", () => {
		it("should select fields of a table without timestamps", async () => {
			const junction = datrix
				.getAllSchemas()
				.find((schema) => schema._isJunctionTable)!;
			const fields = Object.keys(junction.fields).filter(
				(name) => junction.fields[name]!.type !== "relation",
			);

			const rows = await datrix.findMany(junction.name, { select: fields });

			for (const row of rows) expect(row).not.toHaveProperty("createdAt");
			expect(rows).toHaveLength(await datrix.count(junction.name));
		});
	});

	// ==========================================================================
	// Error Cases
	// ==========================================================================

	describe("Error Cases", () => {
		it("should throw for invalid nested field", async () => {
			await expect(
				datrix.findMany("user", {
					where: {
						organization: { nonExistentField: "value" },
					},
				}),
			).rejects.toThrow();
		});

		it("should throw for non-relation field used as nested", async () => {
			await expect(
				datrix.findMany("user", {
					where: {
						name: { someField: "value" },
					} as Record<string, unknown>,
				}),
			).rejects.toThrow();
		});
	});
});
