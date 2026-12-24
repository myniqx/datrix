/**
 * PostgreSQL Database Adapter
 *
 * Main adapter implementation for PostgreSQL.
 * Handles connection pooling, query execution, transactions, and schema operations.
 */

import type { PgConnection, PgRunner } from "./driver";

import { PostgresQueryTranslator, isOptionalColumn } from "./query-translator";
import type { PostgresCoreConfig } from "./types";
import { getPostgresTypeWithModifiers } from "./types";
import { QueryObject } from "@datrix/core";
import type { IdValue } from "@datrix/core";
import {
	AlterOperation,
	ConnectionState,
	DatabaseAdapter,
	DuplicateSummary,
	GroupCountData,
	QueryMetadata,
	QueryResult,
	RowFilter,
	RowSummary,
	StructureInspector,
	Transaction,
} from "@datrix/core";
import {
	DatrixAdapterError,
	throwNotConnected,
	throwConnectionError,
	throwMigrationError,
	throwIntrospectionError,
	throwTransactionError,
	throwQueryError,
	throwMetaFieldAlreadyExists,
	throwMetaFieldNotFound,
} from "@datrix/core";
import { validateQueryObject } from "@datrix/core";
import {
	FieldDefinition,
	DatrixEntry,
	IndexDefinition,
	ISchemaRegistry,
	SchemaDefinition,
} from "@datrix/core";
import { DATRIX_META_MODEL, DATRIX_META_KEY_PREFIX } from "@datrix/core";
import {
	applyMetaIndexOperation,
	getColumnName,
	getFieldReference,
	getIndexName,
	shortenIdentifier,
	isSameReference,
	pinIndexNames,
} from "@datrix/core";
import { PostgresPopulator } from "./populate";
import { PgClient } from "./pg-client";
import { PostgresExporter } from "./export-import/exporter";
import { PostgresImporter } from "./export-import/importer";
import { ExportWriter, ImportReader } from "@datrix/core";
import { findDuplicates } from "./duplicates";
import { findRows, readRows } from "./rows";
import { buildForeignKeyClause, buildUnmatchedCondition } from "./foreign-key";
import { PostgresInspector } from "./inspector";
import { convertRowTypes, schemaNeedsConversion } from "./type-conversion";

const CONSTRAINT_TYPE = { foreignKey: "f", unique: "u", check: "c" } as const;

/**
 * PostgreSQL adapter implementation
 */
export class PostgresCoreAdapter implements DatabaseAdapter<PostgresCoreConfig> {
	readonly name = "postgres";
	readonly migrationLevel = 3;
	readonly config: PostgresCoreConfig;

	private state: ConnectionState = "disconnected";
	private _schemas: ISchemaRegistry | undefined;
	private _translator: PostgresQueryTranslator | undefined;

	getTranslator(): PostgresQueryTranslator {
		return this._translator!;
	}

	constructor(config: PostgresCoreConfig) {
		this.config = config;
	}

	get inspector(): StructureInspector {
		return new PostgresInspector(this.config.runner, this.getTranslator());
	}

	/**
	 * Connect to PostgreSQL
	 */
	async connect(schemas: ISchemaRegistry): Promise<void> {
		if (this.state === "connected") {
			return;
		}
		this.state = "connecting";
		this._schemas = schemas;
		this._translator = new PostgresQueryTranslator(schemas);

		try {
			await this.config.ping();
			this.state = "connected";
		} catch (error) {
			this.state = "error";
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "postgres",
				message: `Failed to connect to PostgreSQL: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Disconnect from PostgreSQL
	 */
	async disconnect(): Promise<void> {
		if (this.state === "disconnected") {
			return;
		}

		try {
			await this.config.end();

			this.state = "disconnected";
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "postgres",
				message: `Failed to disconnect from PostgreSQL: ${message}`,
				operation: "disconnect",
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Check if connected
	 */
	isConnected(): boolean {
		return this.state === "connected";
	}

	/**
	 * Get connection state
	 */
	getConnectionState(): ConnectionState {
		return this.state;
	}

	/**
	 * Execute query
	 *
	 * @param query - Query object to execute
	 * @param connection - Optional PgConnection for transaction support. If provided, query runs on this connection instead of the pooled runner.
	 */
	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
		connection?: PgConnection,
	): Promise<QueryResult<TResult>> {
		validateQueryObject(query);

		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		const queryRunner: PgRunner = connection ?? this.config.runner;

		const pgClient = new PgClient(queryRunner, query as any);
		let lastSql: string | undefined;

		try {
			if (query.type === "select" && query.populate) {
				const populator = new PostgresPopulator(
					pgClient,
					this.getTranslator(),
					this._schemas!,
				);

				const rows = await populator.populate<TResult>(query);
				const metadata: QueryMetadata = {
					rowCount: rows.length,
					affectedRows: 0,
				};
				return { rows, metadata };
			}

			const { sql, params } = this.getTranslator().translate(query);
			lastSql = sql;
			const result = await pgClient.query(sql, params);

			if (query.type === "select") {
				let rows = result.rows as unknown as TResult[];

				const targetSchema = this._schemas?.getByTableName(query.table)?.schema;
				if (targetSchema && schemaNeedsConversion(targetSchema)) {
					rows = rows.map((row) =>
						convertRowTypes(
							row as unknown as Record<string, unknown>,
							targetSchema,
						),
					) as unknown as TResult[];
				}

				const metadata: QueryMetadata = {
					rowCount: rows.length,
					affectedRows: 0,
				};
				return { rows, metadata };
			}

			if (query.type === "count") {
				if (query.groupBy && query.groupBy.length > 0) {
					const countMany: GroupCountData[] = (
						result.rows as Record<string, unknown>[]
					).map((row) => {
						const { count, ...groupFields } = row;
						return {
							...groupFields,
							count:
								typeof count === "string"
									? parseInt(count, 10)
									: (count as number),
						};
					});
					const metadata: QueryMetadata = {
						rowCount: 0,
						affectedRows: 0,
						countMany,
					};
					return { rows: [] as TResult[], metadata };
				}

				const countRow = result.rows[0] as
					{ count: string | number } | undefined;
				const count = countRow
					? typeof countRow.count === "string"
						? parseInt(countRow.count, 10)
						: countRow.count
					: 0;
				const metadata: QueryMetadata = {
					rowCount: 0,
					affectedRows: 0,
					count,
				};
				return { rows: [] as TResult[], metadata };
			}

			// insert, update, delete, upsert — rows contain {id} from RETURNING id
			// int ids may come back as strings (BIGINT); uuid ids stay strings
			const toId = (r: unknown): IdValue => {
				const row = r as { id: string | number };
				return typeof row.id === "string" && /^\d+$/.test(row.id)
					? parseInt(row.id, 10)
					: row.id;
			};
			const ids = result.rows.map(toId);
			const idRows = ids.map((id) => ({ id })) as TResult[];
			const metadata: QueryMetadata = {
				rowCount: ids.length,
				affectedRows: ids.length,
				...(query.type === "insert" && { insertIds: ids }),
				...(query.type === "upsert" && {
					insertIds: result.rows
						.filter((r) => (r as { __inserted: boolean }).__inserted)
						.map(toId),
				}),
			};

			return { rows: idRows, metadata };
		} catch (error) {
			throw this.mapPostgresError(error, query, lastSql);
		}
	}

	/**
	 * Map Postgres errors to standardized DatrixAdapterError
	 */
	private mapPostgresError<TResult extends DatrixEntry>(
		error: unknown,
		query?: QueryObject<TResult>,
		sql?: string,
	): DatrixAdapterError {
		if (error instanceof DatrixAdapterError) {
			return error;
		}

		const message = error instanceof Error ? error.message : String(error);
		const details = error as {
			code?: string;
			severity?: string;
			detail?: string;
			hint?: string;
		};

		return new DatrixAdapterError(`Query execution failed: ${message}`, {
			adapter: "postgres",
			code: "ADAPTER_QUERY_ERROR",
			operation: "query",
			context: {
				...(query && { query: { type: query.type, table: query.table } }),
				...(sql && { sql }),
				...(details.code && { pgCode: details.code }),
				...(details.severity && { pgSeverity: details.severity }),
				...(details.detail && { pgDetail: details.detail }),
				...(details.hint && { pgHint: details.hint }),
			},
			cause: error instanceof Error ? error : undefined,
		});
	}

	/**
	 * Execute raw SQL query
	 */
	async executeRawQuery<TResult extends DatrixEntry>(
		sql: string,
		params: readonly unknown[],
	): Promise<QueryResult<TResult>> {
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const result = await this.config.runner.query(sql, params);

			const metadata: QueryMetadata = {
				rowCount: result.rowCount ?? 0,
				affectedRows: result.rowCount ?? 0,
			};

			return {
				rows: result.rows as readonly TResult[],
				metadata,
			};
		} catch (error) {
			throw this.mapPostgresError(error, undefined, sql);
		}
	}

	/**
	 * Begin transaction
	 */
	async beginTransaction(): Promise<Transaction> {
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		const connection = await this.config.connect();

		try {
			await connection.query("BEGIN");

			const transaction = new PostgresTransaction(
				connection,
				this,
				`tx_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
			);

			return transaction;
		} catch (error) {
			connection.release(true);
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to begin transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Create table from schema
	 */
	async createTable(
		schema: SchemaDefinition,
		connection?: PgConnection,
		options?: {
			/**
			 * Set to true when called from the importer.
			 * Skips FK constraint creation (added later via ALTER TABLE) and
			 * skips upsertSchemaMeta so the importer can restore _datrix data as-is.
			 */
			isImport?: boolean;
		},
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const columns: string[] = [];
			const foreignKeyConstraints: string[] = [];

			for (const [fieldName, field] of Object.entries(schema.fields)) {
				if (field.type === "relation") continue;
				const columnDef = this.buildColumnDefinition(
					fieldName,
					field,
					schema.tableName!,
				);
				columns.push(columnDef);

				const references = getFieldReference(field);
				if (!options?.isImport && references) {
					foreignKeyConstraints.push(
						buildForeignKeyClause(this.getTranslator(), fieldName, references),
					);
				}
			}

			const tableName = this.getTranslator().escapeIdentifier(
				schema.tableName!,
			);
			const allDefinitions = [...columns, ...foreignKeyConstraints];
			const sql = `CREATE TABLE ${tableName} (\n  ${allDefinitions.join(",\n  ")}\n)`;

			await queryRunner!.query(sql);

			if (schema.indexes && schema.indexes.length > 0) {
				for (const index of schema.indexes) {
					await this.createIndex(schema.tableName!, index, schema, queryRunner);
				}
			}

			// Track schema in _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport) {
				if (schema.name !== DATRIX_META_MODEL) {
					const metaExists = await this.tableExists(
						DATRIX_META_MODEL,
						queryRunner,
					);
					if (!metaExists) {
						throwMigrationError({
							adapter: "postgres",
							message: `Cannot create table '${schema.name}': '${DATRIX_META_MODEL}' table does not exist yet. Create '${DATRIX_META_MODEL}' first.`,
						});
					}
				}

				await this.upsertSchemaMeta(schema, queryRunner!);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to create table '${schema.name}': ${message}`,
				table: schema.tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Drop table
	 */
	async dropTable(
		tableName: string,
		connection?: PgConnection,
		options?: { isImport?: boolean; cascade?: boolean },
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const escapedTable = this.getTranslator().escapeIdentifier(tableName);
			const cascadeClause = options?.cascade ? " CASCADE" : "";
			await queryRunner!.query(
				`DROP TABLE IF EXISTS ${escapedTable}${cascadeClause}`,
			);

			// Remove schema from _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport && tableName !== DATRIX_META_MODEL) {
				const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
				const escapedMetaTable =
					this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
				await queryRunner!.query(
					`DELETE FROM ${escapedMetaTable} WHERE "key" = $1`,
					[metaKey],
				);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to drop table '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Rename table
	 */
	async renameTable(
		from: string,
		to: string,
		connection?: PgConnection,
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const translator = this.getTranslator();
			const escapedFrom = translator.escapeIdentifier(from);
			const escapedTo = translator.escapeIdentifier(to);
			await queryRunner!.query(
				`ALTER TABLE ${escapedFrom} RENAME TO ${escapedTo}`,
			);

			if (from !== DATRIX_META_MODEL && to !== DATRIX_META_MODEL) {
				const oldKey = `${DATRIX_META_KEY_PREFIX}${from}`;
				const newKey = `${DATRIX_META_KEY_PREFIX}${to}`;
				const escapedMetaTable = translator.escapeIdentifier(DATRIX_META_MODEL);
				await queryRunner!.query(
					`UPDATE ${escapedMetaTable} SET "key" = $1 WHERE "key" = $2`,
					[newKey, oldKey],
				);

				// Fix the stale tableName inside the renamed schema's own JSON,
				// and patch any references.table pointing at the old name in
				// other stored schemas.
				const allMetaResult = await queryRunner!.query<{
					key: string;
					value: string;
				}>(
					`SELECT "key", "value" FROM ${escapedMetaTable} WHERE "key" LIKE $1`,
					[`${DATRIX_META_KEY_PREFIX}%`],
				);

				for (const row of allMetaResult.rows) {
					const schema = JSON.parse(row.value) as SchemaDefinition;
					const fields = { ...schema.fields };
					let changed = false;

					let newTableName = schema.tableName;
					let indexes = schema.indexes;
					if (row.key === newKey && indexes) {
						indexes = pinIndexNames(from, indexes);
						changed = true;
					}
					if (row.key === newKey && schema.tableName === from) {
						newTableName = to;
						changed = true;
					}

					for (const [fieldName, field] of Object.entries(fields)) {
						if (
							(field.type === "number" || field.type === "uuid") &&
							field.references?.table === from
						) {
							fields[fieldName] = {
								...field,
								references: { ...field.references, table: to },
							};
							changed = true;
						}
					}

					if (changed) {
						const updatedSchema: SchemaDefinition = {
							...schema,
							...(newTableName !== undefined && { tableName: newTableName }),
							...(indexes !== undefined && { indexes }),
							fields,
						};
						await queryRunner!.query(
							`UPDATE ${escapedMetaTable} SET "value" = $1, "updatedAt" = NOW() WHERE "key" = $2`,
							[JSON.stringify(updatedSchema), row.key],
						);
					}
				}
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to rename table '${from}' to '${to}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Alter table
	 */
	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
		connection?: PgConnection,
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const escapedTable = this.getTranslator().escapeIdentifier(tableName);

			// modifyColumn needs the OLD field definition (AlterOperation only
			// carries newDefinition) to know which sub-statements are actually
			// needed. Lazily loaded once and cached, since multiple modifyColumn
			// ops can appear in the same alterTable call.
			let oldFields: Record<string, FieldDefinition> | undefined;
			const getOldField = async (
				column: string,
			): Promise<FieldDefinition | undefined> => {
				if (!oldFields) {
					const schema = await this.readSchemaMeta(tableName, queryRunner!);
					oldFields = schema?.fields ?? {};
				}
				return oldFields[column];
			};

			const optionalityChanged: string[] = [];

			for (const op of operations) {
				const statements: string[] = [];

				switch (op.type) {
					case "addColumn": {
						const columnDef = this.buildColumnDefinition(
							op.column,
							op.definition,
							tableName,
						);
						statements.push(
							`ALTER TABLE ${escapedTable} ADD COLUMN ${columnDef}`,
						);

						const references = getFieldReference(op.definition);
						if (references) {
							statements.push(
								`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(this.getTranslator(), op.column, references)}`,
							);
						}
						break;
					}

					case "dropColumn": {
						const columnName = this.getTranslator().escapeIdentifier(op.column);
						statements.push(
							`ALTER TABLE ${escapedTable} DROP COLUMN ${columnName}`,
						);
						break;
					}

					case "modifyColumn": {
						const oldDefinition = await getOldField(op.column);
						if (
							oldDefinition &&
							(oldDefinition.required === true) !==
								(op.newDefinition.required === true)
						) {
							optionalityChanged.push(op.column);
						}
						const references = getFieldReference(op.newDefinition);
						const referencesChanged = !isSameReference(
							getFieldReference(oldDefinition),
							references,
						);
						if (referencesChanged) {
							await this.dropConstraints(
								"foreignKey",
								tableName,
								op.column,
								queryRunner,
							);
						}
						const wasUnique =
							!oldDefinition ||
							("unique" in oldDefinition && oldDefinition.unique);
						const isUnique =
							"unique" in op.newDefinition && op.newDefinition.unique;
						if (wasUnique && !isUnique) {
							await this.dropConstraints(
								"unique",
								tableName,
								op.column,
								queryRunner,
							);
						}
						statements.push(
							...(await this.buildModifyColumnStatements(
								tableName,
								escapedTable,
								op.column,
								oldDefinition,
								op.newDefinition,
								queryRunner,
								op.replaceEnumCheck,
							)),
						);
						if (referencesChanged && references) {
							statements.push(
								`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(this.getTranslator(), op.column, references)}`,
							);
						}
						break;
					}

					case "renameColumn": {
						const fromColumn = this.getTranslator().escapeIdentifier(op.from);
						const toColumn = this.getTranslator().escapeIdentifier(op.to);
						statements.push(
							`ALTER TABLE ${escapedTable} RENAME COLUMN ${fromColumn} TO ${toColumn}`,
						);
						break;
					}

					case "setForeignKey": {
						await this.dropConstraints(
							"foreignKey",
							tableName,
							op.column,
							queryRunner,
						);
						statements.push(
							`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(this.getTranslator(), op.column, op.references)}`,
						);
						break;
					}

					case "setUnique": {
						const existing = await this.findConstraints(
							"unique",
							tableName,
							op.column,
							queryRunner,
						);
						if (existing.length === 0) {
							statements.push(
								this.buildAddUniqueStatement(tableName, op.column),
							);
						}
						break;
					}

					case "fillForeignKey": {
						const translator = this.getTranslator();
						await queryRunner.query(
							`UPDATE ${escapedTable} t SET ${translator.escapeIdentifier(op.column)} = $1 WHERE ${buildUnmatchedCondition(translator, op.column, op.references, op.includeEmpty)}`,
							[op.value],
						);
						break;
					}
				}

				for (const sql of statements) {
					await queryRunner!.query(sql);
				}
			}

			if (tableName !== DATRIX_META_MODEL) {
				await this.applyOperationsToMetaSchema(
					tableName,
					operations,
					queryRunner!,
				);
				for (const column of optionalityChanged) {
					await this.rebuildIndexes(tableName, column, queryRunner);
				}
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to alter table '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Names of the single-column constraints of a kind on a column. Looked up
	 * by column: names differ between CREATE TABLE and import, and stay the
	 * same when the table or column is renamed.
	 */
	private async findConstraints(
		kind: keyof typeof CONSTRAINT_TYPE,
		tableName: string,
		column: string,
		queryRunner: PgRunner,
	): Promise<readonly string[]> {
		const result = await queryRunner.query<{ name: string }>(
			`SELECT con.conname AS "name"
			 FROM pg_constraint con
			 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
			 WHERE con.contype = $3
			   AND con.conrelid = to_regclass($1)
			   AND array_length(con.conkey, 1) = 1
			   AND a.attname = $2
			   AND (con.contype <> 'c' OR con.conname LIKE 'chk\\_%')`,
			[
				this.getTranslator().escapeIdentifier(tableName),
				column,
				CONSTRAINT_TYPE[kind],
			],
		);
		return result.rows.map((row) => row.name);
	}

	private async dropConstraints(
		kind: keyof typeof CONSTRAINT_TYPE,
		tableName: string,
		column: string,
		queryRunner: PgRunner,
	): Promise<void> {
		const translator = this.getTranslator();
		for (const name of await this.findConstraints(
			kind,
			tableName,
			column,
			queryRunner,
		)) {
			await queryRunner.query(
				`ALTER TABLE ${translator.escapeIdentifier(tableName)} DROP CONSTRAINT ${translator.escapeIdentifier(name)}`,
			);
		}
	}

	private buildAddUniqueStatement(tableName: string, column: string): string {
		const translator = this.getTranslator();
		const name = this.constraintName("uq", tableName, column);
		return `ALTER TABLE ${translator.escapeIdentifier(tableName)} ADD CONSTRAINT ${translator.escapeIdentifier(name)} UNIQUE (${translator.escapeIdentifier(column)})`;
	}

	/**
	 * Add index and record it in `_datrix`
	 */
	async addIndex(
		tableName: string,
		index: IndexDefinition,
		schema?: SchemaDefinition,
		connection?: PgConnection,
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		if (tableName === DATRIX_META_MODEL) {
			return this.createIndex(tableName, index, schema, queryRunner);
		}

		await this.createIndex(
			tableName,
			index,
			schema ?? (await this.readSchemaMeta(tableName, queryRunner)),
			queryRunner,
		);
		await this.applyOperationsToMetaSchema(
			tableName,
			[{ type: "addMetaIndex", index }],
			queryRunner,
		);
	}

	/**
	 * Create the recorded indexes on a column again: whether it is optional
	 * decides about the position of nulls in them
	 */
	private async rebuildIndexes(
		tableName: string,
		column: string,
		queryRunner: PgRunner,
	): Promise<void> {
		const schema = await this.readSchemaMeta(tableName, queryRunner);
		for (const index of schema?.indexes ?? []) {
			const columns = index.fields.map((f) => getColumnName(schema!.fields, f));
			// One with a column that is renamed as well is replaced by core
			if (
				!columns.includes(column) ||
				!columns.every((name) => schema!.fields[name])
			) {
				continue;
			}
			const name = this.getTranslator().escapeIdentifier(
				this.shorten(getIndexName(tableName, index)),
			);
			await queryRunner.query(`DROP INDEX IF EXISTS ${name}`);
			await this.createIndex(tableName, index, schema, queryRunner);
		}
	}

	/**
	 * Create the physical index
	 */
	private async createIndex(
		tableNameParam: string,
		index: IndexDefinition,
		schema: SchemaDefinition | undefined,
		queryRunner: PgRunner,
	): Promise<void> {
		try {
			const tableName = tableNameParam;
			const escapedTable = this.getTranslator().escapeIdentifier(tableName);
			const indexName = this.shorten(getIndexName(tableName, index));
			const escapedIndexName = this.getTranslator().escapeIdentifier(indexName);

			const mappedFields = index.fields.map((fieldName) => {
				if (schema) {
					const field = schema.fields[fieldName];
					if (field && field.type === "relation") {
						const relationField = field as { foreignKey?: string };
						return relationField.foreignKey || fieldName;
					}
				}
				return fieldName;
			});

			// Only this order of nulls serves `orderBy`, see translateOrderBy
			const ordered = index.type === undefined || index.type === "btree";
			const fields = mappedFields
				.map((column) => {
					const name = this.getTranslator().escapeIdentifier(column);
					return ordered && isOptionalColumn(schema, column)
						? `${name} NULLS FIRST`
						: name;
				})
				.join(", ");
			const unique = index.unique ? "UNIQUE " : "";
			const using = index.type ? ` USING ${index.type.toUpperCase()}` : "";
			const sql = `CREATE ${unique}INDEX ${escapedIndexName} ON ${escapedTable}${using} (${fields})`;
			await queryRunner.query(sql);
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to add index on table '${tableNameParam}': ${message}`,
				table: tableNameParam,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Drop index and forget it in `_datrix`
	 */
	async dropIndex(
		tableName: string,
		indexName: string,
		connection?: PgConnection,
	): Promise<void> {
		const queryRunner: PgRunner = connection ?? this.config.runner;
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const escapedIndexName = this.getTranslator().escapeIdentifier(
				this.shorten(indexName),
			);
			await queryRunner!.query(`DROP INDEX IF EXISTS ${escapedIndexName}`);

			if (tableName !== DATRIX_META_MODEL) {
				await this.applyOperationsToMetaSchema(
					tableName,
					[{ type: "dropMetaIndex", indexName }],
					queryRunner!,
				);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "postgres",
				message: `Failed to drop index '${indexName}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async findDuplicates(
		tableName: string,
		columns: readonly string[],
		sampleSize: number,
	): Promise<DuplicateSummary> {
		return findDuplicates(
			this.config.runner,
			this.getTranslator(),
			tableName,
			columns,
			sampleSize,
		);
	}

	async findRows(
		tableName: string,
		filter: RowFilter,
		sampleSize: number,
	): Promise<RowSummary> {
		return findRows(
			this.config.runner,
			this.getTranslator(),
			tableName,
			filter,
			sampleSize,
		);
	}

	async readRows(
		tableName: string,
		columns: readonly string[],
		after: IdValue | undefined,
		limit: number,
	): Promise<readonly Readonly<Record<string, unknown>>[]> {
		return readRows(
			this.config.runner,
			this.getTranslator(),
			tableName,
			columns,
			after,
			limit,
		);
	}

	/**
	 * Get datrix-managed table names: every table that has a schema entry in
	 * `_datrix` (key prefix `DATRIX_META_KEY_PREFIX`), plus `_datrix` itself.
	 *
	 * Unlike `getTables()` (broad `pg_tables` introspection, unchanged), this is
	 * the scope used by export/import so a shared-database host app's own
	 * tables are never touched. `_datrix` self-registers a meta row when it is
	 * created, but it is also included explicitly as a defensive fallback.
	 */
	async getManagedTables(connection?: PgRunner): Promise<readonly string[]> {
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		const queryRunner: PgRunner = connection ?? this.config.runner;

		// An empty database: a failed SELECT would abort the transaction of an import
		if (!(await this.tableExists(DATRIX_META_MODEL, queryRunner))) return [];

		try {
			const escapedMetaTable =
				this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
			const result = await queryRunner.query<{ key: string }>(
				`SELECT "key" FROM ${escapedMetaTable} WHERE "key" LIKE $1`,
				[`${DATRIX_META_KEY_PREFIX}%`],
			);

			const tables = new Set<string>([DATRIX_META_MODEL]);
			for (const row of result.rows) {
				tables.add(row.key.slice(DATRIX_META_KEY_PREFIX.length));
			}

			return Array.from(tables).sort();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "postgres",
				message: `Failed to get managed tables: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Get all table names
	 */
	async getTables(): Promise<readonly string[]> {
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const result = await this.config.runner.query<{
				tablename: string;
			}>(
				`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
			);

			return result.rows.map((row: { tablename: string }) => row.tablename);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "postgres",
				message: `Failed to get tables: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Get table schema (introspection)
	 */
	async getTableSchema(tableName: string): Promise<SchemaDefinition | null> {
		if (!this.isConnected()) {
			throwNotConnected({ adapter: "postgres" });
		}

		try {
			const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
			const escapedMetaTable =
				this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
			const metaResult = await this.config.runner.query<{
				value: string;
			}>(`SELECT "value" FROM ${escapedMetaTable} WHERE "key" = $1`, [metaKey]);

			if (metaResult.rows.length === 0) {
				return null;
			}

			return JSON.parse(metaResult.rows[0]!.value) as SchemaDefinition;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "postgres",
				message: `Failed to get table schema for '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Check if table exists
	 */
	async tableExists(
		tableName: string,
		connection?: PgRunner,
	): Promise<boolean> {
		if (!this.isConnected()) {
			return false;
		}

		const queryRunner: PgRunner = connection ?? this.config.runner;

		try {
			const result = await queryRunner.query<{
				exists: boolean;
			}>(
				`SELECT EXISTS (
          SELECT FROM pg_tables
          WHERE schemaname = 'public'
          AND tablename = $1
        ) as exists`,
				[tableName],
			);

			return result.rows[0]?.exists ?? false;
		} catch {
			return false;
		}
	}

	/**
	 * Upsert schema into _datrix metadata table
	 */
	private async upsertSchemaMeta(
		schema: SchemaDefinition,
		queryRunner: PgRunner,
	): Promise<void> {
		const metaKey = `${DATRIX_META_KEY_PREFIX}${schema.tableName ?? schema.name}`;
		const metaValue = JSON.stringify(schema);
		const escapedMetaTable =
			this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
		await queryRunner.query(
			`INSERT INTO ${escapedMetaTable} ("key", "value", "createdAt", "updatedAt")
			 VALUES ($1, $2, NOW(), NOW())
			 ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW()`,
			[metaKey, metaValue],
		);
	}

	/**
	 * Read the stored schema definition for a table from `_datrix`.
	 * Throws `throwMigrationError` if no meta row exists for the table.
	 */
	private async readSchemaMeta(
		tableName: string,
		queryRunner: PgRunner,
	): Promise<SchemaDefinition> {
		const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
		const escapedMetaTable =
			this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
		const metaResult = await queryRunner.query<{ value: string }>(
			`SELECT "value" FROM ${escapedMetaTable} WHERE "key" = $1`,
			[metaKey],
		);

		if (metaResult.rows.length === 0) {
			throwMigrationError({
				adapter: "postgres",
				message: `Schema meta for table '${tableName}' not found in _datrix`,
				table: tableName,
			});
		}

		return JSON.parse(metaResult.rows[0]!.value) as SchemaDefinition;
	}

	/**
	 * Read schema from _datrix, apply AlterOperations, write back
	 */
	private async applyOperationsToMetaSchema(
		tableName: string,
		operations: readonly AlterOperation[],
		queryRunner: PgRunner,
	): Promise<void> {
		const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
		const escapedMetaTable =
			this.getTranslator().escapeIdentifier(DATRIX_META_MODEL);
		const schema = await this.readSchemaMeta(tableName, queryRunner);
		const fields = { ...schema.fields };
		let indexes = schema.indexes ?? [];

		for (const op of operations) {
			switch (op.type) {
				case "addColumn":
					fields[op.column] = op.definition;
					break;
				case "dropColumn":
					delete fields[op.column];
					break;
				case "modifyColumn":
					fields[op.column] = op.newDefinition;
					break;
				case "renameColumn": {
					const fieldDef = fields[op.from];
					if (fieldDef !== undefined) {
						fields[op.to] = fieldDef;
						delete fields[op.from];
					}
					// Update relation fields that reference the renamed column
					for (const [key, def] of Object.entries(fields)) {
						if (def.type === "relation" && def.foreignKey === op.from) {
							fields[key] = { ...def, foreignKey: op.to };
						}
					}
					break;
				}
				case "addMetaField":
					if (fields[op.field] !== undefined) {
						throwMetaFieldAlreadyExists({
							adapter: "postgres",
							field: op.field,
							table: tableName,
						});
					}
					fields[op.field] = op.definition;
					break;
				case "dropMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "postgres",
							field: op.field,
							table: tableName,
						});
					}
					delete fields[op.field];
					break;
				case "modifyMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "postgres",
							field: op.field,
							table: tableName,
						});
					}
					fields[op.field] = op.newDefinition;
					break;
				case "addMetaIndex":
				case "dropMetaIndex":
					indexes = applyMetaIndexOperation(tableName, indexes, op);
					break;
			}
		}

		const updatedSchema: SchemaDefinition = {
			...schema,
			fields,
			...((schema.indexes || indexes.length > 0) && { indexes }),
		};
		const updatedValue = JSON.stringify(updatedSchema);
		await queryRunner.query(
			`UPDATE ${escapedMetaTable} SET "value" = $1, "updatedAt" = NOW() WHERE "key" = $2`,
			[updatedValue, metaKey],
		);
	}

	async exportData(writer: ExportWriter): Promise<void> {
		await new PostgresExporter(this.config.runner, this).export(writer);
	}

	async importData(reader: ImportReader): Promise<void> {
		await new PostgresImporter(this.config.runner, this).import(reader);
	}

	/** PostgreSQL allows 63 characters, generated names can be longer */
	private shorten(name: string): string {
		return shortenIdentifier(name, 63);
	}

	/**
	 * Name for a new constraint; existing ones are found by their column
	 */
	private constraintName(...parts: string[]): string {
		return this.shorten(parts.join("_"));
	}

	/**
	 * Build the CHECK constraint clause enforcing an enum field's values.
	 */
	private buildEnumCheckClause(
		tableName: string,
		fieldName: string,
		values: readonly string[],
	): string {
		const translator = this.getTranslator();
		const name = translator.escapeIdentifier(
			this.constraintName("chk", tableName, fieldName, "enum"),
		);
		const column = translator.escapeIdentifier(fieldName);
		const list = values.map((v) => translator.escapeValue(v)).join(", ");
		return `CONSTRAINT ${name} CHECK (${column} IN (${list}))`;
	}

	/**
	 * Build column definition for CREATE/ALTER TABLE
	 */
	private buildColumnDefinition(
		fieldName: string,
		field: FieldDefinition,
		tableName: string,
	): string {
		const columnName = this.getTranslator().escapeIdentifier(fieldName);

		const shouldAutoIncrement = field.type === "number" && field.autoIncrement;

		if (shouldAutoIncrement) {
			return `${columnName} SERIAL PRIMARY KEY`;
		}

		// uuid primary key — value is always generated by core before insert
		if (field.type === "uuid" && field.primary) {
			return `${columnName} UUID PRIMARY KEY`;
		}

		const pgType = getPostgresTypeWithModifiers(field);
		const nullable = field.required ? " NOT NULL" : "";
		const defaultValue =
			field.default !== undefined && typeof field.default !== "function"
				? ` DEFAULT ${this.escapeDefault(field)}`
				: "";

		// Named UNIQUE constraint (uq_<table>_<column>) so modifyColumn can
		// drop it by name when the unique flag is removed.
		const unique =
			"unique" in field && field.unique
				? ` CONSTRAINT ${this.getTranslator().escapeIdentifier(this.constraintName("uq", tableName, fieldName))} UNIQUE`
				: "";

		const enumCheck =
			field.type === "enum"
				? ` ${this.buildEnumCheckClause(tableName, fieldName, field.values)}`
				: "";

		return `${columnName} ${pgType}${nullable}${defaultValue}${unique}${enumCheck}`;
	}

	private escapeDefault(field: FieldDefinition): string {
		const translator = this.getTranslator();
		return field.type === "json" || field.type === "array"
			? translator.escapeJson(field.default)
			: translator.escapeValue(field.default);
	}

	/**
	 * Build the ALTER TABLE statements for a modifyColumn operation.
	 *
	 * Supported deltas: column type (always with USING cast), NOT NULL
	 * set/drop, DEFAULT set/drop, UNIQUE constraint add, and enum
	 * values (CHECK constraint swap). Runs inside the migration
	 * transaction, so emitting several statements is safe.
	 *
	 * When the old definition is unavailable, statements are emitted
	 * unconditionally from the new definition (idempotent forms).
	 */
	private async buildModifyColumnStatements(
		tableName: string,
		escapedTable: string,
		column: string,
		oldDefinition: FieldDefinition | undefined,
		newDefinition: FieldDefinition,
		queryRunner: PgRunner,
		replaceEnumCheck = false,
	): Promise<string[]> {
		const translator = this.getTranslator();
		const escapedColumn = translator.escapeIdentifier(column);
		const statements: string[] = [];

		if (newDefinition.type === "number" && newDefinition.autoIncrement) {
			throwMigrationError({
				adapter: "postgres",
				message: `Cannot modify column '${column}' on '${tableName}' to auto-increment: converting an existing column to SERIAL is not supported`,
				table: tableName,
			});
		}

		const newType = getPostgresTypeWithModifiers(newDefinition);
		const oldType = oldDefinition
			? getPostgresTypeWithModifiers(oldDefinition)
			: undefined;
		const typeChanged = oldType !== newType;

		const oldValues =
			oldDefinition?.type === "enum" ? oldDefinition.values : undefined;
		const newValues =
			newDefinition.type === "enum" ? newDefinition.values : undefined;
		const enumChanged =
			replaceEnumCheck ||
			JSON.stringify(oldValues ?? null) !== JSON.stringify(newValues ?? null);

		// Drop the enum CHECK before a type change or value swap — the old
		// constraint would otherwise block the cast / conflict with new values.
		// Its name may be from before a rename of the table or column.
		if ((typeChanged || enumChanged) && (oldValues || !oldDefinition)) {
			await this.dropConstraints("check", tableName, column, queryRunner);
		}

		if (typeChanged) {
			// A default of the old type cannot always be cast automatically;
			// drop it first, the new default is re-applied below.
			statements.push(
				`ALTER TABLE ${escapedTable} ALTER COLUMN ${escapedColumn} DROP DEFAULT`,
			);
			// An explicit cast to VARCHAR(n) cuts longer values without an error
			const castType = newType.startsWith("VARCHAR") ? "TEXT" : newType;
			statements.push(
				`ALTER TABLE ${escapedTable} ALTER COLUMN ${escapedColumn} TYPE ${newType} USING ${escapedColumn}::${castType}`,
			);
		}

		const oldRequired = oldDefinition?.required ?? false;
		const newRequired = newDefinition.required ?? false;
		if (!oldDefinition || oldRequired !== newRequired) {
			statements.push(
				`ALTER TABLE ${escapedTable} ALTER COLUMN ${escapedColumn} ${newRequired ? "SET" : "DROP"} NOT NULL`,
			);
		}

		const newDefault =
			newDefinition.default !== undefined &&
			typeof newDefinition.default !== "function"
				? this.escapeDefault(newDefinition)
				: undefined;
		const oldDefault =
			oldDefinition?.default !== undefined &&
			typeof oldDefinition.default !== "function"
				? this.escapeDefault(oldDefinition)
				: undefined;
		if (newDefault !== undefined) {
			if (typeChanged || oldDefault !== newDefault) {
				statements.push(
					`ALTER TABLE ${escapedTable} ALTER COLUMN ${escapedColumn} SET DEFAULT ${newDefault}`,
				);
			}
		} else if (!typeChanged && (oldDefault !== undefined || !oldDefinition)) {
			// typeChanged already emitted DROP DEFAULT above
			statements.push(
				`ALTER TABLE ${escapedTable} ALTER COLUMN ${escapedColumn} DROP DEFAULT`,
			);
		}

		const oldUnique =
			(oldDefinition && "unique" in oldDefinition && oldDefinition.unique) ??
			false;
		const newUnique =
			("unique" in newDefinition && newDefinition.unique) ?? false;
		if (newUnique && (!oldDefinition || !oldUnique)) {
			statements.push(this.buildAddUniqueStatement(tableName, column));
		}

		if (newValues && (typeChanged || enumChanged || !oldDefinition)) {
			statements.push(
				`ALTER TABLE ${escapedTable} ADD ${this.buildEnumCheckClause(tableName, column, newValues)}`,
			);
		}

		return statements;
	}
}

/**
 * PostgreSQL transaction implementation
 *
 * Delegates query execution to adapter's executeQuery with the transaction's client.
 * This eliminates code duplication (validate, populate, count parse, id mapping).
 */
class PostgresTransaction implements Transaction {
	readonly id: string;
	private client: PgConnection;
	private adapter: PostgresCoreAdapter;
	private committed = false;
	private rolledBack = false;
	private aborted = false;
	private released = false;

	constructor(client: PgConnection, adapter: PostgresCoreAdapter, id: string) {
		this.client = client;
		this.adapter = adapter;
		this.id = id;
	}

	private releaseConnection(discard: boolean): void {
		this.released = true;
		this.client.release(discard);
	}

	/**
	 * Execute query within transaction
	 */
	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
	): Promise<QueryResult<TResult>> {
		if (this.committed || this.rolledBack) {
			throwQueryError({
				adapter: "postgres",
				message: "Transaction already completed",
				query: query as QueryObject,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "postgres",
				message:
					"current transaction is aborted, commands ignored until end of transaction block",
				query: query as QueryObject,
			});
		}

		try {
			return await this.adapter.executeQuery<TResult>(query, this.client);
		} catch (error) {
			this.aborted = true;
			throw error;
		}
	}

	/**
	 * Execute raw SQL within transaction
	 */
	async executeRawQuery<TResult extends DatrixEntry>(
		sql: string,
		params: readonly unknown[],
	): Promise<QueryResult<TResult>> {
		if (this.committed || this.rolledBack) {
			throwQueryError({
				adapter: "postgres",
				message: "Transaction already completed",
				sql,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "postgres",
				message:
					"current transaction is aborted, commands ignored until end of transaction block",
				sql,
			});
		}

		try {
			const result = await this.client.query(sql, params);

			const metadata: QueryMetadata = {
				rowCount: result.rowCount ?? 0,
				affectedRows: result.rowCount ?? 0,
			};

			return {
				rows: result.rows as readonly TResult[],
				metadata,
			};
		} catch (error) {
			this.aborted = true;
			const message = error instanceof Error ? error.message : String(error);
			throwQueryError({
				adapter: "postgres",
				message: `Raw query failed: ${message}`,
				sql,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Commit transaction
	 */
	async commit(): Promise<void> {
		if (this.committed) {
			throwTransactionError({
				adapter: "postgres",
				message: "Transaction already committed",
			});
		}

		if (this.rolledBack) {
			throwTransactionError({
				adapter: "postgres",
				message: "Transaction already rolled back",
			});
		}

		if (this.released) {
			throwTransactionError({
				adapter: "postgres",
				message: "Transaction already failed",
			});
		}

		try {
			await this.client.query("COMMIT");
			this.committed = true;
		} catch (error) {
			this.aborted = true;
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to commit transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		} finally {
			this.releaseConnection(!this.committed);
		}
	}

	/**
	 * Rollback transaction
	 */
	async rollback(): Promise<void> {
		if (this.committed) {
			throwTransactionError({
				adapter: "postgres",
				message: "Transaction already committed",
			});
		}

		if (this.rolledBack) {
			throwTransactionError({
				adapter: "postgres",
				message: "Transaction already rolled back",
			});
		}

		// The server rolls back when a failed commit closes the connection
		if (this.released) return;

		try {
			await this.client.query("ROLLBACK");
			this.rolledBack = true;
		} catch (error) {
			this.aborted = true;
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to rollback transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		} finally {
			this.releaseConnection(!this.rolledBack);
		}
	}

	/**
	 * Create savepoint
	 */
	async savepoint(name: string): Promise<void> {
		try {
			const escapedName = this.adapter.getTranslator().escapeIdentifier(name);
			await this.client.query(`SAVEPOINT ${escapedName}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to create savepoint '${name}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Rollback to savepoint
	 */
	async rollbackTo(name: string): Promise<void> {
		try {
			const escapedName = this.adapter.getTranslator().escapeIdentifier(name);
			await this.client.query(`ROLLBACK TO SAVEPOINT ${escapedName}`);
			this.aborted = false;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to rollback to savepoint '${name}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Release savepoint
	 */
	async release(name: string): Promise<void> {
		try {
			const escapedName = this.adapter.getTranslator().escapeIdentifier(name);
			await this.client.query(`RELEASE SAVEPOINT ${escapedName}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "postgres",
				message: `Failed to release savepoint '${name}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async createTable(schema: SchemaDefinition): Promise<void> {
		return this.adapter.createTable(schema, this.client);
	}

	async dropTable(tableName: string): Promise<void> {
		return this.adapter.dropTable(tableName, this.client);
	}

	async renameTable(from: string, to: string): Promise<void> {
		return this.adapter.renameTable(from, to, this.client);
	}

	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
	): Promise<void> {
		return this.adapter.alterTable(tableName, operations, this.client);
	}

	async addIndex(tableName: string, index: IndexDefinition): Promise<void> {
		return this.adapter.addIndex(tableName, index, undefined, this.client);
	}

	async dropIndex(tableName: string, indexName: string): Promise<void> {
		return this.adapter.dropIndex(tableName, indexName, this.client);
	}
}

/**
 * Create PostgreSQL adapter
 */
export function createPostgresCoreAdapter(
	config: PostgresCoreConfig,
): PostgresCoreAdapter {
	return new PostgresCoreAdapter(config);
}
