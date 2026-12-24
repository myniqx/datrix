/**
 * Test Helpers for Core E2E Tests
 *
 * Common utilities for seeding data, assertions, and performance measurement.
 */

import type { Datrix } from "@datrix/core";
import type { DatrixEntry } from "@datrix/core";
import { expect } from "vitest";
import { getTestIdType } from "./adapter";

// ============================================================================
// Types
// ============================================================================

export interface SeedResult {
	organizations: DatrixEntry[];
	departments: DatrixEntry[];
	roles: DatrixEntry[];
	users: DatrixEntry[];
	categories: DatrixEntry[];
	tags: DatrixEntry[];
	posts: DatrixEntry[];
}

export interface TimedResult<T> {
	result: T;
	ms: number;
}

// ============================================================================
// Seed Data Helpers
// ============================================================================

/**
 * Seed basic test data for most tests
 *
 * Creates:
 * - 2 organizations
 * - 3 departments (2 under org1, 1 under org2)
 * - 3 roles
 * - 5 users
 * - 3 categories (1 parent, 2 children)
 * - 5 tags
 */
export async function seedBasicData(datrix: Datrix): Promise<SeedResult> {
	// Organizations
	const organizations = await datrix.createMany("organization", [
		{ name: "Acme Corp", country: "USA", isActive: true },
		{ name: "Tech Ltd", country: "UK", isActive: true },
	]);

	// Departments
	const departments = await datrix.createMany("department", [
		{
			name: "Engineering",
			code: "ENG",
			budget: 100000,
			organization: organizations[0].id,
		},
		{
			name: "Marketing",
			code: "MKT",
			budget: 50000,
			organization: organizations[0].id,
		},
		{
			name: "Sales",
			code: "SLS",
			budget: 75000,
			organization: organizations[1].id,
		},
	]);

	// Roles
	const roles = await datrix.createMany("role", [
		{ name: "Admin", description: "Full access", level: 100 },
		{ name: "Editor", description: "Can edit content", level: 50 },
		{ name: "Viewer", description: "Read only", level: 10 },
	]);

	// Users
	const users = await datrix.createMany("user", [
		{
			email: "admin@acme.com",
			name: "Admin User",
			age: 35,
			isActive: true,
			organization: organizations[0].id,
			department: departments[0].id,
		},
		{
			email: "editor@acme.com",
			name: "Editor User",
			age: 28,
			isActive: true,
			organization: organizations[0].id,
			department: departments[1].id,
		},
		{
			email: "viewer@acme.com",
			name: "Viewer User",
			age: 25,
			isActive: true,
			organization: organizations[0].id,
		},
		{
			email: "admin@tech.com",
			name: "Tech Admin",
			age: 40,
			isActive: true,
			organization: organizations[1].id,
			department: departments[2].id,
		},
		{
			email: "inactive@tech.com",
			name: "Inactive User",
			age: 30,
			isActive: false,
			organization: organizations[1].id,
		},
	]);

	// Categories (with self-reference)
	const parentCategory = await datrix.create("category", {
		name: "Technology",
		slug: "technology",
		description: "Tech related posts",
		isActive: true,
	});

	const childCategories = await datrix.createMany("category", [
		{
			name: "Programming",
			slug: "programming",
			description: "Programming tutorials",
			isActive: true,
			parent: parentCategory.id,
		},
		{
			name: "DevOps",
			slug: "devops",
			description: "DevOps practices",
			isActive: true,
			parent: parentCategory.id,
		},
	]);

	const categories = [parentCategory, ...childCategories];

	// Tags
	const tags = await datrix.createMany("tag", [
		{ name: "JavaScript", color: "#F7DF1E" },
		{ name: "TypeScript", color: "#3178C6" },
		{ name: "Node.js", color: "#339933" },
		{ name: "React", color: "#61DAFB" },
		{ name: "Docker", color: "#2496ED" },
	]);

	// Posts (created separately, will be added in post-specific tests)
	const posts: DatrixEntry[] = [];

	return {
		organizations,
		departments,
		roles,
		users,
		categories,
		tags,
		posts,
	};
}

/**
 * Seed posts with relations
 */
export async function seedPosts(
	datrix: Datrix,
	seed: SeedResult,
): Promise<DatrixEntry[]> {
	// Bulk insert shares one relation set across all items, so posts with
	// per-item tags must be created individually
	const postInputs = [
		{
			title: "Getting Started with TypeScript",
			content: "TypeScript is a typed superset of JavaScript...",
			slug: "getting-started-typescript",
			isPublished: true,
			viewCount: 100,
			author: seed.users[0].id,
			category: seed.categories[1].id,
			tags: {
				connect: [seed.tags[0].id, seed.tags[1].id],
			},
		},
		{
			title: "Docker for Beginners",
			content: "Docker is a containerization platform...",
			slug: "docker-beginners",
			isPublished: true,
			viewCount: 50,
			author: seed.users[1].id,
			category: seed.categories[2].id,
			tags: {
				connect: [seed.tags[4].id],
			},
		},
		{
			title: "Draft Post",
			content: "This is a draft...",
			slug: "draft-post",
			isPublished: false,
			viewCount: 0,
			author: seed.users[0].id,
			category: seed.categories[1].id,
		},
	];

	const posts: DatrixEntry[] = [];
	for (const input of postInputs) {
		posts.push(await datrix.create("post", input));
	}

	return posts;
}

// ============================================================================
// Data Generators
// ============================================================================

/**
 * Generate N users with unique emails
 */
export function generateUsers(count: number): Array<{
	email: string;
	name: string;
	age: number;
	isActive: boolean;
}> {
	return Array.from({ length: count }, (_, i) => ({
		email: `user${i}@test.com`,
		name: `Test User ${i}`,
		age: 20 + (i % 50),
		isActive: i % 3 !== 0,
	}));
}

/**
 * Generate N categories with unique slugs
 */
export function generateCategories(count: number): Array<{
	name: string;
	slug: string;
	isActive: boolean;
}> {
	return Array.from({ length: count }, (_, i) => ({
		name: `Category ${i}`,
		slug: `category-${i}`,
		isActive: true,
	}));
}

/**
 * Generate N tags with unique names
 */
export function generateTags(count: number): Array<{
	name: string;
	color: string;
}> {
	const colors = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"];
	return Array.from({ length: count }, (_, i) => ({
		name: `Tag${i}`,
		color: colors[i % colors.length],
	}));
}

// ============================================================================
// Assertion Helpers
// ============================================================================

/**
 * One field of every record, in the order of the result. For results with
 * `orderBy`: a missing, additional or misplaced record fails.
 */
export function inOrder(records: readonly object[], field = "name"): unknown[] {
	return records.map((record) => (record as Record<string, unknown>)[field]);
}

/**
 * One field of every record, sorted. For results without `orderBy`, which have
 * no defined order.
 */
export function anyOrder(
	records: readonly object[],
	field = "name",
): unknown[] {
	return inOrder(records, field).sort((a, b) =>
		typeof a === "number" && typeof b === "number"
			? a - b
			: String(a) < String(b)
				? -1
				: 1,
	);
}

/**
 * The error for data that breaks the rules of a schema, with exactly these
 * problems as [field, code]
 */
export function invalid(...problems: [field: string, code: string][]) {
	return {
		code: "VALIDATION_FAILED",
		errors: problems.map(([field, code]) =>
			expect.objectContaining({ field, code }),
		),
	};
}

/** Every record of every table, junction tables and foreign keys included */
export async function allRecords(
	datrix: Datrix,
): Promise<Record<string, string[]>> {
	const tables: Record<string, string[]> = {};
	for (const schema of datrix.getAllSchemas()) {
		const { rows } = await datrix.getAdapter().executeQuery({
			type: "select",
			table: schema.tableName!,
			select: Object.keys(schema.fields).filter(
				(name) => schema.fields[name]!.type !== "relation",
			),
		} as never);
		tables[schema.name] = (rows as unknown as Record<string, unknown>[])
			// A refused insert may use up an id
			.filter((row) => !String(row["key"]).startsWith("_counter_"))
			.map((row) =>
				JSON.stringify(
					Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)),
				),
			)
			.sort();
	}
	return tables;
}

/**
 * Assert that an operation fails with this error (or error code) and leaves
 * every table as it was
 */
export async function expectRefused(
	datrix: Datrix,
	operation: () => Promise<unknown>,
	error: string | object,
): Promise<void> {
	const before = await allRecords(datrix);
	await expect(operation()).rejects.toMatchObject(
		typeof error === "string" ? { code: error } : error,
	);
	expect(await allRecords(datrix)).toEqual(before);
}

/**
 * Assert that object has all specified fields
 */
export function expectToHaveFields<T extends DatrixEntry>(
	obj: T,
	fields: (keyof T)[],
): void {
	for (const field of fields) {
		expect(obj).toHaveProperty(field as string);
	}
}

/**
 * Assert that a relation is populated (not just an ID)
 */
export function expectRelationPopulated<T extends DatrixEntry>(
	obj: T,
	relationField: keyof T,
): void {
	const relation = obj[relationField];
	expect(relation).not.toBeNull();
	expect(typeof relation).toBe("object");
	expect(relation).toHaveProperty("id");
}

/**
 * Assert that a relation is NOT populated (just an ID or null)
 */
export function expectRelationNotPopulated<T extends DatrixEntry>(
	obj: T,
	relationField: keyof T,
): void {
	const value = obj[relationField];
	if (value !== null && value !== undefined) {
		expect(typeof value).not.toBe("object");
	}
}

/**
 * Assert that record has auto-generated fields
 */
export function expectAutoFields<T extends DatrixEntry>(obj: T): void {
	expect(obj).toHaveProperty("id");
	expect(obj).toHaveProperty("createdAt");
	expect(obj).toHaveProperty("updatedAt");
	expect(typeof obj.id).toBe(getTestIdType() === "uuid" ? "string" : "number");
}

/**
 * Assert that timestamps are valid dates
 */
export function expectValidTimestamps<T extends DatrixEntry>(obj: T): void {
	const createdAt = new Date(obj.createdAt as string);
	const updatedAt = new Date(obj.updatedAt as string);

	expect(createdAt.getTime()).not.toBeNaN();
	expect(updatedAt.getTime()).not.toBeNaN();
	expect(updatedAt.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());
}

// ============================================================================
// Performance Helpers
// ============================================================================

/**
 * Measure execution time of a function
 */
export async function measureTime<T>(
	fn: () => Promise<T>,
): Promise<TimedResult<T>> {
	const start = performance.now();
	const result = await fn();
	const ms = performance.now() - start;
	return { result, ms };
}

/**
 * Assert that operation completes within time limit
 */
export async function expectWithinTime<T>(
	fn: () => Promise<T>,
	maxMs: number,
): Promise<T> {
	const { result, ms } = await measureTime(fn);
	expect(ms).toBeLessThan(maxMs);
	return result;
}

// ============================================================================
// Random Data Helpers
// ============================================================================

/**
 * Generate random string
 */
export function randomString(length: number): string {
	const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
	return Array.from({ length }, () =>
		chars.charAt(Math.floor(Math.random() * chars.length)),
	).join("");
}

/**
 * Generate random email
 */
export function randomEmail(): string {
	return `${randomString(8)}@test.com`;
}

/**
 * Generate random slug
 */
export function randomSlug(): string {
	return `slug-${randomString(10)}`;
}
