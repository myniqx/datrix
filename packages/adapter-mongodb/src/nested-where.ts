/**
 * MongoDB Nested Where Resolver
 *
 * Resolves relation-based WHERE conditions by performing
 * lookup queries to find matching parent IDs.
 *
 * MongoDB has no JOINs, so filtering by related record fields
 * requires pre-resolving: query the target collection first,
 * collect matching IDs, then filter the source collection.
 *
 * Supports:
 * - belongsTo: user.organization.name → lookup org IDs → filter by organizationId
 * - hasMany: organization.departments.name → lookup dept orgIds → filter by id
 * - manyToMany: user.roles.name → lookup junction → filter by id
 * - Deep nesting: user.department.organization.country → chained lookups
 */

import type { IdValue } from "@datrix/core";
import type { Document, Filter } from "mongodb";
import type {
	DatrixEntry,
	ISchemaRegistry,
	SchemaDefinition,
} from "@datrix/core";
import type { MongoClient } from "./mongo-client";
import { resolveJunctionForeignKeys } from "./populate/junction";

/**
 * Resolve relation-based WHERE conditions into concrete ID filters.
 *
 * Extracts relation fields from the filter, performs lookup queries
 * to find matching parent IDs, and replaces relation conditions
 * with {field: {$in: [matchedIds]}}.
 *
 * @returns Cleaned filter with relation conditions resolved to ID filters
 */
export async function resolveNestedWhere<TResult extends DatrixEntry>(
	filter: Filter<Document>,
	tableName: string,
	client: MongoClient<TResult>,
	schemaRegistry: ISchemaRegistry,
): Promise<Filter<Document>> {
	const modelName = schemaRegistry.findModelByTableName(tableName);
	if (!modelName) return filter;
	const schema = schemaRegistry.get(modelName);
	if (!schema) return filter;

	const resolvedFilter: Record<string, unknown> = {};
	// Relation-derived "id" constraints are collected here instead of being
	// assigned directly to resolvedFilter["id"], which would silently
	// overwrite (or be overwritten by) a plain `id` condition on the same
	// filter object. They are combined via `$and` at the end so no condition
	// is ever dropped.
	const andConditions: Filter<Document>[] = [];

	for (const [key, value] of Object.entries(filter)) {
		// Handle logical operators recursively
		if (key === "$and" || key === "$or" || key === "$nor") {
			resolvedFilter[key] = await resolveLogicalOperators(
				value as Filter<Document>[],
				tableName,
				client,
				schemaRegistry,
			);
			continue;
		}

		// Check if this key is a relation field with nested conditions
		const field = schema.fields[key];
		if (field?.type === "relation" && isNullCheck(value)) {
			// hasOne: the owners are the foreign keys in the related collection
			const target = schemaRegistry.get(field.model);
			const foreignKey = field.foreignKey!;
			const owners = await fetchUniqueIds(
				target?.tableName ?? field.model.toLowerCase(),
				foreignKey,
				{ [foreignKey]: { $ne: null } },
				client,
			);
			andConditions.push({
				id: { [value.$null ? "$nin" : "$in"]: owners },
			} as Filter<Document>);
			continue;
		}
		if (field && field.type === "relation" && isNestedCondition(value)) {
			const relation = field as {
				kind: string;
				model: string;
				foreignKey?: string;
				through?: string;
			};

			const matchedIds = await resolveRelationIds(
				relation,
				schema,
				value as Filter<Document>,
				client,
				schemaRegistry,
			);

			// Determine which field to filter on based on relation kind
			if (relation.kind === "belongsTo") {
				// FK is on source table → filter source by FK in matched target IDs
				andConditions.push({
					[relation.foreignKey!]: { $in: matchedIds },
				} as Filter<Document>);
			} else if (relation.kind === "hasOne" || relation.kind === "hasMany") {
				// FK is on target table → matched IDs are source IDs
				andConditions.push({ id: { $in: matchedIds } } as Filter<Document>);
			} else if (relation.kind === "manyToMany") {
				// Junction table → matched IDs are source IDs
				andConditions.push({ id: { $in: matchedIds } } as Filter<Document>);
			}
			continue;
		}

		// Regular field — keep as-is
		resolvedFilter[key] = value;
	}

	if (andConditions.length > 0) {
		const existingAnd = resolvedFilter["$and"] as
			| Filter<Document>[]
			| undefined;
		resolvedFilter["$and"] = existingAnd
			? [...existingAnd, ...andConditions]
			: andConditions;
	}

	return resolvedFilter as Filter<Document>;
}

/**
 * Helper to resolve conditions arrays for logical operators like $and, $or, $nor
 */
async function resolveLogicalOperators<TResult extends DatrixEntry>(
	conditions: Filter<Document>[],
	tableName: string,
	client: MongoClient<TResult>,
	schemaRegistry: ISchemaRegistry,
): Promise<Filter<Document>[]> {
	const resolvedConditions: Filter<Document>[] = [];
	for (const condition of conditions) {
		const resolved = await resolveNestedWhere(
			condition,
			tableName,
			client,
			schemaRegistry,
		);
		resolvedConditions.push(resolved);
	}
	return resolvedConditions;
}

/**
 * Resolve relation conditions to matching parent IDs.
 */
async function resolveRelationIds<TResult extends DatrixEntry>(
	relation: {
		readonly kind: string;
		readonly model: string;
		readonly foreignKey?: string;
		readonly through?: string;
	},
	sourceSchema: SchemaDefinition,
	conditions: Filter<Document>,
	client: MongoClient<TResult>,
	schemaRegistry: ISchemaRegistry,
): Promise<readonly IdValue[]> {
	const targetSchema = schemaRegistry.get(relation.model);
	if (!targetSchema) return [];

	const targetCollection =
		targetSchema.tableName ?? relation.model.toLowerCase();

	// Recursively resolve any nested relation conditions in target
	const resolvedConditions = await resolveNestedWhere(
		conditions,
		targetCollection,
		client,
		schemaRegistry,
	);

	if (relation.kind === "belongsTo") {
		// Target IDs that match conditions
		return fetchUniqueIds(targetCollection, "id", resolvedConditions, client);
	}

	if (relation.kind === "hasOne" || relation.kind === "hasMany") {
		// FK values in target that match conditions
		return fetchUniqueIds(
			targetCollection,
			relation.foreignKey!,
			resolvedConditions,
			client,
		);
	}

	if (relation.kind === "manyToMany") {
		return resolveManyToMany(
			targetCollection,
			relation.through!,
			sourceSchema.name,
			relation.model,
			resolvedConditions,
			client,
			schemaRegistry,
		);
	}

	return [];
}

/**
 * Fetches matching documents and extracts unique IDs based on a specific field key.
 */
async function fetchUniqueIds<TResult extends DatrixEntry>(
	collection: string,
	fieldKey: string,
	conditions: Filter<Document>,
	client: MongoClient<TResult>,
): Promise<readonly IdValue[]> {
	const col = client.getCollection(collection);
	const sessionOpts = client.sessionOptions();

	const docs = await client.execute(`nestedWhere:${collection}`, () =>
		col
			.find(conditions, {
				...sessionOpts,
				projection: { _id: 0, [fieldKey]: 1 },
			})
			.toArray(),
	);

	const ids = new Set<IdValue>();
	for (const doc of docs) {
		const val = doc[fieldKey] as IdValue | undefined;
		if (val != null) ids.add(val);
	}
	return [...ids];
}

/**
 * ManyToMany: find target IDs matching conditions,
 * then look up junction table to get source IDs.
 */
async function resolveManyToMany<TResult extends DatrixEntry>(
	targetCollection: string,
	junctionCollection: string,
	sourceModelName: string,
	targetModelName: string,
	conditions: Filter<Document>,
	client: MongoClient<TResult>,
	schemaRegistry: ISchemaRegistry,
): Promise<readonly IdValue[]> {
	const { sourceFK, targetFK } = resolveJunctionForeignKeys(
		junctionCollection,
		sourceModelName,
		targetModelName,
		schemaRegistry,
	);

	// Step 1: find matching target IDs
	const targetCol = client.getCollection(targetCollection);
	const sessionOpts = client.sessionOptions();

	const targetDocs = await client.execute(
		`nestedWhere:${targetCollection}`,
		() =>
			targetCol
				.find(conditions, {
					...sessionOpts,
					projection: { _id: 0, id: 1 },
				})
				.toArray(),
	);

	const targetIds = targetDocs.map((d) => d["id"] as IdValue);
	if (targetIds.length === 0) return [];

	// Step 2: find source IDs from junction
	const junctionCol = client.getCollection(junctionCollection);
	const junctionDocs = await client.execute(
		`nestedWhere:${junctionCollection}`,
		() =>
			junctionCol
				.find(
					{ [targetFK]: { $in: targetIds } },
					{ ...sessionOpts, projection: { _id: 0, [sourceFK]: 1 } },
				)
				.toArray(),
	);

	const sourceIds = new Set<IdValue>();
	for (const doc of junctionDocs) {
		const fk = doc[sourceFK] as IdValue | undefined;
		if (fk != null) sourceIds.add(fk);
	}
	return [...sourceIds];
}

/** `{ $null: boolean }` on a relation field, only used for hasOne */
function isNullCheck(value: unknown): value is { readonly $null: boolean } {
	return typeof value === "object" && value !== null && "$null" in value;
}

/**
 * Logical operators that can appear as top-level keys in nested relation conditions.
 * These are NOT field-level comparison operators like $eq, $gt, etc.
 */
const LOGICAL_OPERATORS = new Set(["$and", "$or", "$nor", "$not"]);

/**
 * Check if a value looks like nested relation conditions
 * (object with field conditions, not a comparison operator or primitive)
 */
function isNestedCondition(value: unknown): boolean {
	if (
		typeof value !== "object" ||
		value === null ||
		Array.isArray(value) ||
		value instanceof Date
	) {
		return false;
	}
	const keys = Object.keys(value as Record<string, unknown>);
	if (keys.length === 0) return false;

	// If any key is a logical operator ($and, $or, etc.), this is a nested condition
	// because logical operators wrapping field conditions belong to the relation
	if (keys.some((k) => LOGICAL_OPERATORS.has(k))) return true;

	// If all keys start with $, it's field-level comparison operators ($eq, $gt, etc.)
	const allOperators = keys.every((k) => k.startsWith("$"));
	return !allOperators;
}
