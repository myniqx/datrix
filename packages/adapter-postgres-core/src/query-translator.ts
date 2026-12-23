/**
 * PostgreSQL Query Translator (~350 LOC)
 *
 * Translates database-agnostic QueryObject to PostgreSQL SQL.
 * Handles WHERE clauses, JOINs, pagination, and all operators.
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
import { DatrixAdapterError, throwQueryError } from "@datrix/core";
import type {
	SchemaDefinition,
	FieldDefinition,
	ISchemaRegistry,
} from "@datrix/core";
import { DatrixEntry } from "@datrix/core";
import { PostgresQueryObject, TranslateResult } from "./types";
import { resolveJunctionForeignKeys } from "./populate/junction";

/**
 * Maximum nesting depth for WHERE clauses to prevent stack overflow
 */
const MAX_WHERE_DEPTH = 10;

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
				// Convert to JSON string for PostgreSQL JSONB
				if (
					Array.isArray(value) ||
					(typeof value === "object" && !(value instanceof Date))
				) {
					return JSON.stringify(value);
				}
				return value;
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

		if (Array.isArray(value)) {
			// Arrays as JSONB (PostgreSQL JSONB handles arrays natively)
			return `'${JSON.stringify(value)}'::jsonb`;
		}

		// Objects as JSONB
		return `'${JSON.stringify(value)}'::jsonb`;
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
						.groupBy!.map((field) => `${tableEsc}.${this.escapeIdentifier(field)}`)
						.join(", ")
				: undefined;

			const countIndex = parts.length;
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
				if (whereResult.joins.length > 0) {
					parts.push(whereResult.joins.join(" "));
					parts[countIndex] = groupByFields
						? `SELECT ${groupByFields}, COUNT(DISTINCT ${tableEsc}."id") AS count`
						: `SELECT COUNT(DISTINCT ${tableEsc}."id")`;
				}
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
				| string
				| undefined;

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

		// WHERE clause (must come before adding JOINs to parts, to collect WHERE JOINs)
		let whereSQL: string | undefined;
		let whereJoins: string[] = [];
		if (query.where) {
			const whereResult = this.translateWhere(
				query.where,
				this.paramIndex,
				query.table,
			);
			whereSQL = whereResult.sql;
			whereJoins = whereResult.joins;
			this.paramIndex += whereResult.params.length;
			this.params.push(...whereResult.params);
		}

		// Add populate JOINs
		const metadata = query._metadata;
		const populateJoins = metadata?.populateJoins as string | undefined;

		if (populateJoins) {
			parts.push(populateJoins);
		}

		// Add WHERE JOINs (only if not already in populate JOINs)
		// This prevents duplicate JOINs when WHERE filters on populated relations
		if (whereJoins.length > 0) {
			const populateJoinSQL = populateJoins || "";
			const uniqueWhereJoins = whereJoins.filter(
				(join) => !populateJoinSQL.includes(join),
			);

			if (uniqueWhereJoins.length > 0) {
				parts.push(uniqueWhereJoins.join(" "));
				// WHERE JOINs (especially manyToMany) can produce duplicate rows.
				// With populate aggregations the GROUP BY below removes them, and
				// DISTINCT would fail: type json has no equality operator.
				const isGrouped = metadata?.populateAggregations && query.populate;
				if (!isGrouped) {
					parts[0] = parts[0]!.replace("SELECT", "SELECT DISTINCT");
				}
			}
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
		const conflictColumns = query.conflictOn.map((c) => this.escapeIdentifier(c));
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
			const whereSQL = this.translateRelationAwareWhere(
				query.where,
				query.table,
			);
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
			const whereSQL = this.translateRelationAwareWhere(
				query.where,
				query.table,
			);
			parts.push(`WHERE ${whereSQL}`);
		}

		const tableEsc = this.escapeIdentifier(query.table);
		parts.push(`RETURNING ${tableEsc}."id"`);

		return parts.join(" ");
	}

	/**
	 * Translate a WHERE clause for UPDATE/DELETE, accounting for relation
	 * joins.
	 *
	 * PostgreSQL's UPDATE/DELETE statements don't support arbitrary JOINs the
	 * way SELECT does (no plain `LEFT JOIN` target). When the WHERE clause
	 * needs relation joins (nested relation conditions, e.g.
	 * `{ author: { verified: true } }`), converting those joins into
	 * `FROM`/`USING` + ANDed conditions silently turns LEFT JOIN semantics
	 * into INNER JOIN semantics: rows with a NULL FK (no related row) can
	 * never match, and `$or` branches that don't involve the relation are
	 * incorrectly filtered by the ANDed join condition. It also duplicates
	 * ids for hasMany/manyToMany joins, which is harmful for
	 * DELETE ... RETURNING.
	 *
	 * Instead, when joins are present we emit an id-subquery that reuses the
	 * exact same join/condition SQL the SELECT path builds (including its
	 * DISTINCT handling for row-multiplying joins), and match on
	 * `"table"."id" IN (SELECT "table"."id" FROM "table" LEFT JOIN ... WHERE
	 * <conditions>)`. This preserves LEFT JOIN semantics and de-duplicates
	 * matched ids for free via the IN check.
	 */
	private translateRelationAwareWhere<T extends DatrixEntry>(
		where: WhereClause<T>,
		table: string,
	): string {
		const whereResult = this.translateWhere(where, this.paramIndex, table);

		// Params are allocated by translateWhere starting at the current
		// paramIndex, so advance the shared counter/params array before
		// building the subquery string (which doesn't consume params itself)
		// to keep numbering consistent with any params allocated afterward
		// (e.g. RETURNING has none, but this keeps the invariant general).
		this.paramIndex += whereResult.params.length;
		this.params.push(...whereResult.params);

		if (whereResult.joins.length === 0) {
			return whereResult.sql;
		}

		const tableEsc = this.escapeIdentifier(table);
		const joinsSQL = whereResult.joins.join(" ");

		return (
			`${tableEsc}."id" IN (` +
			`SELECT ${tableEsc}."id" FROM ${tableEsc} ${joinsSQL} ` +
			`WHERE ${whereResult.sql})`
		);
	}

	/**
	 * Translate SELECT clause
	 */

	/**
	 * Translate ORDER BY clause
	 */
	private translateOrderBy<T extends DatrixEntry>(
		orderBy: QuerySelectObject<T>["orderBy"],
		tableAlias?: string,
	): string {
		const tablePrefix = tableAlias
			? `${this.escapeIdentifier(tableAlias)}.`
			: "";
		return orderBy!
			.map((item) => {
				let sql = `${tablePrefix}${this.escapeIdentifier(item.field as string)}`;
				sql += ` ${item.direction.toUpperCase()}`;
				if (item.nulls) {
					sql += ` NULLS ${item.nulls.toUpperCase()}`;
				}
				return sql;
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
		readonly joins: string[];
	} {
		const savedIndex = this.paramIndex;
		const savedParams = [...this.params];

		this.paramIndex = startIndex;
		this.params = [];
		const whereJoins: string[] = [];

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
				whereJoins,
				currentSchema,
			);
			const params = [...this.params];

			// Restore state
			this.paramIndex = savedIndex;
			this.params = savedParams;

			return { sql, params, joins: whereJoins };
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
	 * @param tableName - Table name (for JOIN generation)
	 * @param tableAlias - Table alias (for qualified field names)
	 * @param joins - Array to collect JOIN clauses
	 * @param currentSchema - Current schema context (passed down, avoids repeated lookups)
	 */
	private translateWhereConditions<T extends DatrixEntry>(
		where: WhereClause<T>,
		depth = 0,
		tableName?: string,
		tableAlias?: string,
		joins?: string[],
		currentSchema?: SchemaDefinition,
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
					joins,
					currentSchema,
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
					joins,
					currentSchema,
				);
				conditions.push(`NOT (${notCondition})`);
				continue;
			}

			// Check if this is a relation field (use currentSchema - no lookup!)
			if (currentSchema) {
				const field = currentSchema.fields[key];

				if (field && field.type === "relation") {
					// Relation field with nested conditions
					const relationField = field;

					// Case 1: Simple value (number/string) → foreign key equality
					// { category: 1 } → categoryId = 1
					if (
						typeof value === "number" ||
						typeof value === "string" ||
						value === null
					) {
						if (relationField.foreignKey) {
							const fkFieldName = this.escapeIdentifier(
								relationField.foreignKey,
							);
							const qualifiedFK = currentTableAlias
								? `${this.escapeIdentifier(currentTableAlias)}.${fkFieldName}`
								: fkFieldName;

							if (value === null) {
								conditions.push(`${qualifiedFK} IS NULL`);
							} else {
								// Foreign key is always number type
								conditions.push(
									`${qualifiedFK} = ${this.addParam(value, currentSchema, relationField.foreignKey)}`,
								);
							}
							continue;
						}
					}

					// Case 2: Nested object (relation filtering)
					if (
						typeof value === "object" &&
						value !== null &&
						!Array.isArray(value) &&
						!(value instanceof Date)
					) {
						const nestedValue = value as Record<string, unknown>;

						// { profile: { $null: true } } on hasOne: no related record
						if (relationField.kind === "hasOne" && "$null" in nestedValue) {
							const exists = this.relatedRecordExists(
								relationField.model!,
								relationField.foreignKey!,
								currentTableAlias!,
							);
							conditions.push(
								nestedValue["$null"] ? `NOT ${exists}` : exists,
							);
							continue;
						}

						// Check if this is a simple foreign key filter (id with operators).
						// Only belongsTo has the foreign key in this table.
						const hasOnlyId =
							Object.keys(nestedValue).length === 1 && "id" in nestedValue;

						if (
							hasOnlyId &&
							relationField.kind === "belongsTo" &&
							relationField.foreignKey
						) {
							// Simple case: { category: { id: { $ne: 1 } } } → categoryId <> 1
							const idValue = nestedValue["id"];
							const fkFieldName = this.escapeIdentifier(
								relationField.foreignKey,
							);
							const qualifiedFK = currentTableAlias
								? `${this.escapeIdentifier(currentTableAlias)}.${fkFieldName}`
								: fkFieldName;

							if (
								typeof idValue === "object" &&
								idValue !== null &&
								!Array.isArray(idValue)
							) {
								// Has operators: { id: { $ne: 1 } }
								const ops = idValue as ComparisonOperators;
								for (const [operator, opValue] of Object.entries(ops)) {
									conditions.push(
										this.translateComparisonOperator(
											qualifiedFK,
											operator,
											opValue,
										),
									);
								}
							} else {
								// Simple equality: { id: 1 }
								if (idValue === null) {
									conditions.push(`${qualifiedFK} IS NULL`);
								} else {
									conditions.push(
										`${qualifiedFK} = ${this.addParam(idValue, currentSchema, relationField.foreignKey)}`,
									);
								}
							}
							continue;
						} else {
							// Complex nested relation filtering - requires JOIN
							const relKind = relationField.kind;

							// Lookup target schema ONCE for nested level
							const targetSchema = this.schemaRegistry.get(
								relationField.model!,
							);
							if (!targetSchema) {
								throwQueryError({
									adapter: "postgres",
									message: `Target model '${relationField.model}' not found for relation '${key}'`,
									suggestion: `Ensure model '${relationField.model}' is registered in schema registry`,
								});
							}

							const targetTable =
								targetSchema.tableName ?? relationField.model!.toLowerCase();

							const sourceTableEsc = this.escapeIdentifier(
								currentTableAlias || tableName!,
							);
							const targetTableEsc = this.escapeIdentifier(targetTable);
							const relationAlias = this.escapeIdentifier(key);

							// Generate JOIN based on relation kind
							let joinSQL: string;

							if (relKind === "belongsTo") {
								const foreignKeyEsc = this.escapeIdentifier(
									relationField.foreignKey!,
								);
								// Source has FK: source.foreignKey = target.id
								joinSQL = `LEFT JOIN ${targetTableEsc} AS ${relationAlias} ON ${sourceTableEsc}.${foreignKeyEsc} = ${relationAlias}."id"`;
							} else if (relKind === "hasOne" || relKind === "hasMany") {
								const foreignKeyEsc = this.escapeIdentifier(
									relationField.foreignKey!,
								);
								// Target has FK: source.id = target.foreignKey
								joinSQL = `LEFT JOIN ${targetTableEsc} AS ${relationAlias} ON ${sourceTableEsc}."id" = ${relationAlias}.${foreignKeyEsc}`;
							} else if (relKind === "manyToMany") {
								// ManyToMany: requires junction table
								const junctionTable = relationField.through!;
								const currentModelName =
									this.schemaRegistry.findModelByTableName(tableName!);
								const currentSchemaForFK = currentModelName
									? this.schemaRegistry.get(currentModelName)
									: currentSchema;
								const { sourceFK, targetFK } = resolveJunctionForeignKeys(
									junctionTable,
									currentSchemaForFK?.name ?? currentModelName ?? "",
									relationField.model,
									this.schemaRegistry,
								);

								const junctionAlias = `${key}_junction`;
								const junctionTableEsc = this.escapeIdentifier(junctionTable);
								const junctionAliasEsc = this.escapeIdentifier(junctionAlias);
								const sourceFKEsc = this.escapeIdentifier(sourceFK);
								const targetFKEsc = this.escapeIdentifier(targetFK);

								// Two JOINs: source -> junction -> target
								const junctionJoin = `LEFT JOIN ${junctionTableEsc} AS ${junctionAliasEsc} ON ${sourceTableEsc}."id" = ${junctionAliasEsc}.${sourceFKEsc}`;
								const targetJoin = `LEFT JOIN ${targetTableEsc} AS ${relationAlias} ON ${junctionAliasEsc}.${targetFKEsc} = ${relationAlias}."id"`;

								if (joins && !joins.includes(junctionJoin)) {
									joins.push(junctionJoin);
								}
								joinSQL = targetJoin;
							} else {
								throwQueryError({
									adapter: "postgres",
									message: `Relation kind '${relKind}' not supported for nested WHERE filtering`,
								});
							}

							// Add JOIN to collection
							if (joins && !joins.includes(joinSQL)) {
								joins.push(joinSQL);
							}

							// Recursively translate nested conditions with TARGET SCHEMA context
							const nestedCondition = this.translateWhereConditions(
								nestedValue as WhereClause<T>,
								depth + 1,
								targetTable,
								key, // Use relation name as alias
								joins,
								targetSchema,
							);

							// The LEFT JOIN yields a row of nulls where nothing is
							// related, which has no related record of its own either
							conditions.push(
								nestedCondition.includes('"$rel"')
									? `(${relationAlias}."id" IS NOT NULL AND ${nestedCondition})`
									: nestedCondition,
							);
							continue;
						}
					}
				}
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
						this.translateComparisonOperator(
							fieldName,
							operator,
							opValue,
							currentSchema,
							key,
						),
					);
				}
			} else {
				// Simple equality
				if (value === null) {
					conditions.push(`${fieldName} IS NULL`);
				} else {
					conditions.push(
						`${fieldName} = ${this.addParam(value, currentSchema, key)}`,
					);
				}
			}
		}

		return conditions.length > 0 ? conditions.join(" AND ") : "TRUE";
	}

	/**
	 * Whether a record of `model` points at the current row. The alias cannot
	 * be the name of a field or table, so it never hides the outer one.
	 */
	private relatedRecordExists(
		model: string,
		foreignKey: string,
		outerAlias: string,
	): string {
		const table =
			this.schemaRegistry.get(model)?.tableName ?? model.toLowerCase();
		return (
			`EXISTS (SELECT 1 FROM ${this.escapeIdentifier(table)} AS "$rel" ` +
			`WHERE "$rel".${this.escapeIdentifier(foreignKey)} = ` +
			`${this.escapeIdentifier(outerAlias)}."id")`
		);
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
		joins?: string[],
		currentSchema?: SchemaDefinition,
	): string {
		const separator = operator === "$and" ? " AND " : " OR ";
		const parts = conditions.map(
			(condition) =>
				`(${this.translateWhereConditions(condition, depth + 1, tableName, tableAlias, joins, currentSchema)})`,
		);
		return `(${parts.join(separator)})`;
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
					return `${fieldName} ~ ${this.addParam(value.source, currentSchema, fieldPath)}`;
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
