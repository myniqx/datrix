/**
 * MySQL Populator
 *
 * Main orchestrator for populate functionality.
 * Decides strategy based on query complexity and executes accordingly.
 */

import type {
	OrderByItem,
	QueryPopulate,
	QueryPopulateOptions,
	QuerySelectObject,
	SchemaDefinition,
} from "@datrix/core";
import type { MySQLQueryTranslator } from "../query-translator";
import { escapeIdentifier, buildOrderByClause } from "../helpers";
import type { PopulateStrategy, PopulateOptionsAnalysis } from "./types";
import { JoinBuilder } from "./join-builder";
import { AggregationBuilder } from "./aggregation-builder";
import { ResultProcessor } from "./result-processor";
import { MySQLClient } from "../mysql-client";
import { throwMaxDepthExceeded, throwQueryError } from "@datrix/core";
import { DatrixEntry } from "@datrix/core";
import { MySQLQueryObject } from "../types";
import { ISchemaRegistry } from "@datrix/core";
import { resolveJunctionForeignKeys } from "./junction";

/**
 * Maximum populate nesting depth
 */
const MAX_POPULATE_DEPTH = 5;

/**
 * MySQL Populator Class
 *
 * Handles all populate operations with strategy selection:
 * - JSON Aggregation: Single query with JSON_ARRAYAGG() for simple cases
 * - Batched Queries: Complex populate options (limit, offset, where, orderBy)
 *   and/or nested populate — per-parent limit/offset via window functions
 *
 * @example
 * ```ts
 * const populator = new MySQLPopulator(client, translator, schemaRegistry);
 * const results = await populator.populate(query);
 * ```
 */
export class MySQLPopulator {
	private joinBuilder: JoinBuilder;
	private aggregationBuilder: AggregationBuilder;
	private resultProcessor: ResultProcessor;

	constructor(
		private client: MySQLClient,
		private translator: MySQLQueryTranslator,
		private schemaRegistry: ISchemaRegistry,
	) {
		this.joinBuilder = new JoinBuilder(schemaRegistry);
		this.aggregationBuilder = new AggregationBuilder(schemaRegistry);
		this.resultProcessor = new ResultProcessor();
	}

	/**
	 * Main entry point for populate
	 *
	 * Analyzes query, selects strategy, and executes populate
	 *
	 * @param query - Query object with populate
	 * @returns Rows with populated relations
	 */
	async populate<T extends DatrixEntry>(
		query: QuerySelectObject<T>,
	): Promise<readonly T[]> {
		if (!query.populate) {
			return [] as readonly T[];
		}

		// Normalize the select list once: core guarantees a concrete list, but
		// keep a fail-safe (schema-derived, non-hidden scalar fields) so a
		// missing select neither crashes the FK injection nor leaks hidden
		// columns via the `*` fallback.
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		const schema = modelName ? this.schemaRegistry.get(modelName) : undefined;
		const normalizedQuery: QuerySelectObject<T> = schema
			? ({
					...query,
					select: this.resolveSelectList(
						schema,
						query.select as readonly string[] | undefined,
					) as unknown as QuerySelectObject<T>["select"],
				} as QuerySelectObject<T>)
			: query;

		// Analyze populate requirements
		const analysis = this.analyzePopulate(
			normalizedQuery.populate!,
			normalizedQuery.table,
		);

		// Check max depth
		if (analysis.maxDepth > MAX_POPULATE_DEPTH) {
			throwMaxDepthExceeded({
				adapter: "mysql",
				currentDepth: analysis.maxDepth,
				maxDepth: MAX_POPULATE_DEPTH,
				relationPath: this.buildRelationPath(normalizedQuery.populate!),
			});
		}

		// Select strategy
		const strategy = this.selectStrategy(analysis);

		// Execute based on strategy
		switch (strategy) {
			case "json-aggregation":
				return this.executeJsonAggregation<T>(normalizedQuery);
			case "batched-queries":
				return this.executeBatchedQueries<T>(normalizedQuery);
		}
	}

	/**
	 * Strategy 1: JSON Aggregation (Default, Most Performant)
	 *
	 * Uses JSON_ARRAYAGG() and JSON_OBJECT() for single-query populate.
	 * Best for simple cases without complex populate options.
	 */
	private async executeJsonAggregation<T extends DatrixEntry>(
		query: QuerySelectObject<T>,
	): Promise<readonly T[]> {
		const modifiedQuery = this.buildJsonAggregationQuery(query);
		const { sql, params } = this.translator.translate(modifiedQuery);
		const [rows] = await this.client.execute(sql, params as unknown[]);

		return this.resultProcessor.processJsonAggregation<T>(
			rows as T[],
			query.populate!,
		);
	}

	/**
	 * Strategy 2: Batched Queries (Complex Options / Deep Nesting)
	 *
	 * Executes batched queries for each relation (avoids N+1).
	 * Supports recursive nested populate at any depth and per-parent
	 * limit/offset via ROW_NUMBER() window functions (MySQL 8.0+).
	 */
	private async executeBatchedQueries<T extends DatrixEntry>(
		query: QuerySelectObject<T>,
	): Promise<readonly T[]> {
		const modelName = this.schemaRegistry.findModelByTableName(query.table);
		if (!modelName) return [];

		const schema = this.schemaRegistry.get(modelName);
		if (!schema) return [];

		// Inject belongsTo FK columns into SELECT
		const fkColumnsNeeded: string[] = [];
		for (const [relationName] of Object.entries(query.populate ?? {})) {
			const relationField = schema.fields[relationName];
			if (!relationField || relationField.type !== "relation") continue;
			const rel = relationField as { kind: string; foreignKey?: string };
			if (rel.kind === "belongsTo" && rel.foreignKey) {
				fkColumnsNeeded.push(rel.foreignKey);
			}
		}

		const baseSelect = this.resolveSelectList(
			schema,
			query.select as readonly string[] | undefined,
		);
		for (const fk of fkColumnsNeeded) {
			if (!baseSelect.includes(fk)) {
				baseSelect.push(fk);
			}
		}
		const queryWithFks: QuerySelectObject<T> = {
			...query,
			select: baseSelect as unknown as QuerySelectObject<T>["select"],
		};

		const { sql, params } = this.translator.translate(queryWithFks);
		const [mainRows] = await this.client.execute(sql, params as unknown[]);
		const rows = mainRows as T[];

		if (rows.length === 0) {
			return rows;
		}

		await this.populateBatchedRows(
			rows,
			query.table,
			query.populate!,
			query.select as readonly string[] | undefined,
		);
		return rows;
	}

	/**
	 * Populate relations on already-fetched rows, recursively
	 *
	 * @param select - Fields asked for. Foreign keys that were only added to
	 *   find the related records are removed again.
	 */
	private async populateBatchedRows<T extends DatrixEntry>(
		rows: T[],
		tableName: string,
		populate: QueryPopulate<T>,
		select: readonly string[] | undefined,
	): Promise<void> {
		const modelName = this.schemaRegistry.findModelByTableName(tableName);
		const schema = modelName ? this.schemaRegistry.get(modelName) : undefined;
		if (!schema) return;

		const parentIds = rows.map((row) => row.id);
		const injectedKeys = new Set<string>();

		for (const [relationName, _options] of Object.entries(populate)) {
			const relation = schema.fields[relationName];
			const options = _options as QueryPopulateOptions<T>;
			if (!relation || relation.type !== "relation") continue;

			const targetSchema = this.schemaRegistry.get(relation.model);
			if (!targetSchema) continue;

			const targetTable =
				targetSchema.tableName ?? relation.model.toLowerCase();
			const from = `FROM ${escapeIdentifier(targetTable)} t`;
			const jsonObj = this.buildJsonObject(relation.model, options);
			const foreignKey = relation.foreignKey!;

			let query: { sql: string; params: unknown[] };
			let keys: unknown[] = parentIds;

			if (relation.kind === "belongsTo" || relation.kind === "hasOne") {
				// where on a single-record relation = "populate only when the
				// target matches, else null"; orderBy/limit/offset have no
				// per-parent meaning on a single row and are not applied
				const column =
					relation.kind === "belongsTo"
						? "t.`id`"
						: `t.${escapeIdentifier(foreignKey)}`;
				const where = this.buildPopulateWhere(options, targetTable);
				query = {
					sql: `SELECT ${column} as _fk, ${jsonObj} as data ${from} WHERE ${column} IN (?)${where.sql}`,
					params: where.params,
				};
				if (relation.kind === "belongsTo") {
					keys = rows
						.map((row) => row[foreignKey as keyof T])
						.filter((value) => value != null);
					if (select && !select.includes(foreignKey)) {
						injectedKeys.add(foreignKey);
					}
				}
			} else if (relation.kind === "hasMany") {
				query = this.buildConstrainedBatchSql(
					`t.${escapeIdentifier(foreignKey)}`,
					jsonObj,
					from,
					options,
					targetTable,
				);
			} else {
				const junctionTable = relation.through!;
				const { sourceFK, targetFK } = resolveJunctionForeignKeys(
					junctionTable,
					schema.name,
					relation.model,
					this.schemaRegistry,
				);
				query = this.buildConstrainedBatchSql(
					`j.${escapeIdentifier(sourceFK)}`,
					jsonObj,
					`${from} INNER JOIN ${escapeIdentifier(junctionTable)} j ON t.\`id\` = j.${escapeIdentifier(targetFK)}`,
					options,
					targetTable,
				);
			}

			const related =
				keys.length > 0
					? await this.fetchBatchQueryResultsWithParams<T>(
							query.sql,
							keys,
							query.params,
						)
					: [];

			if (options?.populate && related.length > 0) {
				await this.populateBatchedRows<T>(
					related.map(({ record }) => record),
					targetTable,
					options.populate,
					options.select as readonly string[] | undefined,
				);
			}

			const byKey = new Map<unknown, T[]>();
			for (const { key, record } of related) {
				const group = byKey.get(key);
				if (group) group.push(record);
				else byKey.set(key, [record]);
			}

			for (const row of rows) {
				const key =
					relation.kind === "belongsTo" ? row[foreignKey as keyof T] : row.id;
				const records = byKey.get(key) ?? [];
				row[relationName as keyof T] = (
					relation.kind === "belongsTo" || relation.kind === "hasOne"
						? (records[0] ?? null)
						: records
				) as T[keyof T];
			}
		}

		for (const key of injectedKeys) {
			for (const row of rows) delete row[key as keyof T];
		}
	}

	/**
	 * Build query with JSON aggregation
	 */
	private buildJsonAggregationQuery<T extends DatrixEntry>(
		query: QuerySelectObject<T>,
	): MySQLQueryObject<T> {
		const mysqlQuery = query as MySQLQueryObject<T>;
		const joins = this.joinBuilder.buildJoins(mysqlQuery, "json-aggregation");
		const aggregations = this.aggregationBuilder.buildAggregations(
			query.table,
			query.populate!,
		);

		const joinSQL = this.joinBuilder.generateJoinSQL(joins);
		const aggregationSQL =
			this.aggregationBuilder.generateAggregationSQL(aggregations);

		return {
			...query,
			_metadata: {
				populateJoins: joinSQL,
				populateAggregations: aggregationSQL,
			},
		} as MySQLQueryObject<T>;
	}

	/**
	 * Analyze populate requirements
	 */
	private analyzePopulate<T extends DatrixEntry>(
		populate: QueryPopulate<T>,
		tableName: string,
	): PopulateOptionsAnalysis {
		let maxDepth = 1;
		let hasComplexOptions = false;
		let relationCount = 0;
		let oneToManyCount = 0;
		let constrainedRelationCount = 0;

		const analyze = (
			pop: QueryPopulate<T>,
			currentTableName: string,
			depth: number,
		): void => {
			if (depth > maxDepth) {
				maxDepth = depth;
			}

			const modelName =
				this.schemaRegistry.findModelByTableName(currentTableName);
			if (!modelName) return;

			const schema = this.schemaRegistry.get(modelName);
			if (!schema) return;

			for (const [relationName, options] of Object.entries(pop)) {
				relationCount++;

				const relationField = schema.fields[relationName];
				if (!relationField || relationField.type !== "relation") continue;

				const relation = relationField as { kind: string; model: string };

				if (relation.kind === "hasMany" || relation.kind === "manyToMany") {
					oneToManyCount++;
				}

				if (typeof options === "object" && options !== null) {
					if (
						"limit" in options ||
						"offset" in options ||
						"where" in options ||
						"orderBy" in options
					) {
						hasComplexOptions = true;
						constrainedRelationCount++;
					}

					if ("populate" in options && options.populate) {
						const targetSchema = this.schemaRegistry.get(relation.model);
						if (targetSchema) {
							const targetTableName =
								targetSchema.tableName ?? relation.model.toLowerCase();
							analyze(options.populate, targetTableName, depth + 1);
						}
					}
				}
			}
		};

		analyze(populate, tableName, 1);

		const estimatedCost = oneToManyCount * maxDepth;

		return {
			hasComplexOptions,
			maxDepth,
			requiresSeparateQueries: maxDepth > 3,
			relationCount,
			oneToManyCount,
			constrainedRelationCount,
			estimatedCost,
		};
	}

	/**
	 * Select populate strategy based on analysis
	 *
	 * Strategy selection logic:
	 * 1. Complex options (limit/offset/where/orderBy) or nesting → batched-queries
	 * 2. Default → json-aggregation (subquery-based, no row explosion)
	 */
	private selectStrategy(analysis: PopulateOptionsAnalysis): PopulateStrategy {
		if (analysis.hasComplexOptions || analysis.maxDepth > 1) {
			return "batched-queries";
		}

		// Default: JSON aggregation (single query, most performant)
		return "json-aggregation";
	}

	/**
	 * Resolve a concrete select list: the query's own select when present,
	 * otherwise all non-relation, non-hidden fields from the schema.
	 */
	private resolveSelectList(
		schema: SchemaDefinition,
		select: readonly string[] | undefined,
	): string[] {
		if (select && select.length > 0) {
			return [...select];
		}
		return Object.entries(schema.fields)
			.filter(
				([, field]) =>
					field.type !== "relation" && !(field as { hidden?: boolean }).hidden,
			)
			.map(([name]) => name);
	}

	/**
	 * Collect FK columns needed by nested populate (belongsTo).
	 * These must be included in JSON_OBJECT so recursive populate can use them.
	 */
	private collectNestedFkColumns<T extends DatrixEntry>(
		targetModel: string,
		opts: QueryPopulateOptions<T>,
	): readonly string[] {
		if (!opts.populate) return [];

		const targetSchema = this.schemaRegistry.get(targetModel);
		if (!targetSchema) return [];

		const fkColumns: string[] = [];
		for (const [relName] of Object.entries(opts.populate)) {
			const relField = targetSchema.fields[relName];
			if (!relField || relField.type !== "relation") continue;
			const rel = relField as { kind: string; foreignKey?: string };
			if (rel.kind === "belongsTo" && rel.foreignKey) {
				fkColumns.push(rel.foreignKey);
			}
		}
		return fkColumns;
	}

	/**
	 * Execute a batched query and parse its JSON data column.
	 * MySQL positional params: first param is the IN array, rest are flat extra params.
	 * Error handling is delegated to MySQLClient.
	 */
	private async fetchBatchQueryResultsWithParams<T extends DatrixEntry>(
		sql: string,
		inParams: unknown[],
		extraParams: unknown[],
	): Promise<{ key: unknown; record: T }[]> {
		const [rows] = await this.client.query(sql, [inParams, ...extraParams]);
		return (rows as { _fk: unknown; data: string | T }[]).map((row) => ({
			key: row._fk,
			record: (typeof row.data === "string"
				? JSON.parse(row.data)
				: row.data) as T,
		}));
	}

	/**
	 * Build JSON_OBJECT expression for a target model.
	 * Includes all non-relation fields + FK columns needed for nested populate.
	 */
	private buildJsonObject<T extends DatrixEntry>(
		targetModel: string,
		opts?: QueryPopulateOptions<T>,
	): string {
		const targetSchema = this.schemaRegistry.get(targetModel);
		if (!targetSchema) return "JSON_OBJECT()";

		// Use select from options if provided, otherwise all non-relation fields
		const fields: string[] = opts?.select
			? [...(opts.select as string[])]
			: Object.entries(targetSchema.fields)
					.filter(([_, field]) => field.type !== "relation")
					.map(([name]) => name);

		// Inject FK columns needed for nested populate
		if (opts) {
			const fkColumns = this.collectNestedFkColumns(targetModel, opts);
			for (const fk of fkColumns) {
				if (!fields.includes(fk)) {
					fields.push(fk);
				}
			}
		}

		const jsonPairs = fields
			.map((f) => `'${f}', t.${escapeIdentifier(f)}`)
			.join(", ");

		return `JSON_OBJECT(${jsonPairs})`;
	}

	/**
	 * Translate populate-level WHERE against the target schema.
	 */
	private buildPopulateWhere<T extends DatrixEntry>(
		options: QueryPopulateOptions<T>,
		targetTable: string,
	): { sql: string; params: unknown[] } {
		if (!options.where) {
			return { sql: "", params: [] };
		}
		const whereResult = this.translator.translateWhere(
			options.where,
			0,
			targetTable,
			"t",
		);
		return {
			sql: ` AND ${whereResult.sql}`,
			params: [...whereResult.params],
		};
	}

	/**
	 * Build the batch SQL for a many-relation (hasMany/manyToMany).
	 *
	 * Without limit/offset: a single flat `IN (?)` query.
	 * With limit/offset: ROW_NUMBER() partitioned by the FK so the bounds
	 * apply PER PARENT ROW, not globally across the whole batch.
	 *
	 * @param fkExpr - Fully escaped FK expression (e.g. "t.`authorId`" or "j.`PostId`")
	 * @param fromClause - FROM clause with target aliased as `t` (junction as `j`)
	 */
	private buildConstrainedBatchSql<T extends DatrixEntry>(
		fkExpr: string,
		jsonObj: string,
		fromClause: string,
		options: QueryPopulateOptions<T>,
		targetTable: string,
	): { sql: string; params: unknown[] } {
		const where = this.buildPopulateWhere(options, targetTable);
		const orderClause =
			options.orderBy && options.orderBy.length > 0
				? buildOrderByClause(
						options.orderBy as unknown as readonly OrderByItem<DatrixEntry>[],
						this.translator.findSchema(targetTable),
						"t",
					)
				: "";

		const limit = this.toSafePopulateBound(options.limit, "limit");
		const offset = this.toSafePopulateBound(options.offset, "offset");

		if (limit === undefined && (offset === undefined || offset === 0)) {
			const orderSQL = orderClause ? ` ORDER BY ${orderClause}` : "";
			return {
				sql: `SELECT ${fkExpr} as _fk, ${jsonObj} as data ${fromClause} WHERE ${fkExpr} IN (?)${where.sql}${orderSQL}`,
				params: where.params,
			};
		}

		const off = offset ?? 0;
		const rnConditions: string[] = [];
		if (off > 0) {
			rnConditions.push(`w.\`_rn\` > ${off}`);
		}
		if (limit !== undefined) {
			rnConditions.push(`w.\`_rn\` <= ${off + limit}`);
		}
		const innerOrder = orderClause || "t.`id` ASC";

		return {
			sql: `SELECT w.\`_fk\`, w.\`data\` FROM ( SELECT ${fkExpr} as _fk, ${jsonObj} as data, ROW_NUMBER() OVER (PARTITION BY ${fkExpr} ORDER BY ${innerOrder}) as _rn ${fromClause} WHERE ${fkExpr} IN (?)${where.sql} ) w WHERE ${rnConditions.join(" AND ")} ORDER BY w.\`_fk\`, w.\`_rn\``,
			params: where.params,
		};
	}

	/**
	 * Validate a populate limit/offset value for literal inlining
	 */
	private toSafePopulateBound(
		value: number | undefined,
		name: string,
	): number | undefined {
		if (value === undefined) {
			return undefined;
		}
		if (!Number.isInteger(value) || value < 0) {
			throwQueryError({
				adapter: "mysql",
				message: `Invalid populate ${name}: ${String(value)} (must be a non-negative integer)`,
			});
		}
		return value;
	}

	/**
	 * Build relation path string for error messages
	 */
	private buildRelationPath<T extends DatrixEntry>(
		populate: QueryPopulate<T>,
		prefix = "",
	): string {
		const paths: string[] = [];

		for (const [relationName, options] of Object.entries(populate)) {
			const currentPath = prefix ? `${prefix}.${relationName}` : relationName;
			paths.push(currentPath);

			if (typeof options === "object" && options.populate) {
				paths.push(
					...this.buildRelationPath(options.populate, currentPath).split(", "),
				);
			}
		}

		return paths.join(", ");
	}
}
