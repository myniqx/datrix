/**
 * MySQL Database Adapter
 *
 * Main adapter implementation for MySQL/MariaDB.
 * Handles connection pooling, query execution, transactions, and schema operations.
 */

import type {
	Pool,
	PoolConnection,
	ResultSetHeader,
	RowDataPacket,
} from "mysql2/promise";
import { createPool } from "mysql2/promise";

import { MySQLQueryTranslator } from "./query-translator";
import { MySQLPopulator } from "./populate";
import { MySQLClient, mysqlCodeToAdapterCode } from "./mysql-client";
import { MySQLExporter } from "./export-import/exporter";
import { MySQLImporter } from "./export-import/importer";
import { ExportWriter, ImportReader } from "@datrix/core";
import type {
	MySQLConfig,
	MySQLQueryObject,
	ResolvedMySQLConfig,
} from "./types";
import { getMySQLTypeWithModifiers, parseConnectionString } from "./types";
import {
	QueryDeleteObject,
	QueryObject,
	QuerySelectObject,
	QueryUpsertObject,
	WhereClause,
} from "@datrix/core";
import { DatrixEntry } from "@datrix/core";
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
	AdapterErrorCode,
} from "@datrix/core";
import { MySQLInspector } from "./inspector";
import { validateQueryObject } from "@datrix/core";
import {
	FieldDefinition,
	ForeignKeyReference,
	IndexDefinition,
	ISchemaRegistry,
	SchemaDefinition,
} from "@datrix/core";
import { DATRIX_META_MODEL, DATRIX_META_KEY_PREFIX } from "@datrix/core";
import {
	applyMetaIndexOperation,
	getFieldReference,
	getIndexName,
	isSameReference,
	isUniqueColumn,
	pinIndexNames,
} from "@datrix/core";
import { getSchemaIdKind } from "@datrix/core";
import type { IdValue } from "@datrix/core";
import { findDuplicates } from "./duplicates";
import {
	buildCollationClause,
	getColumnCollation,
	getServer,
	resolveCollation,
} from "./collation";
import { findEnumChecks } from "./enum-checks";
import { buildComparableColumn, findRows, readRows } from "./rows";
import { TextConversion, buildRecollate } from "./text-conversion";
import {
	escapeIdentifier,
	escapeValue,
	buildForeignKeyClause,
	clampGeneratedIdentifier,
} from "./helpers";

/**
 * ER_DROP_INDEX_FK (1553): the index backs a foreign key constraint.
 */
function isIndexRequiredByForeignKey(error: unknown): boolean {
	for (let e = error; e instanceof Error; e = e.cause) {
		if ((e as { errno?: number }).errno === 1553) return true;
	}
	return false;
}

/** Whether the column of a field has a collation that was meant for it */
function hasTextRules(field: FieldDefinition | undefined): boolean {
	return (
		field?.type === "string" || field?.type === "enum" || field?.type === "uuid"
	);
}

/**
 * MySQL adapter implementation
 */
export class MySQLAdapter implements DatabaseAdapter<ResolvedMySQLConfig> {
	readonly name = "mysql";
	readonly migrationLevel = 3;
	readonly config: ResolvedMySQLConfig;

	private pool: Pool | undefined;
	private state: ConnectionState = "disconnected";
	private _schemas: ISchemaRegistry | undefined;
	private _translator: MySQLQueryTranslator | undefined;
	private collation: Promise<string> | undefined;

	constructor(config: MySQLConfig) {
		if ("connectionString" in config && config.connectionString) {
			const parsed = parseConnectionString(config.connectionString);
			this.config = { ...config, ...parsed };
		} else {
			this.config = config as ResolvedMySQLConfig;
		}
	}

	get inspector(): StructureInspector {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}
		const pool = this.pool!;
		const { database } = this.config;
		return new MySQLInspector(
			pool,
			database,
			new TextConversion({
				pool,
				database,
				getCollation: () => this.getCollation(),
				getManagedTables: () => this.getManagedTables(),
			}),
		);
	}

	getTranslator(): MySQLQueryTranslator {
		return this._translator!;
	}

	getSchemaRegistry(): ISchemaRegistry {
		return this._schemas!;
	}

	/**
	 * Connect to MySQL
	 */
	async connect(schemas: ISchemaRegistry): Promise<void> {
		if (this.state === "connected") {
			return;
		}

		this.state = "connecting";
		this._schemas = schemas;
		this._translator = new MySQLQueryTranslator(schemas);

		try {
			// Build pool options
			const poolOptions: Record<string, unknown> = {
				host: this.config.host ?? "localhost",
				port: this.config.port ?? 3306,
				database: this.config.database,
				user: this.config.user,
				password: this.config.password,
				connectionLimit: this.config.connectionLimit ?? 10,
				queueLimit: this.config.queueLimit ?? 0,
				waitForConnections: this.config.waitForConnections ?? true,
				connectTimeout: this.config.connectTimeout ?? 10000,
				charset: this.config.charset ?? "utf8mb4",
				timezone: this.config.timezone ?? "local",
				// DECIMAL columns come back as JS numbers, not strings.
				// Values beyond 2^53 lose precision — acceptable, core assumes
				// JS numbers everywhere.
				decimalNumbers: true,
			};

			// Add SSL config if provided
			if (this.config.ssl === true) {
				poolOptions["ssl"] = {};
			} else if (typeof this.config.ssl === "object") {
				poolOptions["ssl"] = { ...this.config.ssl };
			}

			this.pool = createPool(poolOptions as Parameters<typeof createPool>[0]);

			const connection = await this.pool.getConnection();
			connection.release();

			// Asked for later otherwise: only changes of the structure need it
			if (this.config.collation !== undefined) await this.getCollation();

			this.state = "connected";
		} catch (error) {
			this.state = "error";
			this.collation = undefined;
			// Open connections would keep the process alive
			await this.pool?.end().catch(() => undefined);
			this.pool = undefined;
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "mysql",
				message: `Failed to connect to MySQL: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/** Collation for new tables */
	private getCollation(): Promise<string> {
		this.collation ??= resolveCollation(
			this.pool!,
			this.config.collation,
		).catch((error: unknown) => {
			this.collation = undefined;
			throw error;
		});
		return this.collation;
	}

	/**
	 * Collation a foreign key column needs: the one of the column it refers to,
	 * which may be in a table from before. Undefined for numbers, and for
	 * tables that do not exist yet.
	 */
	private async getReferenceCollation(
		field: FieldDefinition,
		runner: Pool | PoolConnection,
	): Promise<string | undefined> {
		const references = getFieldReference(field);
		return references && field.type === "uuid"
			? getColumnCollation(
					runner,
					this.config.database,
					references.table,
					references.column ?? "id",
				)
			: undefined;
	}

	/**
	 * Disconnect from MySQL
	 */
	async disconnect(): Promise<void> {
		if (this.state === "disconnected") {
			return;
		}

		try {
			if (this.pool) {
				await this.pool.end();
				this.pool = undefined;
			}

			this.state = "disconnected";
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "mysql",
				message: `Failed to disconnect from MySQL: ${message}`,
				operation: "disconnect",
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Check if connected
	 */
	isConnected(): boolean {
		return this.state === "connected" && this.pool !== undefined;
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
	 * @param connection - Optional PoolConnection for transaction support. If provided, query runs on this connection instead of pool.
	 */
	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
		connection?: PoolConnection,
	): Promise<QueryResult<TResult>> {
		validateQueryObject(query);

		const queryRunner = connection ?? this.pool;

		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		// Handle SELECT with populate
		if (
			query.type === "select" &&
			query.populate &&
			Object.keys(query.populate).length > 0
		) {
			return this.executeWithPopulate<TResult>(query, queryRunner!);
		}

		const client = new MySQLClient(queryRunner!, query as QueryObject);

		try {
			// For UPDATE: pre-fetch affected IDs (MySQL has no RETURNING clause)
			// Executor needs rows=[{id}] to build SELECT for returning full records
			let prefetchedIds: readonly TResult[] | undefined;
			if (query.type === "update" && query.where) {
				const escapedTable = escapeIdentifier(query.table);
				const whereResult = this.getTranslator().translateWhere(
					query.where,
					0,
					query.table,
				);
				const idSelectSQL = `SELECT ${escapedTable}.\`id\` FROM ${escapedTable} WHERE ${whereResult.sql}`;
				const [idRows] = await client.execute(
					idSelectSQL,
					whereResult.params as unknown[],
				);
				prefetchedIds = idRows as unknown as readonly TResult[];
			}

			// UPSERT: no RETURNING and insertId is meaningless for mixed batches,
			// so ids are read back by conflict key before and after the write.
			const existingIds =
				query.type === "upsert" && !query.noReturning
					? await this.selectIdsByConflictKey(query, client)
					: undefined;

			// MySQL does not count matching rows that a cascade removed first
			const matchedRows =
				query.type === "delete" && this.cascadesToItself(query.table)
					? await this.countRows(query, client)
					: undefined;

			const mysqlQuery = query as MySQLQueryObject<DatrixEntry>;
			const { sql, params } = this.getTranslator().translate(mysqlQuery);

			const [result] = await client.execute(sql, params as unknown[]);

			let affectedRows = 0;
			let rows: readonly TResult[] = [];

			if (query.type === "upsert") {
				const ids = query.noReturning
					? []
					: await this.selectIdsByConflictKey(query, client);
				const existing = new Set(existingIds);
				const metadata: QueryMetadata = {
					rowCount: ids.length,
					affectedRows: ids.length,
					insertIds: ids.filter((id) => !existing.has(id)),
				};
				return {
					rows: ids.map((id) => ({ id })) as unknown as readonly TResult[],
					metadata,
				};
			} else if (query.type === "insert") {
				const resultHeader = result as ResultSetHeader;
				affectedRows = resultHeader.affectedRows ?? 0;

				if (this.isUuidTable(query.table)) {
					// uuid ids are generated by core and already present in data
					rows = query.data.map(
						(row) =>
							({ id: (row as Record<string, unknown>)["id"] }) as TResult,
					);
				} else {
					// Build id rows from insertId + affectedRows (MySQL auto_increment is sequential)
					const firstId = resultHeader.insertId;
					const idRows: TResult[] = [];
					for (let i = 0; i < affectedRows; i++) {
						idRows.push({ id: firstId + i } as TResult);
					}
					rows = idRows;
				}
			} else if (query.type === "update") {
				const resultHeader = result as ResultSetHeader;
				affectedRows = resultHeader.affectedRows ?? 0;
				rows = prefetchedIds ?? [];
			} else if (query.type === "delete") {
				const resultHeader = result as ResultSetHeader;
				affectedRows = matchedRows ?? resultHeader.affectedRows ?? 0;
				// MySQL has no RETURNING clause. Executor pre-fetches rows via SELECT
				// before DELETE when needed (needsReturnSelect). No extra query needed here.
				rows = [];
			} else if (query.type === "count") {
				const countRows = result as RowDataPacket[];

				if (query.groupBy && query.groupBy.length > 0) {
					// Group fields go through the same TINYINT(1)/JSON/date
					// conversion as any other row — MySQL has no boolean type, so
					// without this an `isActive` group column would still come
					// back as 0/1 instead of false/true.
					const convertedRows = this.convertMySQLTypes(
						countRows as unknown as readonly DatrixEntry[],
						query.table,
					);
					const countMany: GroupCountData[] = convertedRows.map((row) => {
						const { count, ...groupFields } = row as unknown as Record<
							string,
							unknown
						>;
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
					return { rows: [] as unknown as readonly TResult[], metadata };
				}

				const countValue = countRows[0]?.["count"];
				const count =
					typeof countValue === "string"
						? parseInt(countValue, 10)
						: ((countValue as number) ?? 0);

				const metadata: QueryMetadata = {
					rowCount: 0,
					affectedRows: 0,
					count,
				};
				return { rows: [] as unknown as readonly TResult[], metadata };
			} else {
				rows = this.convertMySQLTypes(
					result as unknown as readonly TResult[],
					query.table,
				);
				affectedRows = (result as RowDataPacket[]).length;
			}

			const metadata: QueryMetadata = {
				rowCount: affectedRows,
				affectedRows,
			};

			return { rows, metadata };
		} catch (error) {
			if (error instanceof DatrixAdapterError) {
				throw error;
			}
			throw this.mapMySQLError(error, query);
		}
	}

	/** Whether deleting a record can delete others of the same table */
	private cascadesToItself(tableName: string): boolean {
		const schemas = this._schemas?.getAll() ?? [];
		const reached = new Set([tableName]);
		for (const target of reached) {
			for (const schema of schemas) {
				const cascades = Object.values(schema.fields).some((field) => {
					const reference = getFieldReference(field);
					return (
						reference?.table === target && reference.onDelete === "cascade"
					);
				});
				if (!cascades) continue;
				if (schema.tableName === tableName) return true;
				reached.add(schema.tableName!);
			}
		}
		return false;
	}

	private async countRows<TResult extends DatrixEntry>(
		query: QueryDeleteObject<TResult>,
		client: MySQLClient,
	): Promise<number> {
		const { sql, params } = this.getTranslator().translate({
			type: "count",
			table: query.table,
			...(query.where !== undefined && { where: query.where }),
		} as unknown as MySQLQueryObject<DatrixEntry>);
		const [rows] = await client.execute(sql, params as unknown[]);
		return Number((rows as RowDataPacket[])[0]?.["count"] ?? 0);
	}

	private async selectIdsByConflictKey<TResult extends DatrixEntry>(
		query: QueryUpsertObject<TResult>,
		client: MySQLClient,
	): Promise<IdValue[]> {
		const where = {
			$or: query.data.map((row) => {
				const key: Record<string, unknown> = {};
				for (const column of query.conflictOn) {
					key[column] = (row as Record<string, unknown>)[column];
				}
				return key;
			}),
		} as WhereClause<DatrixEntry>;
		const whereResult = this.getTranslator().translateWhere(
			where,
			0,
			query.table,
		);
		const [idRows] = await client.execute(
			`SELECT \`id\` FROM ${escapeIdentifier(query.table)} WHERE ${whereResult.sql}`,
			whereResult.params as unknown[],
		);
		const uuid = this.isUuidTable(query.table);
		return (idRows as RowDataPacket[]).map((r) =>
			uuid ? String(r["id"]) : Number(r["id"]),
		);
	}

	/**
	 * Execute query with populate
	 */
	private async executeWithPopulate<TResult extends DatrixEntry>(
		query: QuerySelectObject<TResult>,
		queryRunner: Pool | PoolConnection,
	): Promise<QueryResult<TResult>> {
		try {
			const populateQuery: QueryObject = {
				type: "select",
				table: `_populate:${query.table}`,
			} as QueryObject;
			const client = new MySQLClient(queryRunner, populateQuery);
			const populator = new MySQLPopulator(
				client,
				this.getTranslator(),
				this._schemas!,
			);

			const rawRows = await populator.populate<TResult>(query);
			const rows = this.convertMySQLTypes(rawRows, query.table);

			const metadata: QueryMetadata = {
				rowCount: rows.length,
				affectedRows: rows.length,
			};

			return { rows: rows as readonly TResult[], metadata };
		} catch (error) {
			if (error instanceof DatrixAdapterError) {
				throw error;
			}
			throw this.mapMySQLError(error, query);
		}
	}

	/**
	 * Map MySQL errors to standardized DatrixAdapterError
	 */
	private mapMySQLError<TResult extends DatrixEntry = DatrixEntry>(
		error: unknown,
		query?: QueryObject<TResult>,
		sql?: string,
	): DatrixAdapterError {
		if (error instanceof DatrixAdapterError) {
			return error;
		}

		const message = error instanceof Error ? error.message : String(error);
		const mysqlError = error as {
			code?: string;
			errno?: number;
			sqlState?: string;
		};

		// Map specific MySQL error codes to Datrix error codes
		const datrixCode = mysqlCodeToAdapterCode(mysqlError.code);

		return new DatrixAdapterError(`Query execution failed: ${message}`, {
			adapter: "mysql",
			code: datrixCode as AdapterErrorCode,
			operation: "query",
			context: {
				...(query && { query: { type: query.type, table: query.table } }),
				...(sql && { sql }),
				...(mysqlError.errno && { mysqlErrno: mysqlError.errno }),
				...(mysqlError.code && { mysqlCode: mysqlError.code }),
				...(mysqlError.sqlState && { sqlState: mysqlError.sqlState }),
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
		connection?: PoolConnection,
	): Promise<QueryResult<TResult>> {
		const queryRunner = connection ?? this.pool;

		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const rawQuery: QueryObject = {
			type: "select",
			table: "_raw",
		} as QueryObject;
		const client = new MySQLClient(queryRunner!, rawQuery);

		try {
			const [result] = await client.execute(sql, params as unknown[]);

			const isResultSet = Array.isArray(result);
			const rows = isResultSet ? (result as unknown as readonly TResult[]) : [];
			const affectedRows = isResultSet
				? (result as RowDataPacket[]).length
				: ((result as ResultSetHeader).affectedRows ?? 0);

			const metadata: QueryMetadata = {
				rowCount: affectedRows,
				affectedRows,
			};

			return { rows, metadata };
		} catch (error) {
			if (error instanceof DatrixAdapterError) {
				throw error;
			}
			throw this.mapMySQLError(error, undefined, sql);
		}
	}

	/**
	 * Begin transaction
	 */
	async beginTransaction(): Promise<Transaction> {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}

		try {
			const connection = await this.pool!.getConnection();

			try {
				await connection.beginTransaction();
			} catch (error) {
				connection.destroy();
				throw error;
			}

			const transaction = new MySQLTransaction(
				connection,
				this,
				`tx_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
			);

			return transaction;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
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
		connection?: PoolConnection,
		options?: {
			/**
			 * Set to true when called from the importer.
			 * Skips FK constraint creation (added later via ALTER TABLE) and
			 * skips upsertSchemaMeta so the importer can restore _datrix data as-is.
			 */
			isImport?: boolean;
		},
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(
			queryRunner!,
			`createTable:${schema.name}`,
		);

		try {
			const columns: string[] = [];
			const tableConstraints: string[] = [];

			for (const [fieldName, field] of Object.entries(schema.fields)) {
				if (field.type === "relation") continue;
				const columnDef = this.buildColumnDefinition(fieldName, field, {
					collation: options?.isImport
						? undefined
						: await this.getReferenceCollation(field, queryRunner!),
				});
				columns.push(columnDef);

				const references = getFieldReference(field);
				if (!options?.isImport && references) {
					tableConstraints.push(buildForeignKeyClause(fieldName, references));
				}

				const enumCheck = this.buildEnumCheckConstraint(
					schema.tableName!,
					fieldName,
					field,
				);
				if (enumCheck) {
					tableConstraints.push(enumCheck);
				}
			}

			const allDefs = [...columns, ...tableConstraints];
			const tableName = escapeIdentifier(schema.tableName!);
			const sql = `CREATE TABLE ${tableName} (\n  ${allDefs.join(",\n  ")}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=${await this.getCollation()}`;

			await client.execute(sql);

			// Create indexes defined in schema
			if (schema.indexes) {
				for (const index of schema.indexes) {
					await this.createIndex(
						schema.tableName!,
						index,
						schema,
						queryRunner!,
					);
				}
			}

			// Track schema in _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport) {
				if (schema.name !== DATRIX_META_MODEL) {
					const metaExists = await this.tableExists(DATRIX_META_MODEL);
					if (!metaExists) {
						throwMigrationError({
							adapter: "mysql",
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
				adapter: "mysql",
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
		connection?: PoolConnection,
		options?: { isImport?: boolean },
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(queryRunner!, `dropTable:${tableName}`);

		try {
			const escapedTable = escapeIdentifier(tableName);
			await client.execute(`DROP TABLE IF EXISTS ${escapedTable}`);

			// Remove schema from _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport && tableName !== DATRIX_META_MODEL) {
				const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
				const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
				await client.execute(
					`DELETE FROM ${escapedMetaTable} WHERE \`key\` = ?`,
					[metaKey],
				);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mysql",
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
		connection?: PoolConnection,
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(
			queryRunner!,
			`renameTable:${from}->${to}`,
		);

		try {
			const escapedFrom = escapeIdentifier(from);
			const escapedTo = escapeIdentifier(to);
			await client.execute(`RENAME TABLE ${escapedFrom} TO ${escapedTo}`);

			// Update key in _datrix
			if (from !== DATRIX_META_MODEL && to !== DATRIX_META_MODEL) {
				const oldKey = `${DATRIX_META_KEY_PREFIX}${from}`;
				const newKey = `${DATRIX_META_KEY_PREFIX}${to}`;
				const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
				await client.execute(
					`UPDATE ${escapedMetaTable} SET \`key\` = ? WHERE \`key\` = ?`,
					[newKey, oldKey],
				);

				// Sync the stored schema JSONs: the renamed table's own
				// `tableName` plus every FK reference pointing at the old name —
				// otherwise migration diffing sees a phantom rename forever
				const [metaRows] = await client.execute(
					`SELECT \`key\`, \`value\` FROM ${escapedMetaTable} WHERE \`key\` LIKE ?`,
					[`${DATRIX_META_KEY_PREFIX}%`],
				);
				for (const metaRow of metaRows as RowDataPacket[]) {
					const rawValue = metaRow["value"];
					let storedSchema = (
						typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue
					) as SchemaDefinition & { tableName?: string };
					let changed = false;

					if (metaRow["key"] === newKey && storedSchema.tableName !== to) {
						storedSchema.tableName = to;
						changed = true;
						// Names of CHECKs belong to the database: a new table with the
						// old name could not have the same enum field
						for (const [name, field] of Object.entries(storedSchema.fields)) {
							const enumCheck = this.buildEnumCheckConstraint(to, name, field);
							if (!enumCheck) continue;
							await this.dropEnumChecks(to, name, queryRunner!);
							await client.execute(`ALTER TABLE ${escapedTo} ADD ${enumCheck}`);
						}
					}
					if (metaRow["key"] === newKey && storedSchema.indexes) {
						storedSchema = {
							...storedSchema,
							indexes: pinIndexNames(from, storedSchema.indexes),
						};
						changed = true;
					}

					const fields = storedSchema.fields as Record<
						string,
						FieldDefinition & {
							references?: { table: string } & Record<string, unknown>;
						}
					>;
					for (const [name, field] of Object.entries(fields)) {
						if (field.references && field.references.table === from) {
							fields[name] = {
								...field,
								references: { ...field.references, table: to },
							};
							changed = true;
						}
					}

					if (changed) {
						await client.execute(
							`UPDATE ${escapedMetaTable} SET \`value\` = ?, \`updatedAt\` = NOW() WHERE \`key\` = ?`,
							[JSON.stringify(storedSchema), metaRow["key"]],
						);
					}
				}
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mysql",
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
		connection?: PoolConnection,
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(queryRunner!, `alterTable:${tableName}`);

		try {
			const escapedTable = escapeIdentifier(tableName);

			for (const op of operations) {
				const statements: string[] = [];

				switch (op.type) {
					case "addColumn": {
						const columnDef = this.buildColumnDefinition(
							op.column,
							op.definition,
							{
								collation: await this.getReferenceCollation(
									op.definition,
									queryRunner!,
								),
							},
						);
						statements.push(
							`ALTER TABLE ${escapedTable} ADD COLUMN ${columnDef}`,
						);

						const enumCheck = this.buildEnumCheckConstraint(
							tableName,
							op.column,
							op.definition,
						);
						if (enumCheck) {
							statements.push(`ALTER TABLE ${escapedTable} ADD ${enumCheck}`);
						}

						const references = getFieldReference(op.definition);
						if (references) {
							statements.push(
								`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(op.column, references)}`,
							);
						}
						break;
					}

					case "dropColumn": {
						// Drop FK constraints on this column before dropping it
						await this.dropForeignKeys(tableName, op.column, queryRunner!);

						await this.dropEnumChecks(tableName, op.column, queryRunner!);

						const columnName = escapeIdentifier(op.column);
						statements.push(
							`ALTER TABLE ${escapedTable} DROP COLUMN ${columnName}`,
						);
						break;
					}

					case "modifyColumn": {
						// MySQL's MODIFY replaces the ENTIRE column definition, so
						// the full definition (NOT NULL, DEFAULT) must be rebuilt.
						// UNIQUE is excluded: an inline UNIQUE in MODIFY would add a
						// brand-new index every time. Dropped before MODIFY and added
						// after it, because TEXT cannot be indexed.
						const references = getFieldReference(op.newDefinition);
						const stored = await this.readSchemaMeta(tableName, queryRunner!);
						const columnDef = this.buildColumnDefinition(
							op.column,
							op.newDefinition,
							{
								includeUnique: false,
								// MODIFY would also reset the collation to the one of the
								// table. JSON has one on MariaDB, which text must not keep.
								collation:
									(await this.getReferenceCollation(
										op.newDefinition,
										queryRunner!,
									)) ??
									(hasTextRules(stored.fields[op.column])
										? await getColumnCollation(
												queryRunner!,
												this.config.database,
												tableName,
												op.column,
											)
										: undefined),
							},
						);
						const referencesChanged = !isSameReference(
							getFieldReference(stored.fields[op.column]),
							references,
						);
						if (referencesChanged) {
							await this.dropForeignKeys(tableName, op.column, queryRunner!);
						}
						const isUnique = isUniqueColumn(op.newDefinition);
						if (isUniqueColumn(stored.fields[op.column]) && !isUnique) {
							for (const name of await this.findUniqueIndexes(
								stored,
								tableName,
								op.column,
								queryRunner!,
							)) {
								await this.dropPhysicalIndex(
									tableName,
									name,
									op.column,
									client,
								);
							}
						}
						const enumCheck = this.buildEnumCheckConstraint(
							tableName,
							op.column,
							op.newDefinition,
						);
						const checkChanged =
							op.replaceEnumCheck ||
							enumCheck !==
								this.buildEnumCheckConstraint(
									tableName,
									op.column,
									stored.fields[op.column],
								);
						if (checkChanged) {
							await this.dropEnumChecks(tableName, op.column, queryRunner!);
						}
						statements.push(
							`ALTER TABLE ${escapedTable} MODIFY COLUMN ${columnDef}`,
						);
						if (checkChanged && enumCheck) {
							statements.push(`ALTER TABLE ${escapedTable} ADD ${enumCheck}`);
						}
						if (isUnique) {
							statements.push(
								...(await this.buildAddUnique(
									stored,
									tableName,
									op.column,
									queryRunner!,
								)),
							);
						}
						if (referencesChanged && references) {
							statements.push(
								`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(op.column, references)}`,
							);
						}
						break;
					}

					case "renameColumn": {
						const fromColumn = escapeIdentifier(op.from);
						const toColumn = escapeIdentifier(op.to);
						// MySQL does not rename a column that a CHECK refers to
						const { fields } = await this.readSchemaMeta(
							tableName,
							queryRunner!,
						);
						await this.dropEnumChecks(tableName, op.from, queryRunner!);
						statements.push(
							`ALTER TABLE ${escapedTable} RENAME COLUMN ${fromColumn} TO ${toColumn}`,
						);
						const enumCheck = this.buildEnumCheckConstraint(
							tableName,
							op.to,
							fields[op.from],
						);
						if (enumCheck) {
							statements.push(`ALTER TABLE ${escapedTable} ADD ${enumCheck}`);
						}
						break;
					}

					case "setForeignKey": {
						await this.dropForeignKeys(tableName, op.column, queryRunner!);
						statements.push(
							...(await this.buildMatchReference(
								tableName,
								op.column,
								op.references,
								queryRunner!,
							)),
							`ALTER TABLE ${escapedTable} ADD ${buildForeignKeyClause(op.column, op.references)}`,
						);
						break;
					}

					case "setUnique": {
						statements.push(
							...(await this.buildAddUnique(
								await this.readSchemaMeta(tableName, queryRunner!),
								tableName,
								op.column,
								queryRunner!,
							)),
						);
						break;
					}

					case "fillForeignKey": {
						// A join, not a subquery: MySQL refuses to read the updated
						// table in a subquery, which self-relations need
						const col = escapeIdentifier(op.column);
						const refCol = escapeIdentifier(op.references.column ?? "id");
						const value = await buildComparableColumn(
							queryRunner!,
							this.config.database,
							`t.${col}`,
							op.references,
						);
						const onlyFilled = op.includeEmpty
							? ""
							: ` AND t.${col} IS NOT NULL`;
						await client.execute(
							`UPDATE ${escapedTable} t LEFT JOIN ${escapeIdentifier(op.references.table)} r ON r.${refCol} = ${value} SET t.${col} = ? WHERE r.${refCol} IS NULL${onlyFilled}`,
							[op.value],
						);
						break;
					}
				}

				for (const sql of statements) {
					await client.execute(sql);
				}
			}

			// Update schema in _datrix
			if (tableName !== DATRIX_META_MODEL) {
				await this.applyOperationsToMetaSchema(
					tableName,
					operations,
					queryRunner!,
				);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mysql",
				message: `Failed to alter table '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Both sides of a foreign key need the same collation, and the new target
	 * may be a table from another version.
	 */
	private async buildMatchReference(
		tableName: string,
		column: string,
		references: ForeignKeyReference,
		runner: Pool | PoolConnection,
	): Promise<readonly string[]> {
		const { database } = this.config;
		const collation = await getColumnCollation(
			runner,
			database,
			references.table,
			references.column ?? "id",
		);
		const current = await getColumnCollation(
			runner,
			database,
			tableName,
			column,
		);
		if (!collation || !current || collation === current) return [];
		const changes = await buildRecollate(
			runner,
			database,
			tableName,
			[column],
			collation,
		);
		return [`ALTER TABLE ${escapeIdentifier(tableName)} ${changes.join(", ")}`];
	}

	/**
	 * Drop every FOREIGN KEY constraint on a column. Looked up by column:
	 * constraint names differ between CREATE TABLE and import.
	 */
	private async dropForeignKeys(
		tableName: string,
		column: string,
		queryRunner: Pool | PoolConnection,
	): Promise<void> {
		const client = this.createClient(queryRunner, `dropFk:${tableName}`);
		const [rows] = await client.execute(
			`SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
			[this.config.database, tableName, column],
		);
		for (const row of rows as RowDataPacket[]) {
			await client.execute(
				`ALTER TABLE ${escapeIdentifier(tableName)} DROP FOREIGN KEY ${escapeIdentifier(row["name"] as string)}`,
			);
		}
	}

	/**
	 * Unique indexes on exactly this column that belong to the field itself,
	 * not to an entry in the schema's `indexes`.
	 */
	private async findUniqueIndexes(
		schema: SchemaDefinition,
		tableName: string,
		column: string,
		queryRunner: Pool | PoolConnection,
	): Promise<readonly string[]> {
		const client = this.createClient(queryRunner, `findUnique:${tableName}`);
		const [rows] = await client.execute(
			`SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
			 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY'
			 GROUP BY INDEX_NAME
			 HAVING MAX(NON_UNIQUE) = 0 AND COUNT(*) = 1 AND MAX(COLUMN_NAME) = ?`,
			[this.config.database, tableName, column],
		);
		const declared = new Set(
			(schema.indexes ?? []).map((index) =>
				clampGeneratedIdentifier(getIndexName(tableName, index)),
			),
		);
		return (rows as RowDataPacket[])
			.map((row) => row["name"] as string)
			.filter((name) => !declared.has(name));
	}

	/** Without a name MySQL calls the index like the column, as in CREATE TABLE */
	private async buildAddUnique(
		schema: SchemaDefinition,
		tableName: string,
		column: string,
		queryRunner: Pool | PoolConnection,
	): Promise<readonly string[]> {
		const existing = await this.findUniqueIndexes(
			schema,
			tableName,
			column,
			queryRunner,
		);
		return existing.length > 0
			? []
			: [
					`ALTER TABLE ${escapeIdentifier(tableName)} ADD UNIQUE (${escapeIdentifier(column)})`,
				];
	}

	private async dropPhysicalIndex(
		tableName: string,
		indexName: string,
		firstColumn: string,
		client: MySQLClient,
	): Promise<void> {
		const escapedTable = escapeIdentifier(tableName);
		const escapedIndexName = escapeIdentifier(
			clampGeneratedIdentifier(indexName),
		);
		try {
			await client.execute(`DROP INDEX ${escapedIndexName} ON ${escapedTable}`);
		} catch (error) {
			if (!isIndexRequiredByForeignKey(error)) throw error;
			// InnoDB needs an index on every FK column: swap this one for a
			// plain index like the one MySQL creates implicitly
			const backing = escapeIdentifier(
				clampGeneratedIdentifier(`fk_${tableName}_${firstColumn}`),
			);
			await client.execute(
				`ALTER TABLE ${escapedTable} DROP INDEX ${escapedIndexName}, ADD INDEX ${backing} (${escapeIdentifier(firstColumn)})`,
			);
		}
	}

	async findDuplicates(
		tableName: string,
		columns: readonly string[],
		sampleSize: number,
	): Promise<DuplicateSummary> {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}
		return findDuplicates(this.pool!, tableName, columns, sampleSize);
	}

	async findRows(
		tableName: string,
		filter: RowFilter,
		sampleSize: number,
	): Promise<RowSummary> {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}
		return findRows(
			this.pool!,
			this.config.database,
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
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}
		return readRows(this.pool!, tableName, columns, after, limit);
	}

	/**
	 * Add index and record it in `_datrix`
	 */
	async addIndex(
		tableName: string,
		index: IndexDefinition,
		schema?: SchemaDefinition,
		connection?: PoolConnection,
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		if (tableName === DATRIX_META_MODEL) {
			return this.createIndex(tableName, index, schema, queryRunner!);
		}

		await this.createIndex(
			tableName,
			index,
			schema ?? (await this.readSchemaMeta(tableName, queryRunner!)),
			queryRunner!,
		);
		await this.applyOperationsToMetaSchema(
			tableName,
			[{ type: "addMetaIndex", index }],
			queryRunner!,
		);
	}

	/**
	 * Create the physical index
	 */
	private async createIndex(
		tableNameParam: string,
		index: IndexDefinition,
		schema: SchemaDefinition | undefined,
		queryRunner: Pool | PoolConnection,
	): Promise<void> {
		const client = this.createClient(queryRunner, `addIndex:${tableNameParam}`);

		try {
			const tableName = tableNameParam;
			const escapedTable = escapeIdentifier(tableName);
			const indexName = clampGeneratedIdentifier(
				getIndexName(tableName, index),
			);
			const escapedIndexName = escapeIdentifier(indexName);

			const mappedFields = index.fields.map((fieldName) => {
				if (schema) {
					const field = schema.fields[fieldName];
					if (field && field.type === "relation") {
						const relationField = field as { foreignKey?: string };
						return {
							name: relationField.foreignKey || fieldName,
							field: undefined,
						};
					}
					return { name: fieldName, field };
				}
				return { name: fieldName, field: undefined };
			});

			// MySQL forbids indexing a TEXT/BLOB column without a key length —
			// this applies to any index, not just UNIQUE ones. A string field
			// with no explicit maxLength maps to TEXT (see
			// getMySQLTypeWithModifiers), so cap the index at
			// defaultUniqueVarcharLength instead of failing at DDL time.
			const defaultUniqueLength = this.config.defaultUniqueVarcharLength ?? 255;
			const fields = mappedFields
				.map(({ name, field }) => {
					const escaped = escapeIdentifier(name);
					const needsKeyLength =
						field?.type === "string" &&
						!("maxLength" in field && field.maxLength);
					return needsKeyLength
						? `${escaped}(${defaultUniqueLength})`
						: escaped;
				})
				.join(", ");
			const unique = index.unique ? "UNIQUE " : "";
			const using = index.type ? ` USING ${index.type.toUpperCase()}` : "";
			const sql = `CREATE ${unique}INDEX ${escapedIndexName} ON ${escapedTable} (${fields})${using}`;
			await client.execute(sql);
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mysql",
				message: `Failed to add index on table '${tableNameParam}': ${message}`,
				table: tableNameParam,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Drop index and forget it in `_datrix`.
	 *
	 * A missing index is not an error (MySQL drops indexes together with
	 * their last column).
	 */
	async dropIndex(
		tableName: string,
		indexName: string,
		connection?: PoolConnection,
	): Promise<void> {
		const queryRunner = connection ?? this.pool;
		if (!queryRunner) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(queryRunner!, `dropIndex:${tableName}`);

		try {
			const [rows] = await client.execute(
				`SELECT COLUMN_NAME AS columnName FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ? ORDER BY SEQ_IN_INDEX`,
				[this.config.database, tableName, indexName],
			);
			const firstColumn = (rows as RowDataPacket[])[0]?.["columnName"] as
				string | undefined;

			if (firstColumn !== undefined) {
				await this.dropPhysicalIndex(tableName, indexName, firstColumn, client);
			}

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
				adapter: "mysql",
				message: `Failed to drop index '${indexName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Get all table names
	 */
	async getTables(): Promise<readonly string[]> {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}

		const client = this.createClient(this.pool!, "getTables");

		try {
			const [rows] = (await client.execute(
				`SELECT TABLE_NAME as tableName FROM information_schema.tables WHERE table_schema = ? ORDER BY TABLE_NAME`,
				[this.config.database],
			)) as [RowDataPacket[], unknown];

			return rows.map((row) => row["tableName"] as string);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "mysql",
				message: `Failed to get tables: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Tables managed by datrix: internal `_datrix*` tables plus every table
	 * that has a schema entry in the `_datrix` meta table. Export/import must
	 * only touch these — datrix runs as a plugin in shared databases, and
	 * foreign (host application) tables are out of bounds.
	 */
	async getManagedTables(): Promise<readonly string[]> {
		const allTables = await this.getTables();
		const managed = new Set(
			allTables.filter((t) => t.startsWith(DATRIX_META_MODEL)),
		);

		if (allTables.includes(DATRIX_META_MODEL)) {
			const client = this.createClient(this.pool!, "getManagedTables");
			const [rows] = (await client.execute(
				`SELECT \`key\` FROM ${escapeIdentifier(DATRIX_META_MODEL)} WHERE \`key\` LIKE ?`,
				[`${DATRIX_META_KEY_PREFIX}%`],
			)) as [RowDataPacket[], unknown];

			for (const row of rows) {
				const name = (row["key"] as string).slice(
					DATRIX_META_KEY_PREFIX.length,
				);
				if (allTables.includes(name)) {
					managed.add(name);
				}
			}
		}

		return [...managed];
	}

	/**
	 * Get table schema (introspection)
	 */
	async getTableSchema(tableName: string): Promise<SchemaDefinition | null> {
		if (!this.pool) {
			throwNotConnected({ adapter: "mysql" });
		}

		try {
			const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
			const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
			const client = this.createClient(
				this.pool!,
				`getTableSchema:${tableName}`,
			);
			const [rows] = (await client.execute(
				`SELECT \`value\` FROM ${escapedMetaTable} WHERE \`key\` = ?`,
				[metaKey],
			)) as [RowDataPacket[], unknown];

			if (rows.length === 0) {
				return null;
			}

			// mysql2 auto-parses JSON-typed columns — value may already be an object
			const rawValue = rows[0]!["value"];
			return (
				typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue
			) as SchemaDefinition;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "mysql",
				message: `Failed to get table schema for '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Check if table exists
	 */
	async tableExists(tableName: string): Promise<boolean> {
		if (!this.pool) {
			return false;
		}

		try {
			const client = this.createClient(this.pool, `tableExists:${tableName}`);
			const [rows] = (await client.execute(
				`SELECT COUNT(*) as count FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`,
				[this.config.database, tableName],
			)) as [RowDataPacket[], unknown];

			return (rows[0]?.["count"] as number) > 0;
		} catch {
			return false;
		}
	}

	/**
	 * Upsert schema into _datrix metadata table
	 */
	private async upsertSchemaMeta(
		schema: SchemaDefinition,
		queryRunner: Pool | PoolConnection,
	): Promise<void> {
		const client = this.createClient(queryRunner, `upsertMeta:${schema.name}`);
		const metaKey = `${DATRIX_META_KEY_PREFIX}${schema.tableName ?? schema.name}`;
		const metaValue = JSON.stringify(schema);
		const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
		await client.execute(
			`INSERT INTO ${escapedMetaTable} (\`key\`, \`value\`, \`createdAt\`, \`updatedAt\`)
			 VALUES (?, ?, NOW(), NOW())
			 ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`), \`updatedAt\` = NOW()`,
			[metaKey, metaValue],
		);
	}

	/**
	 * Read the stored schema definition for a table from `_datrix`.
	 */
	private async readSchemaMeta(
		tableName: string,
		queryRunner: Pool | PoolConnection,
	): Promise<SchemaDefinition> {
		const client = this.createClient(queryRunner, `readMeta:${tableName}`);
		const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
		const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
		const [rows] = await client.execute(
			`SELECT \`value\` FROM ${escapedMetaTable} WHERE \`key\` = ?`,
			[metaKey],
		);

		if ((rows as RowDataPacket[]).length === 0) {
			throwMigrationError({
				adapter: "mysql",
				message: `Schema meta for table '${tableName}' not found in _datrix`,
				table: tableName,
			});
		}

		// mysql2 auto-parses JSON-typed columns — value may already be an object
		const rawMetaValue = (rows as RowDataPacket[])[0]!["value"];
		return (
			typeof rawMetaValue === "string" ? JSON.parse(rawMetaValue) : rawMetaValue
		) as SchemaDefinition;
	}

	/**
	 * Read schema from _datrix, apply AlterOperations, write back
	 */
	private async applyOperationsToMetaSchema(
		tableName: string,
		operations: readonly AlterOperation[],
		queryRunner: Pool | PoolConnection,
	): Promise<void> {
		const client = this.createClient(queryRunner, `alterMeta:${tableName}`);
		const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
		const escapedMetaTable = escapeIdentifier(DATRIX_META_MODEL);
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
							adapter: "mysql",
							field: op.field,
							table: tableName,
						});
					}
					fields[op.field] = op.definition;
					break;
				case "dropMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "mysql",
							field: op.field,
							table: tableName,
						});
					}
					delete fields[op.field];
					break;
				case "modifyMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "mysql",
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
		await client.execute(
			`UPDATE ${escapedMetaTable} SET \`value\` = ?, \`updatedAt\` = NOW() WHERE \`key\` = ?`,
			[updatedValue, metaKey],
		);
	}

	/**
	 * Create a MySQLClient for schema/migration operations.
	 * Provides debug logging and error mapping for DDL statements.
	 */
	private createClient(
		queryRunner: Pool | PoolConnection,
		operation: string,
	): MySQLClient {
		const ddlQuery: QueryObject = {
			type: "select",
			table: `_ddl:${operation}`,
		} as QueryObject;
		return new MySQLClient(queryRunner, ddlQuery);
	}

	/**
	 * Convert MySQL result types to JS types based on schema.
	 * MySQL returns TINYINT(1) as 1/0 instead of true/false.
	 */
	/**
	 * Whether the table's primary key is a core-generated uuid
	 */
	private isUuidTable(tableName: string): boolean {
		const modelName = this._schemas?.findModelByTableName(tableName);
		const schema = modelName ? this._schemas!.get(modelName) : undefined;
		return schema !== undefined && getSchemaIdKind(schema) === "uuid";
	}

	private convertMySQLTypes<TResult extends DatrixEntry>(
		rows: readonly TResult[],
		tableName: string,
	): readonly TResult[] {
		const modelName = this._schemas!.findModelByTableName(tableName);
		if (!modelName) return rows;

		const schema = this._schemas!.get(modelName);
		if (!schema) return rows;

		// Collect fields that need conversion. The driver parses JSON columns: a
		// string among their values is the stored value.
		const booleanFields: string[] = [];
		const dateFields: string[] = [];
		const numberFields: string[] = [];
		const relationFields: Array<{ name: string; model: string }> = [];
		for (const [fieldName, field] of Object.entries(schema.fields)) {
			if (field.type === "boolean") {
				booleanFields.push(fieldName);
			} else if (field.type === "date") {
				dateFields.push(fieldName);
			} else if (field.type === "number") {
				numberFields.push(fieldName);
			} else if (field.type === "relation") {
				const rel = field as { model?: string };
				if (rel.model) {
					relationFields.push({ name: fieldName, model: rel.model });
				}
			}
		}

		for (const row of rows) {
			for (const field of booleanFields) {
				const value = (row as Record<string, unknown>)[field];
				if (value === 1 || value === 0) {
					(row as Record<string, unknown>)[field] = value === 1;
				}
			}
			// Dates inside JSON_OBJECT/JSON_ARRAYAGG populate results arrive as
			// strings ("2026-01-01 12:00:00.000000", server session time) —
			// convert them back to Date objects per the adapter contract
			for (const field of dateFields) {
				const value = (row as Record<string, unknown>)[field];
				if (typeof value === "string") {
					const parsed = new Date(value);
					if (!isNaN(parsed.getTime())) {
						(row as Record<string, unknown>)[field] = parsed;
					}
				}
			}
			// DECIMAL values serialized through JSON aggregation may come back
			// as strings on some server versions
			for (const field of numberFields) {
				const value = (row as Record<string, unknown>)[field];
				if (typeof value === "string" && value !== "") {
					const parsed = Number(value);
					if (!Number.isNaN(parsed)) {
						(row as Record<string, unknown>)[field] = parsed;
					}
				}
			}
			// Recursively convert populated relations
			for (const rel of relationFields) {
				const value = (row as Record<string, unknown>)[rel.name];
				if (value === null || value === undefined) continue;
				const targetSchema = this._schemas!.get(rel.model);
				if (!targetSchema) continue;
				const targetTable = targetSchema.tableName ?? rel.model.toLowerCase();
				if (Array.isArray(value)) {
					this.convertMySQLTypes(value as DatrixEntry[], targetTable);
				} else if (typeof value === "object") {
					this.convertMySQLTypes([value as DatrixEntry], targetTable);
				}
			}
		}

		return rows;
	}

	async exportData(writer: ExportWriter): Promise<void> {
		await new MySQLExporter(this.pool!, this).export(writer);
	}

	async importData(reader: ImportReader): Promise<void> {
		await new MySQLImporter(this.pool!, this).import(reader);
	}

	/**
	 * Build column definition for CREATE/ALTER TABLE
	 */
	private buildColumnDefinition(
		fieldName: string,
		field: FieldDefinition,
		options?: { includeUnique?: boolean; collation?: string | undefined },
	): string {
		const columnName = escapeIdentifier(fieldName);

		const shouldAutoIncrement = field.type === "number" && field.autoIncrement;

		if (shouldAutoIncrement) {
			return `${columnName} INT AUTO_INCREMENT PRIMARY KEY`;
		}

		// uuid primary key — value is always generated by core before insert
		if (field.type === "uuid" && field.primary) {
			return `${columnName} CHAR(36) PRIMARY KEY`;
		}

		const mysqlType = getMySQLTypeWithModifiers(
			field,
			this.config.defaultUniqueVarcharLength,
		);
		const hasUnique = "unique" in field && field.unique === true;
		// Function defaults cannot be expressed in DDL — core applies them at runtime
		const hasDefault =
			field.default !== undefined && typeof field.default !== "function";

		const nullable = field.required ? " NOT NULL" : "";

		let defaultValue = "";
		if (hasDefault) {
			// JSON and TEXT columns take no literal, but an expression in
			// parentheses (MySQL 8.0.13+, MariaDB 10.2+). A plain string for JSON:
			// MariaDB has no `CAST(... AS JSON)`.
			const isJsonValue =
				(field.type === "json" || field.type === "array") &&
				field.default !== null;
			const literal = escapeValue(
				isJsonValue ? JSON.stringify(field.default) : field.default,
			);
			defaultValue =
				isJsonValue || mysqlType === "TEXT"
					? ` DEFAULT (${literal})`
					: ` DEFAULT ${literal}`;
		}

		const unique =
			(options?.includeUnique ?? true) && hasUnique ? " UNIQUE" : "";

		const collation =
			options?.collation && /CHAR|TEXT/.test(mysqlType)
				? ` ${buildCollationClause(options.collation)}`
				: "";

		return `${columnName} ${mysqlType}${collation}${nullable}${defaultValue}${unique}`;
	}

	/**
	 * Drops the CHECK of an enum column. Found by its condition: the name may
	 * be from before a rename of the table or column.
	 */
	private async dropEnumChecks(
		tableName: string,
		column: string,
		queryRunner: Pool | PoolConnection,
	): Promise<void> {
		const checks = await findEnumChecks(
			queryRunner,
			this.config.database,
			tableName,
		);
		const names = new Set(
			checks
				.filter((check) => check.column === column.toLowerCase())
				.map(({ name }) => name),
		);
		if (names.size === 0) return;
		// MySQL knows DROP CONSTRAINT since 8.0.19, MariaDB has no DROP CHECK
		const { isMariaDB } = await getServer(queryRunner);
		for (const check of names) {
			await queryRunner.query(
				`ALTER TABLE ${escapeIdentifier(tableName)} DROP ${isMariaDB ? "CONSTRAINT" : "CHECK"} ${escapeIdentifier(check)}`,
			);
		}
	}

	/**
	 * Build a CHECK constraint for enum fields (VARCHAR + CHECK instead of
	 * native ENUM — enum value changes then never require a table rebuild).
	 * Returns undefined for non-enum fields.
	 */
	private buildEnumCheckConstraint(
		tableName: string,
		fieldName: string,
		field: FieldDefinition | undefined,
	): string | undefined {
		if (field?.type !== "enum") {
			return undefined;
		}
		const values = (field as { values?: readonly unknown[] }).values;
		if (!values || values.length === 0) {
			return undefined;
		}

		const constraintName = clampGeneratedIdentifier(
			`chk_${tableName}_${fieldName}_enum`,
		);
		const list = values.map((v) => escapeValue(v)).join(", ");
		return `CONSTRAINT ${escapeIdentifier(constraintName)} CHECK (${escapeIdentifier(fieldName)} IN (${list}))`;
	}
}

/**
 * MySQL transaction implementation
 *
 * Delegates query execution to adapter's executeQuery with the transaction's connection.
 * This eliminates code duplication (validate, populate, result parsing, error mapping).
 */
class MySQLTransaction implements Transaction {
	readonly id: string;
	private connection: PoolConnection;
	private adapter: MySQLAdapter;
	private committed = false;
	private rolledBack = false;
	private aborted = false;
	private released = false;
	/**
	 * MySQL DDL statements perform an implicit COMMIT of the open transaction.
	 * Once any SchemaOperations method ran, a later rollback() is only partial
	 * — everything before the last DDL statement is already committed.
	 */
	private ddlExecuted = false;

	constructor(connection: PoolConnection, adapter: MySQLAdapter, id: string) {
		this.connection = connection;
		this.adapter = adapter;
		this.id = id;
	}

	private releaseConnection(discard: boolean): void {
		this.released = true;
		if (discard) this.connection.destroy();
		else this.connection.release();
	}

	/**
	 * Execute query within transaction
	 *
	 * Delegates to adapter.executeQuery with this transaction's connection,
	 * reusing all query logic (validation, populate, result parsing, error mapping).
	 */
	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
	): Promise<QueryResult<TResult>> {
		if (this.committed || this.rolledBack) {
			throwQueryError({
				adapter: "mysql",
				message: "Transaction already completed",
				query: query as QueryObject,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "mysql",
				message:
					"Transaction is aborted, commands ignored until end of transaction block",
				query: query as QueryObject,
			});
		}

		try {
			return await this.adapter.executeQuery<TResult>(query, this.connection);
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
				adapter: "mysql",
				message: "Transaction already completed",
				sql,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "mysql",
				message:
					"Transaction is aborted, commands ignored until end of transaction block",
				sql,
			});
		}

		try {
			return await this.adapter.executeRawQuery<TResult>(
				sql,
				params,
				this.connection,
			);
		} catch (error) {
			this.aborted = true;
			throw error;
		}
	}

	/**
	 * Commit transaction
	 */
	async commit(): Promise<void> {
		if (this.committed) {
			throwTransactionError({
				adapter: "mysql",
				message: "Transaction already committed",
			});
		}

		if (this.rolledBack) {
			throwTransactionError({
				adapter: "mysql",
				message: "Transaction already rolled back",
			});
		}

		if (this.released) {
			throwTransactionError({
				adapter: "mysql",
				message: "Transaction already failed",
			});
		}

		try {
			await this.connection.commit();
			this.committed = true;
		} catch (error) {
			this.aborted = true;
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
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
				adapter: "mysql",
				message: "Transaction already committed",
			});
		}

		if (this.rolledBack) {
			throwTransactionError({
				adapter: "mysql",
				message: "Transaction already rolled back",
			});
		}

		// The server rolls back when a failed commit closes the connection
		if (this.released) return;

		try {
			await this.connection.rollback();
			this.rolledBack = true;
		} catch (error) {
			this.aborted = true;
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
				message: `Failed to rollback transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		} finally {
			this.releaseConnection(!this.rolledBack);
		}

		// Honest failure semantics: the ROLLBACK itself succeeded, but DDL
		// statements in this transaction were already implicitly committed by
		// MySQL — the caller must know the rollback is partial
		if (this.ddlExecuted) {
			throwTransactionError({
				adapter: "mysql",
				message:
					"Rollback is partial: DDL statements executed in this transaction were implicitly committed by MySQL and cannot be rolled back. The database may be left half-migrated.",
			});
		}
	}

	/**
	 * Create savepoint
	 */
	async savepoint(name: string): Promise<void> {
		try {
			const escapedName = escapeIdentifier(name);
			// query(), not execute(): SAVEPOINT is not allowed in MySQL's
			// prepared-statement protocol (ER_UNSUPPORTED_PS)
			await this.connection.query(`SAVEPOINT ${escapedName}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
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
			const escapedName = escapeIdentifier(name);
			await this.connection.query(`ROLLBACK TO SAVEPOINT ${escapedName}`);
			this.aborted = false;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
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
			const escapedName = escapeIdentifier(name);
			await this.connection.query(`RELEASE SAVEPOINT ${escapedName}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mysql",
				message: `Failed to release savepoint '${name}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async createTable(schema: SchemaDefinition): Promise<void> {
		this.ddlExecuted = true;
		return this.adapter.createTable(schema, this.connection);
	}

	async dropTable(tableName: string): Promise<void> {
		this.ddlExecuted = true;
		return this.adapter.dropTable(tableName, this.connection);
	}

	async renameTable(from: string, to: string): Promise<void> {
		this.ddlExecuted = true;
		return this.adapter.renameTable(from, to, this.connection);
	}

	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
	): Promise<void> {
		this.ddlExecuted = true;
		await this.adapter.alterTable(tableName, operations, this.connection);
		// The implicit commit ended the transaction: without a new one, every
		// following write would be committed on its own
		await this.connection.beginTransaction();
	}

	async addIndex(tableName: string, index: IndexDefinition): Promise<void> {
		this.ddlExecuted = true;
		const registry = this.adapter.getSchemaRegistry();
		const modelName = registry.findModelByTableName(tableName);
		const schema = modelName ? registry.get(modelName) : undefined;
		return this.adapter.addIndex(tableName, index, schema, this.connection);
	}

	async dropIndex(tableName: string, indexName: string): Promise<void> {
		this.ddlExecuted = true;
		return this.adapter.dropIndex(tableName, indexName, this.connection);
	}
}

/**
 * Create MySQL adapter
 */
export function createMySQLAdapter(config: MySQLConfig): MySQLAdapter {
	return new MySQLAdapter(config);
}
