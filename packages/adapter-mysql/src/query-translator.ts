/**
 * MySQL Query Translator
 *
 * Translates database-agnostic QueryObject to MySQL SQL.
 * Handles WHERE clauses, JOINs, pagination, and all operators.
 */

import type {
	QueryObject,
	WhereClause,
	ComparisonOperators,
	OrderByItem,
	QueryInsertObject,
	QueryUpsertObject,
	QueryUpdateObject,
	QueryDeleteObject,
	QuerySelect,
	QueryCountObject,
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
import { MySQLQueryObject, TranslateResult } from "./types";
import {
	escapeIdentifier,
	escapeValue,
	escapeLikePattern,
	buildOrderByClause,
} from "./helpers";

/**
 * Maximum nesting depth for WHERE clauses to prevent stack overflow
 */
const MAX_WHERE_DEPTH = 10;

/**
 * MySQL query translator implementation
 */
export class MySQLQueryTranslator implements QueryTranslator {
	private paramIndex = 0;
	private params: unknown[] = [];
	/** Whether the last translated where clause has a filter on a relation */
	private readsRelations = false;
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
	 * Get parameter placeholder (MySQL uses ?)
	 */
	getParameterPlaceholder(_index: number): string {
		return "?";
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
		return "?";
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
				// Convert to 1/0 for MySQL TINYINT
				if (typeof value === "boolean") {
					return value ? 1 : 0;
				}
				if (typeof value === "string") {
					if (value.toLowerCase() === "true") return 1;
					if (value.toLowerCase() === "false") return 0;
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
				// Convert to JSON string for MySQL JSON type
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
		// Convert arrays and objects to JSON string for MySQL JSON type
		if (
			Array.isArray(value) ||
			(typeof value === "object" && value !== null && !(value instanceof Date))
		) {
			return JSON.stringify(value);
		}

		// Keep other values as-is (don't auto-convert strings to numbers)
		return value;
	}

	// Interface delegation to standalone helpers
	escapeIdentifier(identifier: string): string {
		return escapeIdentifier(identifier);
	}
	escapeValue(value: unknown): string {
		return escapeValue(value);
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
					sql = this.translateSelect(query as MySQLQueryObject<T>);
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
						adapter: "mysql",
						message: `Unsupported query type: ${String((query as { type: string }).type)}`,
					});
			}

			return {
				sql,
				params: [...this.params],
			};
		} catch (error) {
			if (error instanceof DatrixAdapterError) {
				throw error;
			}
			throwQueryError({
				adapter: "mysql",
				message: `Query translation failed: ${error instanceof Error ? error.message : String(error)}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Translate SELECT query
	 */
	private translateSelect<T extends DatrixEntry>(
		query: MySQLQueryObject<T> | QueryCountObject<T>,
	): string {
		const parts: string[] = [];

		// Schema lookup ONCE at the beginning
		let currentSchema: SchemaDefinition | undefined;
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		if (modelName) {
			currentSchema = this.schemaRegistry.get(modelName);
		}

		// Handle COUNT separately (only has where, groupBy, having)
		if (query.type === "count") {
			const tableEsc = escapeIdentifier(query.table);
			const hasGroupBy = query.groupBy && query.groupBy.length > 0;
			const groupByFields = hasGroupBy
				? query
						.groupBy!.map((field) => `${tableEsc}.${escapeIdentifier(field)}`)
						.join(", ")
				: undefined;

			let whereResult:
				ReturnType<MySQLQueryTranslator["translateWhere"]> | undefined;
			if (query.where) {
				whereResult = this.translateWhere(
					query.where,
					this.paramIndex,
					query.table,
				);
			}

			// Grouped count returns one row per group: SELECT the group fields
			// alongside COUNT(*) so the adapter can read the group's own field
			// values back off each row, not just a bare total.
			parts.push(
				groupByFields
					? `SELECT ${groupByFields}, COUNT(*) as \`count\``
					: `SELECT COUNT(*) as \`count\``,
			);
			parts.push(`FROM ${tableEsc}`);

			if (whereResult) {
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
		parts.push(`FROM ${escapeIdentifier(query.table)}`);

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

		// GROUP BY (required for JSON aggregations)
		const hasAggregations = metadata?.populateAggregations;
		if (hasAggregations && query.populate) {
			const tableEsc = escapeIdentifier(query.table);
			const groupByFields: string[] = [`${tableEsc}.\`id\``];

			// Add populated relation primary keys to GROUP BY
			// ONLY for belongsTo and hasOne (single record relations)
			if (currentSchema) {
				for (const relationName of Object.keys(query.populate)) {
					const field = currentSchema.fields[relationName];
					if (field && field.type === "relation") {
						const relKind = (field as { kind?: string }).kind;
						if (relKind === "belongsTo" || relKind === "hasOne") {
							const relationAlias = escapeIdentifier(relationName);
							groupByFields.push(`${relationAlias}.\`id\``);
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
			const tableEsc = escapeIdentifier(query.table);
			const groupByFields = query.groupBy
				.map((field) => `${tableEsc}.${escapeIdentifier(field)}`)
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

		// ORDER BY (columns qualified with the main table — populate/relation
		// joins can introduce ambiguous column names)
		if (query.orderBy && query.orderBy.length > 0) {
			parts.push(
				`ORDER BY ${buildOrderByClause(query.orderBy as unknown as readonly OrderByItem<DatrixEntry>[], this.findSchema(query.table), query.table)}`,
			);
		}

		// LIMIT/OFFSET are inlined as validated integer literals — binding them
		// as prepared-statement params sends DOUBLE, which MySQL < 8.0.22 and
		// MariaDB reject for LIMIT/OFFSET.
		if (query.limit !== undefined) {
			parts.push(`LIMIT ${this.toSafeLimitValue(query.limit, "LIMIT")}`);
		} else if (query.offset !== undefined) {
			// MySQL/MariaDB: OFFSET without LIMIT is a syntax error
			parts.push(`LIMIT 2147483647`);
		}

		// OFFSET
		if (query.offset !== undefined) {
			parts.push(`OFFSET ${this.toSafeLimitValue(query.offset, "OFFSET")}`);
		}

		return parts.join(" ");
	}

	/**
	 * Validate a LIMIT/OFFSET value for literal inlining
	 */
	private toSafeLimitValue(value: unknown, clause: string): number {
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
			throwQueryError({
				adapter: "mysql",
				message: `Invalid ${clause} value: ${String(value)} (must be a non-negative integer)`,
			});
		}
		return value;
	}

	/**
	 * Translate SELECT fields with aliases
	 */
	private translateSelectClause<T extends DatrixEntry>(
		select: QuerySelect<T> | undefined,
		tableAlias?: string,
	): string {
		if (!select) {
			return tableAlias ? `${escapeIdentifier(tableAlias)}.*` : "*";
		}

		return select
			.map((field) => {
				const escaped = escapeIdentifier(field as string);
				return tableAlias
					? `${escapeIdentifier(tableAlias)}.${escaped}`
					: escaped;
			})
			.join(", ");
	}

	/**
	 * Translate INSERT query with bulk support
	 */
	/**
	 * Translate UPSERT query
	 *
	 * VALUES() instead of the 8.0.19+ row alias: MariaDB only supports VALUES().
	 * An empty `update` uses a no-op assignment so matched rows stay untouched.
	 */
	private translateUpsert<T extends DatrixEntry>(
		query: QueryUpsertObject<T>,
	): string {
		const sets =
			query.update.length > 0
				? query.update.map((c) => {
						const column = escapeIdentifier(c);
						return `${column} = VALUES(${column})`;
					})
				: ["`id` = `id`"];

		return `${this.translateInsert(query)} ON DUPLICATE KEY UPDATE ${sets.join(", ")}`;
	}

	private translateInsert<T extends DatrixEntry>(
		query: QueryInsertObject<T> | QueryUpsertObject<T>,
	): string {
		const dataArray = Array.isArray(query.data) ? query.data : [query.data];

		if (dataArray.length === 0 || !dataArray[0]) {
			throwQueryError({
				adapter: "mysql",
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
		const columns = columnKeys.map((k) => escapeIdentifier(k));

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
		parts.push(`INSERT INTO ${escapeIdentifier(query.table)}`);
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
				adapter: "mysql",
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
		const tableName = escapeIdentifier(query.table);

		parts.push(`UPDATE ${tableName}`);

		for (const [key, value] of Object.entries(query.data)) {
			sets.push(
				`${tableName}.${escapeIdentifier(key)} = ${this.addParam(value, currentSchema, key)}`,
			);
		}
		const set = `SET ${sets.join(", ")}`;
		if (!query.where) return [...parts, set].join(" ");

		const matching = this.translateMatching(query.where, query.table);
		if (matching.join) {
			// Comes before SET, so its parameters do too
			parts.push(matching.join, set);
			this.params.unshift(...matching.params);
		} else {
			parts.push(set, `WHERE ${matching.sql}`);
			this.params.push(...matching.params);
		}
		this.paramIndex += matching.params.length;

		return parts.join(" ");
	}

	/**
	 * Translate DELETE query
	 */
	private translateDelete<T extends DatrixEntry>(
		query: QueryDeleteObject<T>,
	): string {
		const parts: string[] = [];
		const tableName = escapeIdentifier(query.table);

		// WHERE clause
		if (query.where) {
			const matching = this.translateMatching(query.where, query.table);
			parts.push(
				matching.join
					? `DELETE ${tableName} FROM ${tableName} ${matching.join}`
					: `DELETE FROM ${tableName} WHERE ${matching.sql}`,
			);
			this.paramIndex += matching.params.length;
			this.params.push(...matching.params);
		} else {
			parts.push(`DELETE FROM ${tableName}`);
		}

		return parts.join(" ");
	}

	/**
	 * Condition for UPDATE and DELETE. MySQL refuses to read the table it
	 * changes in a subquery (error 1093), which filters on relations may do, but
	 * not in a derived table. DISTINCT keeps that one from being merged.
	 */
	private translateMatching<T extends DatrixEntry>(
		where: WhereClause<T>,
		tableName: string,
	): {
		readonly sql: string;
		readonly params: readonly unknown[];
		/** Use this instead of the condition */
		readonly join: string | undefined;
	} {
		this.readsRelations = false;
		const { sql, params } = this.translateWhere(
			where,
			this.paramIndex,
			tableName,
		);
		const table = escapeIdentifier(tableName);
		const join = this.readsRelations
			? `JOIN (SELECT DISTINCT ${table}.\`id\` FROM ${table} WHERE ${sql}) AS \`_match\` ON \`_match\`.\`id\` = ${table}.\`id\``
			: undefined;
		return { sql, params, join };
	}

	/** Schema of a table; undefined for one that is not in the registry */
	findSchema(tableName: string): SchemaDefinition | undefined {
		const modelName = this.schemaRegistry.findModelByTableName(tableName);
		return modelName ? this.schemaRegistry.get(modelName) : undefined;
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
				adapter: "mysql",
				message: `WHERE clause exceeds maximum nesting depth of ${MAX_WHERE_DEPTH}`,
			});
		}

		const conditions: string[] = [];
		const currentTableAlias = tableAlias || tableName;

		for (const [key, value] of Object.entries(where)) {
			// Handle logical operators
			if (key === "$and" || key === "$or") {
				const operator = key === "$and" ? "AND" : "OR";
				const joinedConditions = (value as readonly WhereClause<T>[])
					.map(
						(condition) =>
							`(${this.translateWhereConditions(condition, depth + 1, tableName, tableAlias, currentSchema, negated)})`,
					)
					.join(` ${operator} `);
				conditions.push(`(${joinedConditions})`);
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
						? `${escapeIdentifier(currentTableAlias)}.${escapeIdentifier(foreignKey)}`
						: escapeIdentifier(foreignKey);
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
				? `${escapeIdentifier(currentTableAlias)}.${escapeIdentifier(key)}`
				: escapeIdentifier(key);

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
		this.readsRelations = true;
		return buildRelationExists({
			relation,
			source,
			sourceAlias,
			registry: this.schemaRegistry,
			quote: escapeIdentifier,
			...(condition && { condition }),
		});
	}

	/**
	 * `=` or `<>`. JSON columns: MySQL takes a text parameter for a JSON string,
	 * which never equals an object, and MariaDB compares the text itself.
	 * JSON_EXTRACT works around both; MariaDB has no CAST(... AS JSON).
	 */
	private compareEqual(
		column: string,
		comparison: "=" | "<>",
		value: unknown,
		currentSchema?: SchemaDefinition,
		fieldPath?: string,
	): string {
		const param = this.addParam(value, currentSchema, fieldPath);
		const type = fieldPath && currentSchema?.fields[fieldPath]?.type;
		return type === "json" || type === "array"
			? `JSON_EXTRACT(${column}, '$') ${comparison} JSON_EXTRACT(${param}, '$')`
			: `${column} ${comparison} ${param}`;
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
					: this.compareEqual(fieldName, "=", value, currentSchema, fieldPath);

			case "$ne":
				return value === null
					? `${fieldName} IS NOT NULL`
					: this.compareEqual(fieldName, "<>", value, currentSchema, fieldPath);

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
					// TODO: bu verinin de query builderde normalize edilmesi lazim.
					throwQueryError({
						adapter: "mysql",
						message: "$in operator requires array value",
					});
				}
				if (value.length === 0) {
					return "FALSE";
				}
				return `${fieldName} IN (${value.map((v) => this.addParam(v, currentSchema, fieldPath)).join(", ")})`;

			case "$nin":
				if (!Array.isArray(value)) {
					// TODO: bu verinin de query builderde normalize edilmesi lazim.
					throwQueryError({
						adapter: "mysql",
						message: "$nin operator requires array value",
					});
				}
				if (value.length === 0) {
					return "TRUE";
				}
				return `${fieldName} NOT IN (${value.map((v) => this.addParam(v, currentSchema, fieldPath)).join(", ")})`;

			// Patterns are compared by character code, so that they find the same
			// whatever collation a table has: accents always count, and case does
			// except for the `i` variants. Adapter-added `%` wrappers escape LIKE
			// metacharacters with an explicit ESCAPE.
			case "$like":
				return `${fieldName} COLLATE utf8mb4_bin LIKE ${this.addParam(value, currentSchema, fieldPath)}`;

			case "$ilike":
				// MySQL doesn't have ILIKE, use LOWER() workaround
				return `LOWER(${fieldName}) COLLATE utf8mb4_bin LIKE LOWER(${this.addParam(value, currentSchema, fieldPath)})`;

			case "$contains":
				return `${fieldName} COLLATE utf8mb4_bin LIKE ${this.addParam(`%${escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\\\'`;

			case "$icontains":
				return `LOWER(${fieldName}) COLLATE utf8mb4_bin LIKE LOWER(${this.addParam(`%${escapeLikePattern(String(value))}%`, currentSchema, fieldPath)}) ESCAPE '\\\\'`;

			case "$notContains":
				return `${fieldName} COLLATE utf8mb4_bin NOT LIKE ${this.addParam(`%${escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\\\'`;

			case "$startsWith":
				return `${fieldName} COLLATE utf8mb4_bin LIKE ${this.addParam(`${escapeLikePattern(String(value))}%`, currentSchema, fieldPath)} ESCAPE '\\\\'`;

			case "$endsWith":
				return `${fieldName} COLLATE utf8mb4_bin LIKE ${this.addParam(`%${escapeLikePattern(String(value))}`, currentSchema, fieldPath)} ESCAPE '\\\\'`;

			case "$istartsWith":
				return `LOWER(${fieldName}) COLLATE utf8mb4_bin LIKE LOWER(${this.addParam(`${escapeLikePattern(String(value))}%`, currentSchema, fieldPath)}) ESCAPE '\\\\'`;

			case "$iendsWith":
				return `LOWER(${fieldName}) COLLATE utf8mb4_bin LIKE LOWER(${this.addParam(`%${escapeLikePattern(String(value))}`, currentSchema, fieldPath)}) ESCAPE '\\\\'`;

			case "$regex": {
				const { source, flags } =
					value instanceof RegExp ? value : { source: value, flags: "" };
				const pattern = flags.includes("i") ? `(?i)${source}` : source;
				return `${fieldName} COLLATE utf8mb4_bin REGEXP ${this.addParam(pattern, currentSchema, fieldPath)}`;
			}

			case "$exists":
				return value ? `${fieldName} IS NOT NULL` : `${fieldName} IS NULL`;

			case "$null":
				return value ? `${fieldName} IS NULL` : `${fieldName} IS NOT NULL`;

			case "$notNull":
				return value ? `${fieldName} IS NOT NULL` : `${fieldName} IS NULL`;

			default:
				throwQueryError({
					adapter: "mysql",
					message: `Unsupported operator: ${operator}`,
				});
		}
	}
}
