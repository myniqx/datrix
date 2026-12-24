/**
 * Core - Schema Registry Tests - Error Path
 *
 * Tests error handling and validation:
 * - Duplicate registration prevention
 * - Validation in strict mode
 * - Locking mechanism errors
 * - Relation validation
 * - Tables used twice
 */

import { SchemaRegistry } from "../src/schema";
import { SchemaRegistryError } from "../src/schema/registry";
import type {
	FieldDefinition,
	SchemaDefinition,
} from "../src/types/core/schema";
import { expectFailureError } from "./test/helpers";
import { describe, it, expect, beforeEach } from "vitest";

describe("Core - Schema Registry - Error Path", () => {
	let strictSchemaRegistry: SchemaRegistry;

	beforeEach(() => {
		strictSchemaRegistry = new SchemaRegistry({
			strict: true,
			allowOverwrite: false,
			validateRelations: true,
		});
	});

	describe("Registration", () => {
		it("should prevent duplicate registration by default", () => {
			const duplicateSchema: SchemaDefinition = {
				name: "User",
				fields: { sid: { type: "string" } },
			};

			strictSchemaRegistry.register(duplicateSchema);
			const duplicateRegistrationResult = () =>
				strictSchemaRegistry.register(duplicateSchema);

			const registrationError = expectFailureError(duplicateRegistrationResult);
			expect(registrationError.code).toBe("DUPLICATE_SCHEMA");
		});

		it("should reject invalid schema in strict mode", () => {
			const invalidSchemaWithEmptyName: any = {
				name: "",
				fields: {},
			};

			const validationResult = () =>
				strictSchemaRegistry.register(invalidSchemaWithEmptyName);

			const validationError = expectFailureError(validationResult);
			expect(validationError.code).toBe("INVALID_SCHEMA_NAME");
		});
	});

	describe("Locking", () => {
		it("should prevent modifications when locked", () => {
			strictSchemaRegistry.lock();

			expect(strictSchemaRegistry.isLocked()).toBe(true);

			const testSchema: SchemaDefinition = {
				name: "Test",
				fields: { id: { type: "string" } },
			};
			const lockedRegistrationResult = () =>
				strictSchemaRegistry.register(testSchema);

			const lockError = expectFailureError(lockedRegistrationResult);
			expect(lockError.code).toBe("REGISTRY_LOCKED");

			expect(() => strictSchemaRegistry.remove("NonExistent")).toThrow();
			expect(() => strictSchemaRegistry.clear()).toThrow();
		});
	});

	describe("Relations", () => {
		it("should validate relation targets", () => {
			const postSchemaWithMissingRelation: SchemaDefinition = {
				name: "Post",
				fields: {
					author: { type: "relation", model: "User", kind: "belongsTo" },
				},
			};

			strictSchemaRegistry.registerMany([postSchemaWithMissingRelation]);
			const relationValidationResult = () =>
				strictSchemaRegistry.finalizeRegistry();

			const relationError = expectFailureError(relationValidationResult);
			expect(relationError.code).toBe("INVALID_RELATION_TARGET");
		});

		it("should reject two relations sharing the same default FK column", () => {
			const postSchema: SchemaDefinition = {
				name: "Post",
				fields: {
					reviewer: { type: "relation", model: "User", kind: "hasOne" },
					editor: { type: "relation", model: "User", kind: "hasOne" },
				},
			};
			const userSchema: SchemaDefinition = {
				name: "User",
				fields: { sid: { type: "string" } },
			};

			strictSchemaRegistry.registerMany([postSchema, userSchema]);
			const collisionResult = () => strictSchemaRegistry.finalizeRegistry();

			const collisionError = expectFailureError(collisionResult);
			expect(collisionError.code).toBe("FOREIGN_KEY_COLLISION");
		});

		it("should allow two relations to the same model with explicit foreignKeys", () => {
			const postSchema: SchemaDefinition = {
				name: "Post",
				fields: {
					reviewer: {
						type: "relation",
						model: "User",
						kind: "hasOne",
						foreignKey: "reviewedPostId",
					},
					editor: {
						type: "relation",
						model: "User",
						kind: "hasOne",
						foreignKey: "editedPostId",
					},
				},
			};
			const userSchema: SchemaDefinition = {
				name: "User",
				fields: { sid: { type: "string" } },
			};

			strictSchemaRegistry.registerMany([postSchema, userSchema]);
			strictSchemaRegistry.finalizeRegistry();

			const userFields = strictSchemaRegistry.get("User")?.fields ?? {};
			expect(userFields["reviewedPostId"]).toBeDefined();
			expect(userFields["editedPostId"]).toBeDefined();
		});

		const relation = (model: string, through?: string): FieldDefinition => ({
			type: "relation",
			kind: "manyToMany",
			model,
			...(through !== undefined && { through }),
		});
		const finalize = (
			models: Record<string, Record<string, FieldDefinition>>,
		) => {
			strictSchemaRegistry.registerMany(
				Object.entries(models).map(([name, fields]) => ({
					name,
					fields: { title: { type: "string" }, ...fields },
				})),
			);
			strictSchemaRegistry.finalizeRegistry();
		};

		it.each<
			[
				string,
				Record<string, Record<string, FieldDefinition>>,
				[string, string, string],
			]
		>([
			[
				"two relations to the same model",
				{
					post: { tags: relation("tag"), featured: relation("tag") },
					tag: {},
				},
				["post.tags", "post.featured", "post_tag"],
			],
			[
				"two relations of a model to itself",
				{ user: { friends: relation("user"), blocked: relation("user") } },
				["user.friends", "user.blocked", "user_user"],
			],
			[
				"the same through on two relations",
				{
					post: {
						tags: relation("tag", "links"),
						users: relation("user", "links"),
					},
					tag: {},
					user: {},
				},
				["post.tags", "post.users", "links"],
			],
			[
				"the same through on relations of different models",
				{
					post: { tags: relation("tag", "links") },
					tag: {},
					user: { tags: relation("tag", "links") },
				},
				["post.tags", "user.tags", "links"],
			],
			[
				"a second relation back",
				{
					post: { tags: relation("tag") },
					tag: { posts: relation("post"), featuredIn: relation("post") },
				},
				["tag.posts", "tag.featuredIn", "post_tag"],
			],
		])("should reject %s", (_title, models, [first, second, table]) => {
			const error = expectFailureError(() => finalize(models));
			expect(error).toBeInstanceOf(SchemaRegistryError);
			expect(error).toMatchObject({
				code: "JUNCTION_TABLE_COLLISION",
				details: { through: table, conflictsWith: first },
			});
			for (const part of [first, second, table, "through"]) {
				expect(error.message).toContain(`'${part}'`);
			}
		});

		it("should allow the two sides of a relation to share the table", () => {
			finalize({
				post: { tags: relation("tag"), featured: relation("tag", "featured") },
				tag: {
					posts: relation("post"),
					featuredIn: relation("post", "featured"),
				},
			});
			expect(
				strictSchemaRegistry
					.getAll()
					.filter((schema) => schema._isJunctionTable)
					.map((schema) => schema.name)
					.sort(),
			).toEqual(["featured", "post_tag"]);
			// Exported relations name their table
			const copy = new SchemaRegistry();
			copy.fromJSON(strictSchemaRegistry.toJSON());
			expect(() => copy.finalizeRegistry()).not.toThrow();
		});

		it("should allow a declared junction schema for several models", () => {
			const link = (model: string): FieldDefinition => ({
				type: "relation",
				kind: "belongsTo",
				model,
			});
			strictSchemaRegistry.register({
				name: "links",
				tableName: "links",
				fields: { post: link("post"), tag: link("tag"), user: link("user") },
			});
			finalize({
				post: { tags: relation("tag", "links") },
				tag: {},
				user: { tags: relation("tag", "links") },
			});
			expect(strictSchemaRegistry.findModelByTableName("links")).toBe("links");
		});
	});

	describe("Table names", () => {
		const fields = { title: { type: "string" } } as const;

		it.each<[string, SchemaDefinition[], string]>([
			[
				"names that differ in case",
				[
					{ name: "User", fields },
					{ name: "user", fields },
				],
				"users",
			],
			[
				"the same tableName",
				[
					{ name: "a", tableName: "things", fields },
					{ name: "b", tableName: "things", fields },
				],
				"things",
			],
			[
				"a tableName that is the default of another schema",
				[
					{ name: "post", fields },
					{ name: "article", tableName: "posts", fields },
				],
				"posts",
			],
		])("should reject %s", (_title, schemas, tableName) => {
			strictSchemaRegistry.registerMany(schemas);
			const error = expectFailureError(() =>
				strictSchemaRegistry.finalizeRegistry(),
			);
			expect(error).toBeInstanceOf(SchemaRegistryError);
			expect(error).toMatchObject({
				code: "DUPLICATE_TABLE_NAME",
				schemaName: schemas[1]!.name,
				details: { tableName, conflictsWith: schemas[0]!.name },
			});
			for (const part of [...schemas.map(({ name }) => name), tableName]) {
				expect(error.message).toContain(`'${part}'`);
			}
		});

		it("should reject a junction table with the table of a schema", () => {
			strictSchemaRegistry.registerMany([
				{
					name: "post",
					fields: {
						tags: {
							type: "relation",
							kind: "manyToMany",
							model: "tag",
							through: "links",
						},
					},
				},
				{ name: "tag", fields },
				{ name: "link", fields },
			]);
			const error = expectFailureError(() =>
				strictSchemaRegistry.finalizeRegistry(),
			);
			expect(error).toMatchObject({
				code: "DUPLICATE_TABLE_NAME",
				schemaName: "link",
				details: { tableName: "links", conflictsWith: "links" },
			});
			expect(error.message).toContain("'through'");
		});
	});
});
