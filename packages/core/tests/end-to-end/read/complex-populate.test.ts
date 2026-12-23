/**
 * Complex Populate Tests
 *
 * What populate-matrix.test.ts leaves out: four levels, many records at once,
 * the same relation on two paths, `select: "*"`, and the types of the values,
 * also in grouped results.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Datrix } from "@datrix/core";
import type { DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import {
	anyOrder,
	createTestConfig,
	getTmpDir,
	inOrder,
	setupTables,
} from "../setup";

const auto = {
	id: expect.anything(),
	createdAt: expect.any(Date),
	updatedAt: expect.any(Date),
};

const ORG = { ...auto, name: "Deep Test Org", country: "USA", isActive: true };
const DEPT = { ...auto, name: "Deep Test Dept", code: "DTD", budget: 100000 };
const USER = {
	...auto,
	email: "deep@test.com",
	name: "Deep User",
	lastName: null,
	age: 30,
	isActive: true,
	metadata: { plan: "pro", tags: ["vip", "beta"], nested: { level: 2 } },
};
const PARENT_CATEGORY = {
	...auto,
	name: "Parent Category",
	slug: "parent-cat",
	description: null,
	isActive: true,
};
const CHILD_CATEGORY = {
	...PARENT_CATEGORY,
	name: "Child Category",
	slug: "child-cat",
};
const POST = {
	...auto,
	title: "Deep Test Post",
	content: "Content for deep populate test",
	slug: "deep-test-post",
	isPublished: true,
	viewCount: 0,
};
const COMMENT = { ...auto, content: "Deep test comment", isApproved: false };

const BULK_COUNT = 50;
const TAGS = ["Tag1", "Tag2", "Tag3"];

describe("Complex Populate", () => {
	let datrix: Datrix;
	const tmpDir = getTmpDir("complex_populate");

	let postId: DatrixId;
	let commentId: DatrixId;

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });

		const getDatrix = await createTestConfig(tmpDir);
		datrix = await getDatrix();

		await setupTables(datrix);

		// Organization → Department → User → Post → Comment
		const org = await datrix.create("organization", {
			name: ORG.name,
			country: ORG.country,
		});
		const dept = await datrix.create("department", {
			name: DEPT.name,
			code: DEPT.code,
			budget: DEPT.budget,
			organization: org.id,
		});
		const user = await datrix.create("user", {
			email: USER.email,
			name: USER.name,
			age: USER.age,
			metadata: USER.metadata,
			organization: org.id,
			department: dept.id,
		});
		const parent = await datrix.create("category", {
			name: PARENT_CATEGORY.name,
			slug: PARENT_CATEGORY.slug,
		});
		const child = await datrix.create("category", {
			name: CHILD_CATEGORY.name,
			slug: CHILD_CATEGORY.slug,
			parent: parent.id,
		});
		const tags = await datrix.createMany(
			"tag",
			TAGS.map((name) => ({ name, color: "#111111" })),
		);
		const tagIds = tags.map((tag) => tag.id);

		const post = await datrix.create("post", {
			title: POST.title,
			content: POST.content,
			slug: POST.slug,
			isPublished: true,
			author: user.id,
			category: child.id,
			tags: { connect: tagIds },
		});
		postId = post.id;

		const comment = await datrix.create("comment", {
			content: COMMENT.content,
			post: postId,
			author: user.id,
		});
		commentId = comment.id;

		await datrix.createMany(
			"post",
			Array.from({ length: BULK_COUNT }, (_, i) => ({
				title: `Bulk Post ${i}`,
				content: `Content ${i}`,
				slug: `bulk-post-${i}`,
				viewCount: i,
				author: user.id,
				tags: { connect: tagIds },
			})),
		);
	});

	afterAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	it("populates 4 levels with select *", async () => {
		// comment → post → author → department → organization
		const comment = await datrix.findById("comment", commentId, {
			populate: {
				post: {
					select: "*",
					populate: {
						author: {
							select: "*",
							populate: {
								department: {
									select: "*",
									populate: { organization: { select: "*" } },
								},
							},
						},
					},
				},
			},
		});

		expect(comment).toEqual({
			...COMMENT,
			post: {
				...POST,
				author: { ...USER, department: { ...DEPT, organization: ORG } },
			},
		});
	});

	it("populates several relations with mixed depths", async () => {
		const post = await datrix.findById("post", postId, {
			populate: {
				author: {
					select: "*",
					populate: { organization: { select: "*" } },
				},
				category: { select: "*", populate: { parent: { select: "*" } } },
				tags: { select: "*", orderBy: { name: "asc" } },
			},
		});

		expect(post).toEqual({
			...POST,
			author: { ...USER, organization: ORG },
			category: { ...CHILD_CATEGORY, parent: PARENT_CATEGORY },
			tags: TAGS.map((name) => ({ ...auto, name, color: "#111111" })),
		});
	});

	it("populates the same relation on different paths", async () => {
		const other = await datrix.create("user", {
			email: "another@test.com",
			name: "Another User",
		});
		const created = await datrix.create("comment", {
			content: "Another comment",
			post: postId,
			author: other.id,
		});

		const comment = await datrix.findById("comment", created.id, {
			populate: { author: true, post: { populate: { author: true } } },
		});

		expect(comment).toMatchObject({
			content: "Another comment",
			author: { id: other.id, name: "Another User" },
			post: { id: postId, author: { name: "Deep User" } },
		});
	});

	it("populates every one of many records", async () => {
		const posts = await datrix.findMany("post", {
			where: { title: { $like: "Bulk Post%" } },
			orderBy: { viewCount: "asc" },
			populate: {
				author: { populate: { organization: true, department: true } },
				category: true,
				tags: { orderBy: { name: "asc" } },
			},
		});

		expect(posts).toEqual(
			Array.from({ length: BULK_COUNT }, (_, i) => ({
				...auto,
				title: `Bulk Post ${i}`,
				content: `Content ${i}`,
				slug: `bulk-post-${i}`,
				isPublished: false,
				viewCount: i,
				author: { ...USER, organization: ORG, department: DEPT },
				category: null,
				tags: TAGS.map((name) => ({ ...auto, name, color: "#111111" })),
			})),
		);
	});

	it("combines where, orderBy and limit on the second level", async () => {
		const post = await datrix.findById("post", postId, {
			populate: {
				author: {
					populate: {
						posts: {
							where: { isPublished: false },
							orderBy: [{ field: "viewCount", direction: "desc" }],
							limit: 2,
						},
					},
				},
			},
		});

		const author = post!.author as unknown as { posts: object[] };
		expect(inOrder(author.posts, "title")).toEqual([
			"Bulk Post 49",
			"Bulk Post 48",
		]);
	});

	// Grouped rows go through a separate code path in every SQL adapter
	describe("types of grouped values", () => {
		it("boolean, with findMany", async () => {
			const groups = await datrix.findMany("post", {
				select: ["isPublished"],
				groupBy: ["isPublished"],
			});

			expect(anyOrder(groups, "isPublished")).toEqual([false, true]);
		});

		it("boolean and string, with findMany", async () => {
			const groups = await datrix.findMany("category", {
				select: ["isActive", "name"],
				groupBy: ["isActive", "name"],
				orderBy: { name: "asc" },
			});

			expect(groups).toEqual([
				{ isActive: true, name: "Child Category" },
				{ isActive: true, name: "Parent Category" },
			]);
		});

		it("boolean, with countMany", async () => {
			const counts = await datrix.countMany("post", {
				groupBy: ["isPublished"],
			});

			expect(counts).toHaveLength(2);
			expect(counts).toEqual(
				expect.arrayContaining([
					{ isPublished: true, count: 1 },
					{ isPublished: false, count: BULK_COUNT },
				]),
			);
		});

		it("string, with countMany", async () => {
			const counts = await datrix.countMany("category", {
				groupBy: ["name"],
			});

			expect(counts).toHaveLength(2);
			expect(counts).toEqual(
				expect.arrayContaining([
					{ name: "Parent Category", count: 1 },
					{ name: "Child Category", count: 1 },
				]),
			);
		});
	});
});
