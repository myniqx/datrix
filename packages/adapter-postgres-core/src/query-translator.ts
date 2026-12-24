/**
 * PostgreSQL Query Translator (~350 LOC)
 *
 * Translates database-agnostic QueryObject to PostgreSQL SQL.
 * Handles WHERE clauses, pagination, and all operators.
 */

import type {
	QueryObject,
	WhereClause,
	ComparisonOperators,
	QueryCountObject,
	QueryInsertObject,
	QueryUpdateObject,
	QueryDeleteObject,
	QuerySelect,
	QuerySelectObject,
	QueryUpsertObject,
} from "@datrix/core";
import type { QueryTranslator } from "@datrix/core";
import {
	buildFieldCondition,
	buildRelationExists,
	DatrixAdapterError,
	throwQueryError,
} from "@datrix/core";
import type {
	SchemaDefinition,
	FieldDefinition,
	ISchemaRegistry,
	RelationField,
} from "@datrix/core";
import { DatrixEntry } from "@datrix/core";
import { PostgresQueryObject, TranslateResult } from "./types";

/**
 * Maximum nesting depth for WHERE clauses to prevent stack overflow
 */
const MAX_WHERE_DEPTH = 10;

/** Whether a column can be without a value. Unknown ones are taken for it. */
export function isOptionalColumn(
	schema: SchemaDefinition | undefined,
	column: string,
): boolean {
	return column !== "id" && schema?.fields[column]?.required !== true;
}

/**
 * PostgreSQL query translator implementation
 */
export class PostgresQueryTranslator implements QueryTranslator {
	private paramIndex = 0;
	private params: unknown[] = [];
	private schemaRegistry: ISchemaRegistry;

	constructor(schemaRegistry: ISchemaRegistry) {
		this.schemaRegistry = schemaRegistry;
	}

	/**
	 * Reset state for new query
	 */
	private reset(): void {
		this.paramIndex = 0;
		this.params = [];
	}

	/**
	 * Get parameter placeholder ($1, $2, etc.)
	 */
	getParameterPlaceholder(index: number): string {
		return `$${index}`;
	}

	/**
	 * Escape LIKE/ILIKE pattern metacharacters (\, %, _) in a user-supplied
	 * value that will be wrapped with adapter-added wildcards.
	 */
	private escapeLikePattern(value: string): string {
		return value.replace(/[\\%_]/g, (m) => "\\" + m);
	}

	/**
	 * Add parameter and return placeholder with type-aware conversion
	 *
	 * @param value - The value to add
	 * @param currentSchema - Current schema context
	 * @param fieldPath - Field path (e.g., "price", "category.name")
	 */
	private addParam(
		value: unknown,
		currentSchema?: SchemaDefinition,
		fieldPath?: string,
	): string {
		this.paramIndex++;

		let processedValue = value;

		// Type-aware conversion based on schema
		if (currentSchema && fieldPath) {
			const field = currentSchema.fields[fieldPath];

			if (field) {
				processedValue = this.convertValueToFieldType(value, field);
			} else {
				// Field not in schema - use default conversion
				processedValue = this.defaultValueConversion(value);
			}
		} else {
			// No schema context - use default conversion
			processedValue = this.defaultValueConversion(value);
		}

		this.params.push(processedValue);
		return this.getParameterPlaceholder(this.paramIndex);
	}

	/**
	 * Convert value to match field type from schema
	 */
	private convertValueToFieldType(
		value: unknown,
		field: FieldDefinition,
	): unknown {
		// Handle null/undefined
		if (value === null || value === undefined) {
			return value;
		}

		switch (field.type) {
			case "number": {
				// Convert to number if it's a numeric string
				if (typeof value === "string") {
					const numValue = Number(value);
					if (!isNaN(numValue)) {
						return numValue;
					}
				}
				return value;
			}

			case "string": {
				// Keep as string, preserve leading zeros
				if (typeof value === "number") {
					return String(value);
				}
				return value;
			}

			case "boolean": {
				// Convert string booleans
				if (typeof value === "string") {
					if (value.toLowerCase() === "true") return true;
					if (value.toLowerCase() === "false") return false;
				}
				return value;
			}

			case "date": {
				// Keep Date objects as-is
				if (value instanceof Date) {
					return value;
				}
				// Convert string to Date
				if (typeof value === "string") {
					return new Date(value);
				}
				return value;
			}

			case "json":
			case "array": {
				// Any value, also a string: "1" and 1 are different JSON values
				return JSON.stringify(value);
			}

			case "enum": {
				// Keep as string
				return String(value);
			}

			default:
				return this.defaultValueConversion(value);
		}
	}

	/**
	 * Default value conversion (when no schema context)
	 */
	private defaultValueConversion(value: unknown): unknown {
		// Convert arrays and objects to JSON string for PostgreSQL JSONB
		if (
			Array.isArray(value) ||
			(typeof value === "object" && value !== null && !(value instanceof Date))
		) {
			return JSON.stringify(value);
		}

		// Keep other values as-is (don't auto-convert strings to numbers)
		return value;
	}

	/**
	 * Escape identifier (table/column name)
	 */
	escapeIdentifier(identifier: string): string {
		// Handle wildcard
		if (identifier === "*") {
			return "*";
		}

		// Validate identifier format (PostgreSQL naming rules)
		// Must start with letter or underscore, followed by letters, digits, or underscores
		// Maximum length is 63 characters
		const validIdentifierPattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

		if (!validIdentifierPattern.test(identifier)) {
			throwQueryError({
				adapter: "postgres",
				message: `Invalid identifier '${identifier}': must start with letter or underscore, contain only alphanumeric characters and underscores`,
			});
		}

		if (identifier.length > 63) {
			throwQueryError({
				adapter: "postgres",
				message: `Invalid identifier '${identifier}': exceeds PostgreSQL maximum length of 63 characters`,
				suggestion: "PostgreSQL identifiers must be 63 characters or less",
			});
		}

		// Escape double quotes and wrap in double quotes
		return `"${identifier.replace(/"/g, '""')}"`;
	}

	/**
	 * Escape string value (for literals)
	 */
	escapeValue(value: unknown): string {
		if (value === null || value === undefined) {
			return "NULL";
		}

		if (typeof value === "string") {
			return `'${value.replace(/'/g, "''")}'`;
		}

		if (typeof value === "number") {
			return String(value);
		}

		if (typeof value === "boolean") {
			return value ? "TRUE" : "FALSE";
		}

		if (value instanceof Date) {
			return `'${value.toISOString()}'`;
		}

		return this.escapeJson(value);
	}

	/** Literal for a jsonb column, for any JSON value */
	escapeJson(value: unknown): string {
		return `${this.escapeValue(JSON.stringify(value))}::jsonb`;
	}

	/**
	 * Translate main query
	 */
	translate<T extends DatrixEntry>(query: QueryObject<T>): TranslateResult {
		this.reset();

		try {
			let sql: string;

			switch (query.type) {
				case "select":
				case "count":
					sql = this.translateSelect(query);
					break;
				case "insert":
					sql = this.translateInsert(query);
					break;
				case "upsert":
					sql = this.translateUpsert(query);
					break;
				case "update":
					sql = this.translateUpdate(query);
					break;
				case "delete":
					sql = this.translateDelete(query);
					break;
				default:
					throwQueryError({
						adapter: "postgres",
						message: `Unsupported query type: ${String((query as { type: string }).type)}`,
					});
			}

			return {
				sql,
				params: [...this.params],
				needAggregation: false,
			};
		} catch (error) {
			if (error instanceof DatrixAdapterError) {
				throw error;
			}
			throwQueryError({
				adapter: "postgres",
				message: `Query translation failed: ${error instanceof Error ? error.message : String(error)}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Translate SELECT query
	 */
	private translateSelect<T extends DatrixEntry>(
		query: PostgresQueryObject<T> | QueryCountObject<T>,
	): string {
		const parts: string[] = [];

		// Schema lookup ONCE at the beginning (used by WHERE, GROUP BY, etc.)
		let currentSchema: SchemaDefinition | undefined;
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		if (modelName) {
			currentSchema = this.schemaRegistry.get(modelName);
		}

		// Handle COUNT separately (only has where, groupBy, having)
		if (query.type === "count") {
			const tableEsc = this.escapeIdentifier(query.table);
			const hasGroupBy = query.groupBy && query.groupBy.length > 0;
			const groupByFields = hasGroupBy
				? query
						.groupBy!.map(
							(field) => `${tableEsc}.${this.escapeIdentifier(field)}`,
						)
						.join(", ")
				: undefined;

			// Grouped count returns one row per group: SELECT the group fields
			// alongside COUNT(*) so the adapter can read the group's own field
			// values back off each row, not just a bare total.
			parts.push(
				groupByFields
					? `SELECT ${groupByFields}, COUNT(*) AS count`
					: "SELECT COUNT(*)",
			);
			parts.push(`FROM ${tableEsc}`);

			if (query.where) {
				const whereResult = this.translateWhere(
					query.where,
					this.paramIndex,
					query.table,
				);
				parts.push(`WHERE ${whereResult.sql}`);
				this.paramIndex += whereResult.params.length;
				this.params.push(...whereResult.params);
			}

			if (groupByFields) {
				parts.push(`GROUP BY ${groupByFields}`);
			}

			if (query.having) {
				const havingResult = this.translateWhere(query.having, this.paramIndex);
				parts.push(`HAVING ${havingResult.sql}`);
				this.paramIndex += havingResult.params.length;
				this.params.push(...havingResult.params);
			}

			return parts.join(" ");
		}

		// SELECT clause for non-count queries
		{
			const baseSelect = this.translateSelectClause(query.select, query.table);

			const metadata = query._metadata;
			const populateAggregations = metadata?.populateAggregations as
				string | undefined;

			if (populateAggregations) {
				parts.push(`SELECT ${baseSelect}, ${populateAggregations}`);
			} else {
				parts.push(`SELECT ${baseSelect}`);
			}
		}

		// DISTINCT
		if ("distinct" in query && query.distinct) {
			parts[0] = parts[0]!.replace("SELECT", "SELECT DISTINCT");
		}

		// FROM clause
		parts.push(`FROM ${this.escapeIdentifier(query.table)}`);

		// WHERE clause
		let whereSQL: string | undefined;
		if (query.where) {
			const whereResult = this.translateWhere(
				query.where,
				this.paramIndex,
				query.table,
			);
			whereSQL = whereResult.sql;
			this.paramIndex += whereResult.params.length;
			this.params.push(...whereResult.params);
		}

		// Add populate JOINs
		const metadata = query._metadata;
		const populateJoins = metadata?.populateJoins as string | undefined;

		if (populateJoins) {
			parts.push(populateJoins);
		}

		// Add WHERE clause
		if (whereSQL) {
			parts.push(`WHERE ${whereSQL}`);
		}

		// GROUP BY (required for json_agg aggregations)
		const hasAggregations = metadata?.populateAggregations;
		if (hasAggregations && query.populate) {
			const tableEsc = this.escapeIdentifier(query.table);
			const groupByFields: string[] = [`${tableEsc}."id"`];

			// Add populated relation primary keys to GROUP BY
			// ONLY for belongsTo (the only relation kind with a JOIN)
			// NOT for hasOne/hasMany/manyToMany (correlated-subquery relations)
			// Use currentSchema (already looked up at the beginning - no repeated lookup!)
			if (currentSchema) {
				for (const relationName of Object.keys(query.populate)) {
					const field = currentSchema.fields[relationName];
					if (field && field.type === "relation") {
						const relKind = (field as any).kind;
						if (relKind === "belongsTo") {
							const relationAlias = this.escapeIdentifier(relationName);
							groupByFields.push(`${relationAlias}."id"`);
						}
					}
				}
			}

			parts.push(`GROUP BY ${groupByFields.join(", ")}`);
		} else if (
			"groupBy" in query &&
			query.groupBy &&
			query.groupBy.length > 0
		) {
			const tableEsc = this.escapeIdentifier(query.table);
			const groupByFields = query.groupBy
				.map((field) => `${tableEsc}.${this.escapeIdentifier(field)}`)
				.join(", ");
			parts.push(`GROUP BY ${groupByFields}`);
		}

		// HAVING
		if ("having" in query && query.having) {
			const havingResult = this.translateWhere(query.having, this.paramIndex);
			parts.push(`HAVING ${havingResult.sql}`);
			this.paramIndex += havingResult.params.length;
			this.params.push(...havingResult.params);
		}

		// ORDER BY
		if (query.orderBy && query.orderBy.length > 0) {
			parts.push(
				`ORDER BY ${this.translateOrderBy(query.orderBy, query.table)}`,
			);
		}

		// LIMIT
		if (query.limit !== undefined) {
			parts.push(`LIMIT ${this.addParam(query.limit)}`);
		}

		// OFFSET
		if (query.offset !== undefined) {
			parts.push(`OFFSET ${this.addParam(query.offset)}`);
		}

		return parts.join(" ");
	}

	/**
	 * Translate SELECT fields with aliases
	 *
	 * `select` should always be a concrete field list by the time it reaches
	 * the adapter (core issue 2.2). If it arrives undefined/empty anyway,
	 * fail safe with just "id" rather than crashing or guessing the full
	 * column list.
	 */
	private translateSelectClause<T extends DatrixEntry>(
		select: QuerySelect<T> | undefined,
		tableAlias?: string,
	): string {
		const fields = select && select.length > 0 ? select : (["id"] as const);
		return fields
			.map((field) => {
				const escaped = this.escapeIdentifier(field as string);
				return tableAlias
					? `${this.escapeIdentifier(tableAlias)}.${escaped}`
					: escaped;
			})
			.join(", ");
	}

	/**
	 * Translate INSERT query
	 */
	private translateInsert<T extends DatrixEntry>(
		query: QueryInsertObject<T>,
	): string {
		return `${this.buildInsertValues(query)} RETURNING id`;
	}

	/**
	 * Translate UPSERT query
	 *
	 * An empty `update` still needs a (no-op) DO UPDATE: DO NOTHING returns no
	 * row for matched records, and core needs every id back.
	 */
	private translateUpsert<T extends DatrixEntry>(
		query: QueryUpsertObject<T>,
	): string {
		const conflictColumns = query.conflictOn.map((c) =>
			this.escapeIdentifier(c),
		);
		if (query.noReturning && query.update.length === 0) {
			return `${this.buildInsertValues(query)} ON CONFLICT (${conflictColumns.join(", ")}) DO NOTHING RETURNING id, true AS "__inserted"`;
		}
		const updateColumns =
			query.update.length > 0 ? query.update : [query.conflictOn[0]!];
		const sets = updateColumns.map((c) => {
			const column = this.escapeIdentifier(c);
			return `${column} = EXCLUDED.${column}`;
		});

		return [
			this.buildInsertValues(query),
			`ON CONFLICT (${conflictColumns.join(", ")})`,
			`DO UPDATE SET ${sets.join(", ")}`,
			`RETURNING id, (xmax = 0) AS "__inserted"`,
		].join(" ");
	}

	private buildInsertValues<T extends DatrixEntry>(
		query: QueryInsertObject<T> | QueryUpsertObject<T>,
	): string {
		const dataArray = Array.isArray(query.data) ? query.data : [query.data];

		if (dataArray.length === 0 || !dataArray[0]) {
			throwQueryError({
				adapter: "postgres",
				message: "INSERT query requires data",
			});
		}

		// Schema lookup ONCE
		let currentSchema: SchemaDefinition | undefined;
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		if (modelName) {
			currentSchema = this.schemaRegistry.get(modelName);
		}

		// Collect all unique keys across all items for column list
		const columnSet = new Set<string>();
		for (const item of dataArray) {
			for (const key of Object.keys(item as Record<string, unknown>)) {
				columnSet.add(key);
			}
		}
		const columnKeys = [...columnSet];
		const columns = columnKeys.map((k) => this.escapeIdentifier(k));

		// Build VALUES rows (missing keys get DEFAULT)
		const valueRows: string[] = [];
		for (const item of dataArray) {
			const row = item as Record<string, unknown>;
			const values = columnKeys.map((key) => {
				if (key in row) {
					return this.addParam(row[key], currentSchema, key);
				}
				return "DEFAULT";
			});
			valueRows.push(`(${values.join(", ")})`);
		}

		const parts: string[] = [];
		parts.push(`INSERT INTO ${this.escapeIdentifier(query.table)}`);
		parts.push(`(${columns.join(", ")})`);
		parts.push(`VALUES ${valueRows.join(", ")}`);

		return parts.join(" ");
	}

	/**
	 * Translate UPDATE query
	 */
	private translateUpdate<T extends DatrixEntry>(
		query: QueryUpdateObject<T>,
	): string {
		if (!query.data || Object.keys(query.data).length === 0) {
			throwQueryError({
				adapter: "postgres",
				message: "UPDATE query requires data",
			});
		}

		// Schema lookup ONCE
		let currentSchema: SchemaDefinition | undefined;
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		if (modelName) {
			currentSchema = this.schemaRegistry.get(modelName);
		}

		const parts: string[] = [];
		const sets: string[] = [];

		parts.push(`UPDATE ${this.escapeIdentifier(query.table)}`);

		for (const [key, value] of Object.entries(query.data)) {
			sets.push(
				`${this.escapeIdentifier(key)} = ${this.addParam(value, currentSchema, key)}`,
			);
		}

		parts.push(`SET ${sets.join(", ")}`);

		// WHERE clause (important for UPDATE!)
		if (query.where) {
			const whereSQL = this.appendWhere(query.where, query.table);
			parts.push(`WHERE ${whereSQL}`);
		}

		const tableEsc = this.escapeIdentifier(query.table);
		parts.push(`RETURNING ${tableEsc}."id"`);

		return parts.join(" ");
	}

	/**
	 * Translate DELETE query
	 */
	private translateDelete<T extends DatrixEntry>(
		query: QueryDeleteObject<T>,
	): string {
		const parts: string[] = [];

		parts.push(`DELETE FROM ${this.escapeIdentifier(query.table)}`);

		// WHERE clause (important for DELETE!)
		if (query.where) {
			const whereSQL = this.appendWhere(query.where, query.table);
			parts.push(`WHERE ${whereSQL}`);
		}

		const tableEsc = this.escapeIdentifier(query.table);
		parts.push(`RETURNING ${tableEsc}."id"`);

		return parts.join(" ");
	}

	/** Condition for the end of the statement; its parameters are added */
	private appendWhere<T extends DatrixEntry>(
		where: WhereClause<T>,
		table: string,
	): string {
		const { sql, params } = this.translateWhere(where, this.paramIndex, table);
		this.paramIndex += params.length;
		this.params.push(...params);
		return sql;
	}

	/**
	 * Translate ORDER BY clause
	 *
	 * Required columns get no NULLS: an index only serves an ORDER BY with the
	 * same position of nulls, and theirs have the default one (see createIndex).
	 */
	translateOrderBy<T extends DatrixEntry>(
		orderBy: NonNullable<QuerySelectObject<T>["orderBy"]>,
		tableName: string,
		tableAlias: string = tableName,
	): string {
		const modelName = this.schemaRegistry.findModelByTableName(tableName);
		const schema = modelName ? this.schemaRegistry.get(modelName) : undefined;
		return orderBy
			.map(({ field, direction, nulls }) => {
				const sql = `${this.escapeIdentifier(tableAlias)}.${this.escapeIdentifier(field as string)} ${direction.toUpperCase()}`;
				if (!isOptionalColumn(schema, field as string)) return sql;
				// PostgreSQL takes null as the highest value, Datrix as the lowest
				const position = nulls ?? (direction === "asc" ? "first" : "last");
				return `${sql} NULLS ${position.toUpperCase()}`;
			})
			.join(", ");
	}

	/**
	 * Translate WHERE clause
	 */
	translateWhere<T extends DatrixEntry>(
		where: WhereClause<T>,
		startIndex: number,
		tableName?: string,
		tableAlias?: string,
	): {
		readonly sql: string;
		readonly params: readonly unknown[];
	} {
		const savedIndex = this.paramIndex;
		const savedParams = [...this.params];

		this.paramIndex = startIndex;
		this.params = [];

		try {
			// Schema lookup - ONLY ONCE at the beginning
			let currentSchema: SchemaDefinition | undefined;
			if (tableName) {
				const modelName = this.schemaRegistry.findModelByTableName(tableName);
				if (modelName) {
					currentSchema = this.schemaRegistry.get(modelName);
				}
			}

			const sql = this.translateWhereConditions(
				where,
				0,
				tableName,
				tableAlias,
				currentSchema,
			);
			const params = [...this.params];

			// Restore state
			this.paramIndex = savedIndex;
			this.params = savedParams;

			return { sql, params };
		} catch (error) {
			// Restore state on error
			this.paramIndex = savedIndex;
			this.params = savedParams;
			throw error;
		}
	}

	/**
	 * Translate WHERE conditions recursively
	 *
	 * @param where - WHERE clause to translate
	 * @param depth - Current nesting depth
	 * @param tableName - Table name
	 * @param tableAlias - Table alias (for qualified field names)
	 * @param currentSchema - Current schema context (passed down, avoids repeated lookups)
	 * @param negated - Inside `$not`, up to the next relation
	 */
	private translateWhereConditions<T extends DatrixEntry>(
		where: WhereClause<T>,
		depth = 0,
		tableName?: string,
		tableAlias?: string,
		currentSchema?: SchemaDefinition,
		negated = false,
	): string {
		// Check depth limit to prevent stack overflow
		if (depth > MAX_WHERE_DEPTH) {
			throwQueryError({
				adapter: "postgres",
				message: `WHERE clause exceeds maximum nesting depth of ${MAX_WHERE_DEPTH}`,
				suggestion: `Reduce nesting depth or increase MAX_WHERE_DEPTH (current: ${MAX_WHERE_DEPTH})`,
			});
		}

		const conditions: string[] = [];
		const currentTableAlias = tableAlias || tableName;

		for (const [key, value] of Object.entries(where)) {
			// Handle logical operators
			if (key === "$and" || key === "$or") {
				const joined = this.resolveLogicalOperator(
					key,
					value as readonly WhereClause<T>[],
					depth,
					tableName,
					tableAlias,
					currentSchema,
					negated,
				);
				conditions.push(joined);
				continue;
			}

			if (key === "$not") {
				const notCondition = this.translateWhereConditions(
					value as WhereClause<T>,
					depth + 1,
					tableName,
					tableAlias,
					currentSchema,
					true,
				);
				conditions.push(`NOT (${notCondition})`);
				continue;
			}

			const field = currentSchema?.fields[key];

			if (currentSchema && field?.type === "relation") {
				const isObject =
					typeof value === "object" &&
					value !== null &&
					!Array.isArray(value) &&
					!(value instanceof Date);
				const nested = value as WhereClause<T>;

				// { profile: { $null: true } } on hasOne: no related record
				if (isObject && field.kind === "hasOne" && "$null" in nested) {
					const exists = this.relationExists(
						field,
						currentSchema,
						currentTableAlias!,
					);
					conditions.push(nested["$null"] ? `NOT ${exists}` : exists);
					continue;
				}

				// Only an id, and the foreign key is in this table:
				// { category: 1 }, { category: { id: { $ne: 1 } } }
				const isOnlyId =
					isObject && Object.keys(nested).length === 1 && "id" in nested;
				if (!isObject || (isOnlyId && field.kind === "belongsTo")) {
					const foreignKey = field.foreignKey!;
					const column = currentTableAlias
						? `${this.escapeIdentifier(currentTableAlias)}.${this.escapeIdentifier(foreignKey)}`
						: this.escapeIdentifier(foreignKey);
					const id: unknown = isObject
						? (nested as Record<string, unknown>)["id"]
						: value;
					const operators =
						typeof id === "object" && id !== null && !Array.isArray(id)
							? (id as ComparisonOperators)
							: { $eq: id };
					for (const [operator, operand] of Object.entries(operators)) {
						conditions.push(
							this.fieldCondition(
								column,
								operator,
								operand,
								currentSchema,
								foreignKey,
								negated,
								true,
							),
						);
					}
					continue;
				}

				conditions.push(
					this.relationExists(
						field,
						currentSchema,
						currentTableAlias!,
						(target, table, alias) =>
							this.translateWhereConditions(
								nested,
								depth + 1,
								table,
								alias,
								target,
							),
					),
				);
				continue;
			}

			// Regular field handling
			const fieldName = currentTableAlias
				? `${this.escapeIdentifier(currentTableAlias)}.${this.escapeIdentifier(key)}`
				: this.escapeIdentifier(key);

			// Handle comparison operators
			if (
				typeof value === "object" &&
				value !== null &&
				!Array.isArray(value) &&
				!(value instanceof Date)
			) {
				const ops = value as ComparisonOperators;
				for (const [operator, opValue] of Object.entries(ops)) {
					conditions.push(
						this.fieldCondition(
							fieldName,
							operator,
							opValue,
							currentSchema,
							key,
							negated,
						),
					);
				}
			} else {
				// Simple equality
				conditions.push(
					this.fieldCondition(
						fieldName,
						"$eq",
						value,
						currentSchema,
						key,
						negated,
					),
				);
			}
		}

		return conditions.length > 0 ? conditions.join(" AND ") : "TRUE";
	}

	/** Whether the current row has a related record, one that matches if given */
	private relationExists(
		relation: RelationField,
		source: SchemaDefinition,
		sourceAlias: string,
		condition?: Parameters<typeof buildRelationExists>[0]["condition"],
	): string {
		return buildRelationExists({
			relation,
			source,
			sourceAlias,
			registry: this.schemaRegistry,
			quote: (identifier) => this.escapeIdentifier(identifier),
			...(condition && { condition }),
		});
	}

	/**
	 * Resolve $and / $or logical operators into a joined SQL condition group.
	 */
	private resolveLogicalOperator<T extends DatrixEntry>(
		operator: "$and" | "$or",
		conditions: readonly WhereClause<T>[],
		depth: number,
		tableName?: string,
		tableAlias?: string,
		currentSchema?: SchemaDefinition,
		negated = false,
	): string {
		const separator = operator === "$and" ? " AND " : " OR ";
		const parts = conditions.map(
			(condition) =>
				`(${this.translateWhereConditions(condition, depth + 1, tableName, tableAlias, currentSchema, negated)})`,
		);
		return `(${parts.join(separator)})`;
	}

	/** One operator on a column, with the null handling of core */
	private fieldCondition(
		column: string,
		operator: string,
		value: unknown,
		currentSchema: SchemaDefinition | undefined,
		field: string,
		negated: boolean,
		requireRelated = false,
	): string {
		return buildFieldCondition({
			column,
			operator,
			value,
			nullable: currentSchema?.fields[field]?.required !== true,
			negated,
			requireRelated,
			translate: (operand) =>
				this.translateComparisonOperator(
					column,
					operator,
					operand,
					currentSchema,
					field,
				),
		});
	}

	/**
	 * Translate comparison operator
	 */
	private translateComparisonOperator(
		fieldName: string,
		operator: string,
		value: unknown,
		currentSchema?: SchemaDefinition,
		fieldPath?: string,
	): string {
		switch (operator) {
			case "$eq":
				return value === null
					? `${fieldName} IS NULL`
					: `${fieldName} = ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$ne":
				return value === null
					? `${fieldName} IS NOT NULL`
					: `${fieldName} <> ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$gt":
				return `${fieldName} > ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$gte":
				return `${fieldName} >= ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$lt":
				return `${fieldName} < ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$lte":
				return `${fieldName} <= ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$in":
				if (!Array.isArray(value)) {
					throwQueryError({
						adapter: "postgres",
						message: "$in operator requires array value",
					});
				}
				if (value.length === 0) {
					return "FALSE";
				}
				return `${fieldName} IN (${value.map((v) => this.addParam(v, currentSchema, fieldPath)).join(", ")})`;

			case "$nin":
				if (!Array.isArray(value)) {
					throwQueryError({
						adapter: "postgres",
						message: "$nin operator requires array value",
					});
				}
				if (value.length === 0) {
					return "TRUE";
				}
				return `${fieldName} NOT IN (${value.map((v) => this.addParam(v, currentSchema, fieldPath)).join(", ")})`;

			case "$like":
				return `${fieldName} LIKE ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$ilike":
				return `${fieldName} ILIKE ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$contains":
				return `${fieldName} LIKE ${this.addParam(`%${this.escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$icontains":
				return `${fieldName} ILIKE ${this.addParam(`%${this.escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$notContains":
				return `${fieldName} NOT LIKE ${this.addParam(`%${this.escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$startsWith":
				return `${fieldName} LIKE ${this.addParam(`${this.escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$endsWith":
				return `${fieldName} LIKE ${this.addParam(`%${this.escapeLikePattern(String(value))}`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$istartsWith":
				return `${fieldName} ILIKE ${this.addParam(`${this.escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$iendsWith":
				return `${fieldName} ILIKE ${this.addParam(`%${this.escapeLikePattern(String(value))}`, currentSchema, fieldPath)} ESCAPE '\\'`;

			case "$regex":
				if (value instanceof RegExp) {
					const match = value.flags.includes("i") ? "~*" : "~";
					return `${fieldName} ${match} ${this.addParam(value.source, currentSchema, fieldPath)}`;
				}
				return `${fieldName} ~ ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$exists":
				return value ? `${fieldName} IS NOT NULL` : `${fieldName} IS NULL`;

			case "$null":
				return value ? `${fieldName} IS NULL` : `${fieldName} IS NOT NULL`;

			case "$notNull":
				return value ? `${fieldName} IS NOT NULL` : `${fieldName} IS NULL`;

			default:
				throwQueryError({
					adapter: "postgres",
					message: `Unsupported operator: ${operator}`,
				});
		}
	}
}
