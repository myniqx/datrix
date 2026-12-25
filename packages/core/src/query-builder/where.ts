/**
 * WHERE Clause Builder
 *
 * All WHERE-related operations: merging, validation, normalization.
 * Handles comparison operators, logical operators, nested conditions, and relation shortcuts.
 */

import type {
	ComparisonOperators,
	WhereClause,
} from "../types/core/query-builder";
import type {
	FieldType,
	SchemaDefinition,
	RelationField,
	ISchemaRegistry,
	DatrixEntry,
	FieldDefinition,
} from "../types/core/schema";
import {
	throwInvalidOperator,
	throwInvalidValue,
	throwMaxDepthExceeded,
	throwInvalidField,
	throwCoercionFailed,
	throwOutdatedAdapter,
} from "./error-helper";
import { getQueryField, getQueryFieldNames } from "../schema/fields";
import { isCanonicalUuid, normalizeUuid } from "../schema/id";

/**
 * All supported comparison operators
 */
export const COMPARISON_OPERATORS = [
	"$eq",
	"$ne",
	"$gt",
	"$gte",
	"$lt",
	"$lte",
	"$in",
	"$nin",
	"$like",
	"$ilike",
	"$startsWith",
	"$endsWith",
	"$istartsWith",
	"$iendsWith",
	"$contains",
	"$notContains",
	"$icontains",
	"$regex",
	"$exists",
	"$null",
	"$notNull",
] as const;

/**
 * Operators that always expect boolean values
 */
const BOOLEAN_OPERATORS = ["$exists", "$null", "$notNull"] as const;

/**
 * Operators that always expect string values (regardless of field type)
 */
const STRING_OPERATORS = [
	"$like",
	"$ilike",
	"$startsWith",
	"$endsWith",
	"$istartsWith",
	"$iendsWith",
	"$contains",
	"$notContains",
	"$icontains",
	"$regex",
] as const;

/**
 * Coerce a value to the expected field type
 *
 * API'den gelen string değerleri schema'daki field tipine göre dönüştürür.
 *
 * @param value - The value to coerce (often a string from API)
 * @param fieldDef - Field definition from schema
 * @param fieldName - Field name for error messages
 * @returns Coerced value in the correct type
 * @throws {DatrixQueryBuilderError} If coercion fails
 *
 * @example
 * ```ts
 * coerceValue("100", { type: "number" }, "price") // → 100
 * coerceValue("true", { type: "boolean" }, "active") // → true
 * coerceValue("2024-01-01", { type: "date" }, "createdAt") // → Date object
 * coerceValue("hello", { type: "number" }, "price") // → throws error
 * ```
 */
export function coerceValue(
	value: unknown,
	fieldDef: FieldDefinition,
	fieldName: string,
): unknown {
	// null/undefined pass through
	if (value === null || value === undefined) {
		return value;
	}

	// Already correct type - no coercion needed
	if (isCorrectType(value, fieldDef.type)) {
		return value;
	}

	// String coercion based on field type
	if (typeof value === "string") {
		return coerceString(value, fieldDef.type, fieldName);
	}

	// Array coercion (for $in, $nin operators)
	if (Array.isArray(value)) {
		return value.map((item) => coerceValue(item, fieldDef, fieldName));
	}

	// Value is not string and not correct type - error
	throwCoercionFailed(fieldName, value, fieldDef.type);
}

/**
 * Check if value is already the correct type
 *
 * Supports all FieldType values from schema.ts:
 * string, number, boolean, date, json, enum, array, relation, file
 */
function isCorrectType(value: unknown, fieldType: FieldType): boolean {
	switch (fieldType) {
		case "string":
		case "enum":
		case "file":
			return typeof value === "string";
		case "number":
			return typeof value === "number" && !Number.isNaN(value);
		case "uuid":
			return isCanonicalUuid(value);
		case "boolean":
			return typeof value === "boolean";
		case "date":
			return value instanceof Date && !Number.isNaN(value.getTime());
		case "json":
			return typeof value === "object";
		case "array":
			return Array.isArray(value);
		case "relation":
			// IDs are numeric end-to-end (auto-increment PK policy)
			return typeof value === "number" && !Number.isNaN(value);
		default:
			return true;
	}
}

/**
 * Coerce string value to target type
 *
 * Supports all FieldType values from schema.ts:
 * string, number, boolean, date, json, enum, array, relation, file
 */
function coerceString(
	value: string,
	fieldType: FieldType,
	fieldName: string,
): unknown {
	switch (fieldType) {
		case "string":
		case "enum":
		case "file":
			return value;

		case "number": {
			const num = Number(value);
			if (value.trim() === "" || Number.isNaN(num)) {
				throwCoercionFailed(fieldName, value, "number");
			}
			return num;
		}

		case "uuid": {
			const uuid = normalizeUuid(value);
			if (uuid === undefined) {
				throwCoercionFailed(fieldName, value, "uuid");
			}
			return uuid;
		}

		case "boolean": {
			const lower = value.toLowerCase();
			if (lower === "true" || lower === "1") {
				return true;
			}
			if (lower === "false" || lower === "0") {
				return false;
			}
			throwCoercionFailed(fieldName, value, "boolean");
		}

		case "date": {
			const date = new Date(value);
			if (Number.isNaN(date.getTime())) {
				throwCoercionFailed(fieldName, value, "date");
			}
			return date;
		}

		case "json": {
			try {
				return JSON.parse(value);
			} catch {
				throwCoercionFailed(fieldName, value, "json");
			}
		}

		case "array": {
			try {
				const parsed = JSON.parse(value);
				if (!Array.isArray(parsed)) {
					throwCoercionFailed(fieldName, value, "array");
				}
				return parsed;
			} catch {
				throwCoercionFailed(fieldName, value, "array");
			}
		}

		case "relation": {
			// IDs are numeric end-to-end — non-numeric strings must fail loudly
			const num = Number(value);
			if (value.trim() === "" || Number.isNaN(num)) {
				throwCoercionFailed(fieldName, value, "numeric id");
			}
			return num;
		}

		default:
			return value;
	}
}

/**
 * Maximum nesting depth for WHERE clauses to prevent stack overflow
 */
const MAX_WHERE_DEPTH = 10;

/**
 * Check if value is a comparison operator object
 */
export function isComparisonOperators(
	value: unknown,
): value is ComparisonOperators {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	return Object.keys(value).some((key) =>
		(COMPARISON_OPERATORS as readonly string[]).includes(key),
	);
}

/**
 * Check if value is a logical operator
 */
export function isLogicalOperator(key: string): boolean {
	return ["$and", "$or", "$not"].includes(key);
}

/**
 * Validate comparison operator value
 *
 * Note: This validation is lenient for string values because coercion
 * happens in normalizeWhereClause and will convert strings to proper types.
 * We only validate structural correctness here (e.g., $in must be array).
 *
 * @throws {DatrixQueryBuilderError} If operator or value is invalid
 */
export function validateComparisonOperator(
	field: string,
	operator: string,
	value: unknown,
	_fieldType: FieldType,
): void {
	switch (operator) {
		case "$eq":
		case "$ne":
			// Any primitive is valid (strings will be coerced later)
			if (
				typeof value !== "string" &&
				typeof value !== "number" &&
				typeof value !== "boolean" &&
				value !== null &&
				!(value instanceof Date)
			) {
				throwInvalidValue("where", field, value, "primitive value");
			}
			break;

		case "$gt":
		case "$gte":
		case "$lt":
		case "$lte":
			// Numbers, dates, or strings (strings will be coerced to number/date)
			if (
				typeof value !== "number" &&
				typeof value !== "string" &&
				!(value instanceof Date)
			) {
				throwInvalidValue("where", field, value, "number, Date, or string");
			}
			break;

		case "$in":
		case "$nin":
			// Array of primitives
			if (!Array.isArray(value)) {
				throwInvalidValue("where", field, value, "array");
			}
			break;

		case "$like":
		case "$ilike":
		case "$contains":
		case "$icontains":
		case "$notContains":
		case "$startsWith":
		case "$endsWith":
		case "$istartsWith":
		case "$iendsWith":
			// String only
			if (typeof value !== "string") {
				throwInvalidValue("where", field, value, "string");
			}
			break;

		case "$regex":
			// RegExp or string
			if (!(value instanceof RegExp) && typeof value !== "string") {
				throwInvalidValue("where", field, value, "RegExp or string");
			}
			break;

		case "$exists":
		case "$null":
		case "$notNull":
			// Boolean or string (strings like "true"/"false" will be coerced)
			if (typeof value !== "boolean" && typeof value !== "string") {
				throwInvalidValue("where", field, value, "boolean or string");
			}
			break;

		default:
			throwInvalidOperator(field, operator, COMPARISON_OPERATORS);
	}
}

/**
 * The operand of a logical operator has to be an object with conditions
 */
function assertCondition(operator: string, condition: unknown): void {
	if (
		typeof condition !== "object" ||
		condition === null ||
		Array.isArray(condition)
	) {
		throwInvalidValue("where", operator, condition, "condition object");
	}
}

/**
 * Validate where clause against schema
 * @param where - WHERE clause to validate
 * @param schema - Schema definition
 * @param schemaRegistry - Schema registry for nested relation validation
 * @param depth - Current nesting depth
 * @throws {DatrixQueryBuilderError} If where clause is invalid
 */
export function validateWhereClause<T extends DatrixEntry>(
	where: WhereClause<T>,
	schema: SchemaDefinition,
	schemaRegistry?: ISchemaRegistry,
	depth = 0,
): void {
	// Check depth limit
	if (depth > MAX_WHERE_DEPTH) {
		throwMaxDepthExceeded("where", depth, MAX_WHERE_DEPTH);
	}

	for (const [key, value] of Object.entries(where)) {
		// Handle logical operators
		if (isLogicalOperator(key)) {
			if (key === "$and" || key === "$or") {
				if (!Array.isArray(value)) {
					throwInvalidValue("where", key, value, "array of conditions");
				}

				// Recursively validate each condition
				for (const condition of value as readonly WhereClause<T>[]) {
					assertCondition(key, condition);
					validateWhereClause(condition, schema, schemaRegistry, depth + 1);
				}
			} else if (key === "$not") {
				assertCondition(key, value);
				// Recursively validate nested condition
				validateWhereClause(
					value as WhereClause<T>,
					schema,
					schemaRegistry,
					depth + 1,
				);
			}
			continue;
		}

		// Check field exists in schema
		const fieldDef = getQueryField(schema, key);
		if (!fieldDef) {
			throwInvalidField("where", key, getQueryFieldNames(schema));
		}

		// Handle relation fields
		if (fieldDef.type === "relation") {
			const relationField = fieldDef as RelationField;
			const isSingular =
				relationField.kind === "belongsTo" || relationField.kind === "hasOne";

			// Primitive value shortcut: { category: 2 }
			// Only defined for singular relations (FK equality). For hasMany/manyToMany
			// the semantics are ambiguous — require an explicit nested WHERE.
			if (typeof value === "string" || typeof value === "number") {
				if (!isSingular) {
					throwInvalidValue(
						"where",
						key,
						value,
						`a nested where clause — '${key}' is a ${relationField.kind} relation, use e.g. { ${key}: { id: ${String(value)} } }`,
					);
				}
				continue;
			}

			// null shortcut: { category: null } → FK IS NULL (singular relations only)
			if (value === null) {
				if (!isSingular) {
					throwInvalidValue(
						"where",
						key,
						value,
						`a nested where clause — null is not supported on ${relationField.kind} relations`,
					);
				}
				continue;
			}

			// Arrays are ambiguous for relations — reject explicitly
			if (Array.isArray(value)) {
				throwInvalidValue(
					"where",
					key,
					value,
					`a nested where clause — use e.g. { ${key}: { id: { $in: [...] } } }`,
				);
			}

			// Object value - could be $null/$notNull or nested WHERE
			if (
				typeof value === "object" &&
				value !== null &&
				!(value instanceof Date)
			) {
				const valueObj = value as Record<string, unknown>;
				const keys = Object.keys(valueObj);

				// Check for $null or $notNull operators on relation (FK null check)
				// { organization: { $null: true } } - valid for belongsTo/hasOne only:
				// hasMany/manyToMany have no FK on this table to null-check
				if (
					keys.length === 1 &&
					(keys[0] === "$null" || keys[0] === "$notNull")
				) {
					if (!isSingular) {
						throwInvalidValue(
							"where",
							key,
							keys[0],
							`a nested where clause — ${keys[0]} is not supported on ${relationField.kind} relations`,
						);
					}
					const opValue = valueObj[keys[0]];
					// Validate that the value is boolean or string that can be coerced
					if (typeof opValue !== "boolean" && typeof opValue !== "string") {
						throwInvalidValue("where", key, opValue, "boolean or string");
					}
					continue;
				}

				// Nested WHERE for relation - validate against target schema
				if (schemaRegistry) {
					const targetSchema = schemaRegistry.get(relationField.model);
					if (targetSchema) {
						validateWhereClause(
							value as WhereClause<T>,
							targetSchema,
							schemaRegistry,
							depth + 1,
						);
					}
				}
				continue;
			}

			// Anything else (boolean, Date, null...) has no defined relation semantics
			throwInvalidValue(
				"where",
				key,
				value,
				"a numeric id (belongsTo/hasOne) or a nested where clause",
			);
		}

		// Handle comparison operators
		if (isComparisonOperators(value)) {
			const ops = value as ComparisonOperators;
			for (const [operator, opValue] of Object.entries(ops)) {
				validateComparisonOperator(key, operator, opValue, fieldDef.type);
			}
		}
		// Simple equality check
		else {
			// Validate primitive value
			if (
				typeof value !== "string" &&
				typeof value !== "number" &&
				typeof value !== "boolean" &&
				value !== null &&
				!(value instanceof Date)
			) {
				const operator = Object.keys(value ?? {}).find((name) =>
					name.startsWith("$"),
				);
				if (operator) {
					throwInvalidOperator(key, operator, COMPARISON_OPERATORS);
				}
				throwInvalidValue("where", key, value, "primitive value");
			}
		}
	}
}

/**
 * Normalize and validate WHERE arrays
 *
 * Complete WHERE processing pipeline:
 * 1. Merge multiple .where() calls with $and
 * 2. Validate fields and operators (BEFORE normalization)
 *    - Including nested relation WHERE validation
 * 3. Normalize relation shortcuts (category: 2 → categoryId: { $eq: 2 })
 * 4. Recursively process logical operators ($and, $or, $not)
 *
 * @param wheres - Array of where clauses from multiple .where() calls
 * @param schema - Schema definition for validation and normalization
 * @param registry - Schema registry for nested relation validation
 * @returns Normalized and validated WHERE clause
 *
 * @example
 * ```ts
 * // Multiple where calls
 * normalizeWhere([{ age: { $gte: 18 } }, { role: 'admin' }], schema, registry)
 * // → { $and: [{ age: { $gte: 18 } }, { role: 'admin' }] }
 *
 * // Relation shortcut normalization
 * normalizeWhere([{ category: 2 }], productSchema, registry)
 * // → { categoryId: { $eq: 2 } }
 *
 * // Nested relation WHERE validation
 * normalizeWhere([{ category: { invalidField: 'value' } }], productSchema, registry)
 * // → throws DatrixQueryBuilderError (invalidField doesn't exist in Category schema)
 *
 * // Validation errors caught first
 * normalizeWhere([{ invalidField: 'value' }], schema, registry)
 * // → throws DatrixQueryBuilderError (BEFORE normalization)
 * ```
 */
export function normalizeWhere<T extends DatrixEntry>(
	wheres: WhereClause<T>[] | undefined,
	schema: SchemaDefinition,
	registry: ISchemaRegistry,
): WhereClause<T> | undefined {
	if (!wheres || wheres.length === 0) {
		return undefined;
	}

	// 1. Merge multiple where clauses with $and
	let mergedWhere: WhereClause<T>;
	if (wheres.length === 1) {
		mergedWhere = wheres[0]!;
	} else {
		mergedWhere = { $and: wheres } as WhereClause<T>;
	}

	// 2. Validate BEFORE normalization (catches errors early)
	//    Including nested relation WHERE validation
	validateWhereClause(mergedWhere, schema, registry);

	// 3. Normalize relation shortcuts and logical operators
	return normalizeWhereClause(mergedWhere, schema, registry);
}

/**
 * `null`, `{ $null }` or `{ $notNull }` on a relation to a single record, or a
 * null check on only its id: whether it asks for records without a related one.
 * undefined for any other value.
 */
function relationNullCheck(value: unknown, key: string): boolean | undefined {
	if (value === null) return true;
	if (typeof value !== "object") return undefined;
	const entries = Object.entries(value);
	const [operator, operand] = entries[0] ?? [];
	if (entries.length !== 1) return undefined;
	if (operator === "id") return idNullCheck(operand, key);
	if (operator !== "$null" && operator !== "$notNull") return undefined;
	const wanted = coerceValue(operand, { type: "boolean" }, key) as boolean;
	return operator === "$null" ? wanted : !wanted;
}

function idNullCheck(value: unknown, key: string): boolean | undefined {
	if (value === null) return true;
	if (typeof value !== "object") return undefined;
	const entries = Object.entries(value as object);
	const [operator, operand] = entries[0] ?? [];
	if (entries.length !== 1) return undefined;
	if (operator === "$eq" || operator === "$ne") {
		return operand === null ? operator === "$eq" : undefined;
	}
	return relationNullCheck(
		operator === "$exists" ? { $notNull: operand } : value,
		key,
	);
}

/**
 * Normalize WHERE clause recursively
 *
 * Internal function that handles:
 * - Type coercion: "100" → 100 (based on field type)
 * - Relation shortcuts: { category: 2 } → { categoryId: { $eq: 2 } }
 *   For hasOne: { profile: 2 } → { profile: { id: { $eq: 2 } } } and every form
 *   of "has no / has a related record" → { profile: { $null: true | false } }
 * - Nested relation WHERE: Recursively normalize target schema
 * - Logical operators: Recursively process $and, $or, $not
 * - Comparison operators: Coerce values inside $eq, $gt, $in, etc.
 *
 * @param where - WHERE clause to normalize
 * @param schema - Schema definition
 * @param registry - Schema registry for nested relation schemas
 * @returns Normalized WHERE clause with coerced values
 */
function normalizeWhereClause<T extends DatrixEntry>(
	where: WhereClause<T>,
	schema: SchemaDefinition,
	registry: ISchemaRegistry,
): WhereClause<T> {
	const normalized: Record<string, unknown> = {};
	/** `{ team: 5, teamId: { $ne: 3 } }` sets the same column twice */
	const sameColumn: Record<string, unknown>[] = [];
	const setForeignKey = (foreignKey: string, condition: unknown): void => {
		if (Object.hasOwn(where, foreignKey))
			sameColumn.push({ [foreignKey]: condition });
		else normalized[foreignKey] = condition;
	};

	for (const [key, value] of Object.entries(where)) {
		// Handle logical operators recursively
		if (key === "$and" || key === "$or") {
			normalized[key] = (value as WhereClause<T>[]).map((clause) =>
				normalizeWhereClause(clause, schema, registry),
			);
			continue;
		}

		if (key === "$not") {
			normalized[key] = normalizeWhereClause(
				value as WhereClause<T>,
				schema,
				registry,
			);
			continue;
		}

		// Get field definition
		const fieldDef = getQueryField(schema, key);
		if (!fieldDef) {
			// Unknown field - keep as-is (validation will catch this)
			normalized[key] = value;
			continue;
		}

		// Handle relation fields
		if (fieldDef.type === "relation") {
			const relationField = fieldDef as RelationField;
			const kind = relationField.kind;

			// hasOne: the FK is in the related table, so nothing can be written
			// into this one. The shortcuts become a condition on the relation.
			if (kind === "hasOne") {
				const isId = typeof value === "string" || typeof value === "number";
				const isNull = isId ? undefined : relationNullCheck(value, key);
				if ((isId || isNull !== undefined) && registry.outdatedAdapter) {
					// Some of them would not fail, but match nothing
					throwOutdatedAdapter(key, registry.outdatedAdapter);
				}
				if (isId) {
					const idDef: FieldDefinition = registry.get(relationField.model)
						?.fields["id"] ?? { type: "number" };
					normalized[key] = { id: { $eq: coerceValue(value, idDef, key) } };
					continue;
				}
				if (isNull !== undefined) {
					normalized[key] = { $null: isNull };
					continue;
				}
			}

			// belongsTo (FK in current table): shortcut normalization
			if (kind === "belongsTo") {
				const foreignKey = relationField.foreignKey!;

				// Primitive value shortcut: { category: 2 } → { categoryId: { $eq: 2 } }
				if (typeof value === "string" || typeof value === "number") {
					// Coerce against the id column type (int or uuid)
					const fkDef: FieldDefinition = schema.fields[foreignKey] ??
						registry.get(relationField.model)?.fields["id"] ?? {
							type: "number",
						};
					const coercedValue = coerceValue(value, fkDef, key);
					setForeignKey(foreignKey, { $eq: coercedValue });
					continue;
				}

				// { category: null }, { category: { $notNull: true } } or
				// { category: { id: null } } → { categoryId: { $null: … } }
				const isNull = relationNullCheck(value, key);
				if (isNull !== undefined) {
					setForeignKey(foreignKey, { $null: isNull });
					continue;
				}
			}

			// Nested WHERE (all relation kinds) — recursively normalize against
			// the target schema so adapters receive validated, coerced clauses
			if (
				typeof value === "object" &&
				value !== null &&
				!Array.isArray(value) &&
				!(value instanceof Date)
			) {
				const targetSchema = registry.get(relationField.model);
				if (targetSchema) {
					normalized[key] = normalizeWhereClause(
						value as WhereClause<T>,
						targetSchema,
						registry,
					);
					continue;
				}
			}

			// Anything else was already rejected by validateWhereClause
			normalized[key] = value;
			continue;
		}

		// Handle comparison operators - coerce values inside
		if (isComparisonOperators(value)) {
			const coercedOps: Record<string, unknown> = {};
			for (const [operator, opValue] of Object.entries(
				value as ComparisonOperators,
			)) {
				// Boolean operators - $exists, $null, $notNull
				if ((BOOLEAN_OPERATORS as readonly string[]).includes(operator)) {
					coercedOps[operator] = coerceValue(opValue, { type: "boolean" }, key);
				}
				// String operators - always keep as string regardless of field type
				else if ((STRING_OPERATORS as readonly string[]).includes(operator)) {
					coercedOps[operator] = opValue; // Keep as string
				}
				// All other operators - coerce based on field type
				else {
					coercedOps[operator] = coerceValue(opValue, fieldDef, key);
				}
			}
			normalized[key] = coercedOps;
			continue;
		}

		// Simple equality - coerce based on field type
		normalized[key] = coerceValue(value, fieldDef, key);
	}

	if (sameColumn.length > 0) {
		normalized["$and"] = [
			...((normalized["$and"] as unknown[] | undefined) ?? []),
			...sameColumn,
		];
	}

	return normalized as WhereClause<T>;
}
