import { isDeepStrictEqual } from "node:util";
import {
	WhereClause,
	FallbackOrderByItem,
	ComparisonOperators,
	QuerySelectObject,
	QuerySelect,
	QueryCountObject,
} from "@datrix/core";
import {
	DatrixEntry,
	DatrixRecord,
	RelationField,
	SchemaDefinition,
} from "@datrix/core";
import { JsonTableFile } from "./types";
import type { JsonAdapter } from "./adapter";
import {
	throwInvalidRelationWhereSyntax,
	throwInvalidWhereField,
	throwQueryError,
} from "@datrix/core";
import {
	storedValue,
	resolveForeignKey,
	resolveJunctionForeignKeys,
	resolveJunctionTableName,
	defaultSelectFromSchema,
	normalizeStoredId,
} from "./table-utils";

export class JsonQueryRunner {
	private schema: SchemaDefinition | undefined;

	constructor(
		private table: JsonTableFile,
		private adapter: JsonAdapter,
		schema?: SchemaDefinition,
	) {
		this.schema = schema;
	}

	get tableData(): JsonTableFile {
		return this.table;
	}

	get tableSchema(): SchemaDefinition | undefined {
		return this.schema;
	}

	get adapterRef(): JsonAdapter {
		return this.adapter;
	}

	async run<T extends DatrixEntry = DatrixRecord>(
		query: QuerySelectObject<T> | QueryCountObject<T>,
	): Promise<Partial<T>[]> {
		let result = this.table.data as T[];

		// 1. Filter (async for nested relation WHERE support)
		if (query.where) {
			const matchResults = await Promise.all(
				result.map((item) => this.match(item, query.where!)),
			);
			result = result.filter((_, i) => matchResults[i]);
		} else if (
			query.type === "select" &&
			query.orderBy &&
			query.orderBy.length > 0
		) {
			// No filter but need sort - must copy to avoid mutating original
			result = [...result];
		}

		if (query.type === "count") {
			return result;
		}

		// 2. Sort (mutates array in-place) — must run BEFORE projection, since
		// orderBy may reference a field that isn't in `select`.
		if (query.orderBy && query.orderBy.length > 0) {
			result.sort((a, b) =>
				this.sort(
					a as Record<string, unknown>,
					b as Record<string, unknown>,
					query.orderBy!,
				),
			);
		}

		// 3. Offset/Limit. With `distinct` they count the rows of the result
		if (!query.distinct) result = applyWindow(result, query);

		// 4. Project & Distinct (distinct must run AFTER projection — it dedupes
		// the projected shape, not the raw rows)
		const effectiveSelect =
			query.select ?? defaultSelectFromSchema<T>(this.schema);
		if (effectiveSelect || query.distinct) {
			result = this.project(result, effectiveSelect, query.distinct) as T[];
		}

		return query.distinct ? applyWindow(result, query) : result;
	}

	/**
	 * Run query without projection (for populate workflow)
	 * Applies WHERE, ORDER BY, OFFSET, LIMIT but keeps all fields
	 */
	async filterAndSort<T extends DatrixEntry>(
		query: QuerySelectObject<T>,
	): Promise<T[]> {
		let result = this.table.data as T[];

		// 1. Filter (async for nested relation WHERE support)
		if (query.where) {
			const matchResults = await Promise.all(
				result.map((item) => this.match(item, query.where!)),
			);
			result = result.filter((_, i) => matchResults[i]);
		} else if (query.orderBy && query.orderBy.length > 0) {
			// No filter but need sort - must copy to avoid mutating original
			result = [...result];
		}

		// 2. Sort (mutates array in-place)
		if (query.orderBy && query.orderBy.length > 0) {
			result.sort((a, b) =>
				this.sort(
					a as Record<string, unknown>,
					b as Record<string, unknown>,
					query.orderBy!,
				),
			);
		}

		// 3. Offset/Limit
		return applyWindow(result, query);
	}

	// Exposed for Adapter's RETURNING clause usage
	public projectData<T extends DatrixEntry>(
		data: T[],
		select?: QuerySelect<T>,
		distinct?: boolean,
	): Partial<T>[] {
		return this.project(data, select, distinct);
	}

	/**
	 * Exposed for grouped-count `having` filtering. `having` only ever
	 * references `groupBy` fields (real schema fields — core rejects any
	 * other field in `having`), so the table schema applies unchanged.
	 */
	public async matchWhere<T extends DatrixEntry>(
		item: Record<string, unknown>,
		where: WhereClause<T>,
	): Promise<boolean> {
		return this.match(item as T, where);
	}

	private project<T extends DatrixEntry>(
		data: T[],
		select?: QuerySelect<T>,
		distinct?: boolean,
	): Partial<T>[] {
		let result: any[] = data;

		// Projection
		if (select && (select as unknown as string) !== "*") {
			result = data.map((item) => {
				const projected: any = {};
				for (const field of select) {
					projected[field] = storedValue(
						item as Record<string, unknown>,
						field as string,
					);
				}
				return projected;
			});
		}

		// Distinct
		if (distinct) {
			const seen = new Set<string>();
			result = result.filter((item) => {
				const key = JSON.stringify(item); // Simple serialization for distinct check
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
		}

		return result;
	}

	/**
	 * Match WHERE clause against an item
	 *
	 * **NEW:** Now supports nested relation WHERE queries!
	 *
	 * @param item - The record to match against
	 * @param where - WHERE clause (may contain nested relation conditions)
	 * @param overrideSchema - Optional schema to use instead of this.table.schema (for nested relation matching)
	 * @returns True if item matches all conditions
	 *
	 * @example
	 * ```ts
	 * // Simple WHERE
	 * await match(item, { price: { $gt: 10 } })
	 *
	 * // Nested relation WHERE
	 * await match(item, {
	 *   author: {  // Relation field
	 *     verified: { $eq: true }
	 *   }
	 * })
	 * ```
	 */
	private async match<T extends DatrixEntry>(
		item: any,
		where: WhereClause<T>,
		overrideSchema?: SchemaDefinition,
	): Promise<boolean> {
		const schema = overrideSchema ?? this.schema;

		for (const [key, value] of Object.entries(where)) {
			// Handle logical operators
			if (key === "$and") {
				const results = await Promise.all(
					(value as WhereClause<T>[]).map((cond) =>
						this.match(item, cond, schema),
					),
				);
				if (!results.every((r) => r)) return false;
				continue;
			}
			if (key === "$or") {
				const results = await Promise.all(
					(value as WhereClause<T>[]).map((cond) =>
						this.match(item, cond, schema),
					),
				);
				if (!results.some((r) => r)) return false;
				continue;
			}
			if (key === "$not") {
				if (await this.match(item, value as WhereClause<T>, schema))
					return false;
				continue;
			}

			// ✨ NEW: Check if this field is a RELATION
			const fieldDef = schema?.fields?.[key];
			if (fieldDef?.type === "relation") {
				// This is a nested relation WHERE!
				const matched = await this.matchRelation(
					item,
					key,
					value as WhereClause<T>,
					fieldDef,
					schema,
				);
				if (!matched) {
					return false;
				}
				continue;
			}

			// Regular field matching (existing logic)
			// Validate that field exists in schema (catch typos and invalid fields)
			if (schema && !schema.fields[key]) {
				throwInvalidWhereField({
					adapter: "json",
					field: key,
					schemaName: schema.name,
					availableFields: Object.keys(schema.fields),
				});
			}

			const itemValue = storedValue(item as Record<string, unknown>, key);

			if (value === null) {
				if (itemValue !== null && itemValue !== undefined) return false;
			} else if (
				typeof value === "object" &&
				!Array.isArray(value) &&
				!(value instanceof Date)
			) {
				// Check if this is a ComparisonOperators object or nested WHERE
				// If it has operator keys ($eq, $gt, etc.), it's operators
				const isOperators = Object.keys(value).some((k) => k.startsWith("$"));
				if (isOperators) {
					// Operators
					if (
						!this.matchOperators(
							itemValue,
							value as ComparisonOperators,
							key,
							schema,
						)
					)
						return false;
				} else {
					// Not operators and not a relation - treat as direct equality
					if (!this.compareValues(itemValue, value, key, schema)) return false;
				}
			} else {
				// Direct equality - type-aware comparison
				if (!this.compareValues(itemValue, value, key, schema)) return false;
			}
		}
		return true;
	}

	/**
	 * Match nested relation WHERE
	 *
	 * Loads the related record(s) and recursively matches the nested WHERE clause.
	 *
	 * @param item - Current record
	 * @param relationName - Name of the relation field
	 * @param relationWhere - Nested WHERE clause for the relation
	 * @param relationField - Relation field definition
	 * @param schema - Schema of the record, not of the query: relations can nest
	 * @returns True if relation matches
	 */
	private async matchRelation<T extends DatrixEntry>(
		item: any,
		relationName: string,
		relationWhere: WhereClause<T>,
		relationField: RelationField,
		schema: SchemaDefinition | undefined,
	): Promise<boolean> {
		const foreignKey = resolveForeignKey(
			relationName,
			relationField,
			schema?.name ?? "",
		);
		const targetModelName = relationField.model;
		const kind = relationField.kind;

		// { profile: { $null: true } }: whether any record points at this one
		if (kind === "hasOne" && "$null" in relationWhere) {
			const related = await this.matchRelation(
				item,
				relationName,
				{} as WhereClause<T>,
				relationField,
				schema,
			);
			return related !== relationWhere["$null"];
		}

		// Validate: Ensure relationWhere is not using comparison operators directly
		// Valid:   { user: { id: { $eq: 1 } } }
		// Valid:   { user: { $and: [{ id: { $eq: 1 } }] } } (logical operator)
		// Invalid: { user: { $eq: 1 } } (comparison operator)
		if (typeof relationWhere === "object" && relationWhere !== null) {
			const keys = Object.keys(relationWhere);
			const logicalOps = new Set(["$and", "$or", "$not"]);
			const hasOnlyComparisonOperators =
				keys.length > 0 &&
				keys.every((k) => k.startsWith("$")) &&
				!keys.some((k) => logicalOps.has(k));

			if (hasOnlyComparisonOperators) {
				throwInvalidRelationWhereSyntax({
					adapter: "json",
					relationName,
					schemaName: schema?.name ?? "unknown",
					foreignKey,
				});
			}
		}

		// Get related ID(s) from current record
		if (kind === "belongsTo") {
			// Single relation - check FK value
			const relatedId = item[foreignKey];
			if (relatedId === null || relatedId === undefined) {
				// No relation - doesn't match
				return false;
			}

			// Get target schema for validation
			const targetSchema =
				await this.adapter.getSchemaByModelName(targetModelName);
			if (!targetSchema) {
				return false;
			}

			// Load related record
			const relatedRecord = await this.loadRelatedRecord(
				targetModelName,
				relatedId,
			);
			if (!relatedRecord) {
				return false;
			}

			// Recursively match nested WHERE on related record with target schema
			return await this.match(relatedRecord, relationWhere, targetSchema);
		}

		if (kind === "hasOne" || kind === "hasMany") {
			// Target table holds the FK pointing back to this record
			const sourceId = item["id"] as number | string | undefined;
			if (sourceId === null || sourceId === undefined) {
				return false;
			}

			const targetSchema =
				await this.adapter.getSchemaByModelName(targetModelName);
			if (!targetSchema) {
				return false;
			}

			const targetTable =
				targetSchema.tableName ?? targetModelName.toLowerCase();
			const targetTableData = await this.adapter.getCachedTable(targetTable);
			if (!targetTableData) {
				return false;
			}

			// Use the foreignKey directly from the relation definition.
			// Schema authors must specify explicit foreignKey when the inverse
			// belongsTo uses a different name (e.g. foreignKey: "authorId").
			const relatedRecords = (
				targetTableData.data as Record<string, unknown>[]
			).filter(
				(r) => normalizeStoredId(r[foreignKey]) === normalizeStoredId(sourceId),
			);

			for (const related of relatedRecords) {
				const matches = await this.match(related, relationWhere, targetSchema);
				if (matches) return true;
			}
			return false;
		}

		if (kind === "manyToMany") {
			// Junction table bridges this record and target records
			const junctionTableName = resolveJunctionTableName(
				relationField,
				schema?.name ?? "",
			);

			const sourceId = item["id"] as number | string | undefined;
			if (sourceId === null || sourceId === undefined) {
				return false;
			}

			const junctionTableData =
				await this.adapter.getCachedTable(junctionTableName);
			if (!junctionTableData) {
				return false;
			}

			// Determine FK column names in junction table (e.g. userId, roleId).
			// Self-referential manyToMany uses source<Model>Id/target<Model>Id,
			// which cannot be derived from the model name alone — resolve from
			// the junction schema's registered belongsTo fields instead.
			const currentModelName = schema?.name ?? "";
			const { sourceFK, targetFK } = await resolveJunctionForeignKeys(
				junctionTableName,
				currentModelName,
				targetModelName,
				this.adapter,
			);

			// Collect target IDs from junction rows matching this source
			const targetIds = (junctionTableData.data as Record<string, unknown>[])
				.filter((row) => {
					const rowSourceId = row[sourceFK];
					return normalizeStoredId(rowSourceId) === normalizeStoredId(sourceId);
				})
				.map((row) => normalizeStoredId(row[targetFK]))
				.filter((id) => id !== null && id !== undefined);

			if (targetIds.length === 0) {
				return false;
			}

			const targetSchema =
				await this.adapter.getSchemaByModelName(targetModelName);
			if (!targetSchema) {
				return false;
			}

			const targetTable =
				targetSchema.tableName ?? targetModelName.toLowerCase();
			const targetTableData = await this.adapter.getCachedTable(targetTable);
			if (!targetTableData) {
				return false;
			}

			// Check if any target record matches the nested WHERE
			const targetRecords = (
				targetTableData.data as Record<string, unknown>[]
			).filter((r) => targetIds.includes(r["id"] as number));

			for (const target of targetRecords) {
				const matches = await this.match(target, relationWhere, targetSchema);
				if (matches) return true;
			}
			return false;
		}

		return false;
	}

	/**
	 * Load a related record from adapter's cache
	 *
	 * Uses getCachedTable which reads from cache or disk if needed.
	 *
	 * @param modelName - Target model name
	 * @param id - Record ID to load
	 * @returns Related record or null
	 */
	private async loadRelatedRecord(
		modelName: string,
		id: string | number,
	): Promise<Record<string, unknown> | null> {
		try {
			// Get target schema from adapter (cache-aware, no Datrix dependency)
			const targetSchema = await this.adapter.getSchemaByModelName(modelName);
			if (!targetSchema) {
				return null;
			}

			const targetTable = targetSchema.tableName ?? modelName.toLowerCase();

			// Get table data from adapter's cache (async - reads from disk if cache stale)
			const tableData = await this.adapter.getCachedTable(targetTable);
			if (!tableData) {
				return null;
			}

			// Find record by ID
			const relatedData = tableData.data as Record<string, unknown>[];
			const record = relatedData.find((r) => r["id"] === id);

			return record ?? null;
		} catch {
			return null;
		}
	}

	private compareValues(
		itemValue: any,
		queryValue: any,
		fieldName: string,
		schema: SchemaDefinition | undefined,
	): boolean {
		// A missing value counts as null, and equals nothing else
		const isMissing = itemValue === null || itemValue === undefined;
		if (queryValue === null || isMissing) {
			return queryValue === null && isMissing;
		}

		const fieldDef = schema?.fields[fieldName];

		// No schema or field definition - use strict equality
		if (!fieldDef) {
			return itemValue === queryValue;
		}

		// Type coercion based on field type
		const fieldType = fieldDef.type;

		if (fieldType === "number") {
			const itemNum = Number(itemValue);
			const queryNum = Number(queryValue);
			return !isNaN(itemNum) && !isNaN(queryNum) && itemNum === queryNum;
		}

		if (fieldType === "string") {
			return String(itemValue) === String(queryValue);
		}

		if (fieldType === "boolean") {
			return Boolean(itemValue) === Boolean(queryValue);
		}

		if (fieldType === "date") {
			const itemTime = new Date(itemValue as string | number | Date).getTime();
			const queryTime = new Date(
				queryValue as string | number | Date,
			).getTime();
			return !isNaN(itemTime) && !isNaN(queryTime) && itemTime === queryTime;
		}

		if (fieldType === "json" || fieldType === "array") {
			return isDeepStrictEqual(itemValue, queryValue);
		}

		// Default: strict equality
		return itemValue === queryValue;
	}

	private matchOperators(
		value: any,
		operators: ComparisonOperators,
		fieldName: string,
		schema: SchemaDefinition | undefined,
	): boolean {
		for (const [op, opValue] of Object.entries(operators)) {
			if (value === null || value === undefined) {
				if (!matchesMissing(op, opValue)) return false;
				continue;
			}
			switch (op) {
				case "$eq":
					if (!this.compareValues(value, opValue, fieldName, schema))
						return false;
					break;
				case "$ne":
					if (this.compareValues(value, opValue, fieldName, schema))
						return false;
					break;
				case "$gt": {
					const coercedVal = this.coerceForComparison(value, fieldName, schema);
					const coercedOp = this.coerceForComparison(
						opValue,
						fieldName,
						schema,
					);
					if (!(this.compare(coercedVal, coercedOp) > 0)) return false;
					break;
				}
				case "$gte": {
					const coercedVal = this.coerceForComparison(value, fieldName, schema);
					const coercedOp = this.coerceForComparison(
						opValue,
						fieldName,
						schema,
					);
					if (!(this.compare(coercedVal, coercedOp) >= 0)) return false;
					break;
				}
				case "$lt": {
					const coercedVal = this.coerceForComparison(value, fieldName, schema);
					const coercedOp = this.coerceForComparison(
						opValue,
						fieldName,
						schema,
					);
					if (!(this.compare(coercedVal, coercedOp) < 0)) return false;
					break;
				}
				case "$lte": {
					const coercedVal = this.coerceForComparison(value, fieldName, schema);
					const coercedOp = this.coerceForComparison(
						opValue,
						fieldName,
						schema,
					);
					if (!(this.compare(coercedVal, coercedOp) <= 0)) return false;
					break;
				}
				case "$in": {
					const coercedValue = this.coerceForComparison(
						value,
						fieldName,
						schema,
					);
					const coercedArray = (opValue as unknown[]).map((v) =>
						this.coerceForComparison(v, fieldName, schema),
					);
					if (!coercedArray.includes(coercedValue)) return false;
					break;
				}
				case "$nin": {
					const coercedValue = this.coerceForComparison(
						value,
						fieldName,
						schema,
					);
					const coercedArray = (opValue as unknown[]).map((v) =>
						this.coerceForComparison(v, fieldName, schema),
					);
					if (coercedArray.includes(coercedValue)) return false;
					break;
				}
				case "$exists":
				case "$notNull":
					if (!opValue) return false;
					break;
				case "$null":
					if (opValue) return false;
					break;
				case "$like":
				case "$ilike": {
					const pattern = (opValue as string)
						.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
						.replace(/%/g, ".*")
						.replace(/_/g, ".");
					const flags = op === "$ilike" ? "i" : "";
					const regex = new RegExp(`^${pattern}$`, flags);
					if (!regex.test(String(value))) return false;
					break;
				}
				case "$contains":
					if (!String(value).includes(String(opValue))) return false;
					break;
				case "$icontains":
					if (
						!String(value).toLowerCase().includes(String(opValue).toLowerCase())
					)
						return false;
					break;
				case "$notContains":
					if (String(value).includes(String(opValue))) return false;
					break;
				case "$startsWith":
					if (!String(value).startsWith(String(opValue))) return false;
					break;
				case "$endsWith":
					if (!String(value).endsWith(String(opValue))) return false;
					break;
				case "$istartsWith":
					if (
						!String(value)
							.toLowerCase()
							.startsWith(String(opValue).toLowerCase())
					)
						return false;
					break;
				case "$iendsWith":
					if (
						!String(value).toLowerCase().endsWith(String(opValue).toLowerCase())
					)
						return false;
					break;
				case "$regex": {
					const regex =
						opValue instanceof RegExp ? opValue : new RegExp(opValue as string);
					if (!regex.test(String(value))) return false;
					break;
				}
				default:
					throwQueryError({
						adapter: "json",
						message: `Unsupported operator '${op}' for field '${fieldName}'`,
					});
			}
		}
		return true;
	}

	private coerceForComparison(
		value: unknown,
		fieldName: string,
		schema: SchemaDefinition | undefined,
	): unknown {
		// Preserve null/undefined as-is
		if (value === null || value === undefined) {
			return value;
		}

		const fieldDef = schema?.fields[fieldName];

		if (!fieldDef) return value;

		const fieldType = fieldDef.type;

		if (fieldType === "number") {
			const num = Number(value);
			return isNaN(num) ? value : num;
		}

		if (fieldType === "string") {
			return String(value);
		}

		if (fieldType === "date") {
			const time = new Date(value as string | number | Date).getTime();
			return isNaN(time) ? value : time;
		}

		return value;
	}

	/** NaN if the values have no order. Text follows the locale of the adapter. */
	private compare(a: unknown, b: unknown): number {
		if (
			this.adapter.collator &&
			typeof a === "string" &&
			typeof b === "string"
		) {
			return this.adapter.collator.compare(a, b);
		}
		if ((a as number) < (b as number)) return -1;
		if ((a as number) > (b as number)) return 1;
		return a === b ? 0 : NaN;
	}

	private sort(
		a: Record<string, unknown>,
		b: Record<string, unknown>,
		orderBy: readonly FallbackOrderByItem[],
	): number {
		for (const { field, direction, nulls } of orderBy) {
			const valA = this.coerceForComparison(
				storedValue(a, field),
				field,
				this.schema,
			);
			const valB = this.coerceForComparison(
				storedValue(b, field),
				field,
				this.schema,
			);
			const emptyA = valA === null || valA === undefined;
			const emptyB = valB === null || valB === undefined;

			if (emptyA || emptyB) {
				if (emptyA && emptyB) continue;
				const first = nulls ?? (direction === "asc" ? "first" : "last");
				return emptyA === (first === "first") ? -1 : 1;
			}

			const order = this.compare(valA, valB);
			if (order) return direction === "asc" ? order : -order;
		}
		return 0;
	}
}

/** The rows `limit` and `offset` leave */
export function applyWindow<T>(
	rows: T[],
	window: {
		readonly limit?: number | undefined;
		readonly offset?: number | undefined;
	},
): T[] {
	const start = window.offset ?? 0;
	if (window.limit !== undefined) {
		return rows.slice(start, start + window.limit);
	}
	return start > 0 ? rows.slice(start) : rows;
}

/**
 * Whether an operator finds records without a value: only if it asks for null,
 * or excludes something else.
 */
function matchesMissing(operator: string, operand: unknown): boolean {
	switch (operator) {
		case "$eq":
			return operand === null;
		case "$ne":
			return operand !== null;
		case "$in":
			return (operand as unknown[]).includes(null);
		case "$nin":
			return !(operand as unknown[]).includes(null);
		case "$notContains":
			return true;
		case "$null":
			return Boolean(operand);
		case "$notNull":
		case "$exists":
			return !operand;
		default:
			return false;
	}
}
