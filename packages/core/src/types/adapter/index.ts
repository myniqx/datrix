/**
 * Database Adapter Interface
 *
 * This file defines the standard interface that ALL database adapters must implement.
 * Adapters provide database-specific implementations for PostgreSQL, MySQL, MongoDB, etc.
 *
 * Error handling: All methods throw DatrixAdapterError on failure instead of returning Result.
 */

import { QueryObject, WhereClause } from "../core/query-builder";
import {
	FieldDefinition,
	DatrixEntry,
	IndexDefinition,
	ISchemaRegistry,
	SchemaDefinition,
} from "../core/schema";
import { DatrixAdapterError } from "../errors/adapter";
import type { IdValue } from "../core/entry";

/**
 * Export data metadata
 */
export interface ExportMeta {
	readonly version: number;
	readonly exportedAt: string;
}

/**
 * Writer interface for export operations.
 *
 * Adapter calls these methods to stream export data.
 * CLI provides the concrete implementation (zip, file, memory, etc.)
 */
export interface ExportWriter {
	writeMeta(meta: ExportMeta): Promise<void>;
	writeSchema(schema: SchemaDefinition): Promise<void>;
	writeChunk(tableName: string, rows: Record<string, unknown>[]): Promise<void>;
	finalize(): Promise<void>;
}

/**
 * Reader interface for import operations.
 *
 * Adapter calls these methods to stream import data.
 * CLI provides the concrete implementation (zip, file, memory, etc.)
 */
export interface ImportReader {
	readMeta(): Promise<ExportMeta>;
	readSchemas(): AsyncIterable<SchemaDefinition>;
	getTables(): Promise<readonly string[]>;
	readChunks(tableName: string): AsyncIterable<Record<string, unknown>[]>;
}

export { DatrixAdapterError };

/**
 * One entry of a grouped COUNT result — the group's field values plus a
 * `count` of matching records.
 */
export type GroupCountData = Record<string, unknown> & { count: number };

/**
 * Query result metadata
 */
export interface QueryMetadata {
	readonly rowCount?: number;
	readonly affectedRows?: number;
	readonly insertIds?: readonly IdValue[];
	readonly count?: number;
	/**
	 * Grouped count results — set instead of `count` when the COUNT query
	 * has `groupBy`. One entry per distinct group.
	 */
	readonly countMany?: readonly GroupCountData[];
}

/**
 * Query result
 */
export interface QueryResult<T = unknown> {
	readonly rows: readonly T[];
	readonly metadata: QueryMetadata;
}

/**
 * Common query execution interface shared by DatabaseAdapter and Transaction.
 */
export interface QueryRunner {
	executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
	): Promise<QueryResult<TResult>>;

	executeRawQuery<TResult extends DatrixEntry>(
		sql: string,
		params: readonly unknown[],
	): Promise<QueryResult<TResult>>;
}

/**
 * Schema operations interface - shared by DatabaseAdapter and Transaction.
 * Migrations should use Transaction for atomic DDL operations.
 */
export interface SchemaOperations {
	createTable(schema: SchemaDefinition): Promise<void>;
	dropTable(tableName: string): Promise<void>;
	renameTable(from: string, to: string): Promise<void>;
	alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
	): Promise<void>;
	addIndex(tableName: string, index: IndexDefinition): Promise<void>;
	dropIndex(tableName: string, indexName: string): Promise<void>;
}

/**
 * Transaction interface
 *
 * Extends both QueryRunner and SchemaOperations to support:
 * - Query execution within transaction
 * - Schema modifications within transaction (for atomic migrations)
 */
export interface Transaction extends QueryRunner, SchemaOperations {
	readonly id: string;

	commit(): Promise<void>;
	rollback(): Promise<void>;

	// Savepoints
	savepoint(name: string): Promise<void>;
	rollbackTo(name: string): Promise<void>;
	release(name: string): Promise<void>;
}

/**
 * Alter table operations
 */
export type AlterOperation =
	| {
			readonly type: "addColumn";
			readonly column: string;
			readonly definition: FieldDefinition;
	  }
	| { readonly type: "dropColumn"; readonly column: string }
	| {
			readonly type: "modifyColumn";
			readonly column: string;
			readonly newDefinition: FieldDefinition;
	  }
	| {
			readonly type: "renameColumn";
			readonly from: string;
			readonly to: string;
	  }
	| {
			readonly type: "addMetaField";
			readonly field: string;
			readonly definition: FieldDefinition;
	  }
	| { readonly type: "dropMetaField"; readonly field: string }
	| {
			readonly type: "modifyMetaField";
			readonly field: string;
			readonly newDefinition: FieldDefinition;
	  }
	/** Record an index in `_datrix` only — the physical index is untouched */
	| { readonly type: "addMetaIndex"; readonly index: IndexDefinition }
	/** Forget an index in `_datrix` only — the physical index is untouched */
	| { readonly type: "dropMetaIndex"; readonly indexName: string };

/**
 * Connection state
 */
export type ConnectionState =
	"disconnected" | "connecting" | "connected" | "error";

/**
 * Database adapter interface
 *
 * ALL database adapters MUST implement this interface.
 * Extends QueryRunner for query execution and SchemaOperations for DDL.
 *
 * Note: For migrations, prefer using Transaction (from beginTransaction())
 * to ensure atomic DDL operations where supported by the database.
 */
export interface DatabaseAdapter<TConfig = object>
	extends QueryRunner, SchemaOperations {
	// Metadata
	readonly name: string;
	readonly config: TConfig;
	/**
	 * Which migration contract the adapter implements. Core refuses to migrate
	 * with an adapter below `REQUIRED_MIGRATION_LEVEL`; queries still work.
	 *
	 * - absent: up to 0.3.1
	 * - 2: index changes are recorded in `_datrix`, foreign keys follow column
	 *   changes
	 */
	readonly migrationLevel?: number;

	// Connection management
	connect(schemas: ISchemaRegistry): Promise<void>;
	disconnect(): Promise<void>;
	isConnected(): boolean;
	getConnectionState(): ConnectionState;

	// Transaction support
	beginTransaction(): Promise<Transaction>;

	// Introspection
	getTables(): Promise<readonly string[]>;
	getTableSchema(tableName: string): Promise<SchemaDefinition | null>;
	tableExists(tableName: string): Promise<boolean>;

	// Export / Import
	exportData(writer: ExportWriter): Promise<void>;
	importData(reader: ImportReader): Promise<void>;
}

/**
 * Type guard for DatabaseAdapter
 */
export function isDatabaseAdapter(
	value: unknown,
): value is DatabaseAdapter<unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		"name" in value &&
		"config" in value &&
		"connect" in value &&
		"disconnect" in value &&
		"executeQuery" in value &&
		"exportData" in value &&
		"importData" in value &&
		typeof (value as DatabaseAdapter).connect === "function" &&
		typeof (value as DatabaseAdapter).disconnect === "function" &&
		typeof (value as DatabaseAdapter).executeQuery === "function" &&
		typeof (value as DatabaseAdapter).exportData === "function" &&
		typeof (value as DatabaseAdapter).importData === "function"
	);
}

/**
 * SQL parameter placeholder style
 */
export type ParameterStyle =
	| "numbered" // PostgreSQL: $1, $2, $3
	| "question" // MySQL: ?, ?, ?
	| "named"; // Named: :param1, :param2

/**
 * SQL dialect
 */
export type SqlDialect = "postgres" | "mysql" | "sqlite";

/**
 * Query translator interface
 */
export interface QueryTranslator<T extends DatrixEntry = DatrixEntry> {
	translate(query: QueryObject<T>): {
		readonly sql: string;
		readonly params: readonly unknown[];
	};

	translateWhere(
		where: WhereClause<T>,
		startIndex: number,
	): {
		readonly sql: string;
		readonly params: readonly unknown[];
	};

	escapeIdentifier(identifier: string): string;
	escapeValue(value: unknown): string;
	getParameterPlaceholder(index: number): string;
}
