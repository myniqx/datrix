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
	ForeignKeyReference,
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
	/**
	 * For a `delete`: the number of records that matched `where`, including those
	 * a cascade of the same statement removed first. Records that only a cascade
	 * removed are not counted.
	 */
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
			/**
			 * Create the constraint for the values of an enum again, although
			 * `_datrix` records no change: the real one is outdated.
			 */
			readonly replaceEnumCheck?: true;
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
	| { readonly type: "dropMetaIndex"; readonly indexName: string }
	/**
	 * Make the column's FOREIGN KEY constraint match `references`, replacing
	 * any existing one. No-op on databases without native foreign keys.
	 */
	| {
			readonly type: "setForeignKey";
			readonly column: string;
			readonly references: ForeignKeyReference;
	  }
	/**
	 * Write `value` into every row whose foreign key points at a missing
	 * record, plus the NULL ones with `includeEmpty`. Must run while the column
	 * has no constraint. Also needed without native foreign keys.
	 */
	| {
			readonly type: "fillForeignKey";
			readonly column: string;
			readonly references: ForeignKeyReference;
			readonly value: IdValue | null;
			readonly includeEmpty: boolean;
	  }
	/**
	 * Create the unique constraint of a field `_datrix` records as `unique`,
	 * unless it exists. No-op on adapters that check uniqueness themselves.
	 */
	| { readonly type: "setUnique"; readonly column: string };

/**
 * Connection state
 */
export type ConnectionState =
	"disconnected" | "connecting" | "connected" | "error";

/**
 * Index as it physically exists in the database
 */
export interface PhysicalIndex {
	readonly name: string;
	readonly fields: readonly string[];
	readonly unique: boolean;
	/**
	 * Columns in which rows without a value count as equal, so that only one of
	 * them fits. Absent when no column does, as in SQL.
	 */
	readonly emptyAsValue?: readonly string[];
	/**
	 * The id follows the columns in `fields`, for sorting. Not a part of `fields`
	 * because the schema need not name it.
	 */
	readonly endsWithId?: true;
	/** The id should follow the columns, but does not: made by an older version */
	readonly lacksId?: true;
	/**
	 * Columns in which rows without a value are placed first, where the index can
	 * choose that. It serves `orderBy` only if these are the optional columns.
	 */
	readonly emptyFirst?: readonly string[];
}

/**
 * Foreign key constraint as it physically exists in the database.
 * An absent action means the database default (NO ACTION).
 */
export interface PhysicalForeignKey {
	readonly name: string;
	readonly column: string;
	readonly references: {
		readonly table: string;
		readonly column: string;
		readonly onDelete?: string | undefined;
		readonly onUpdate?: string | undefined;
	};
}

/**
 * Selects rows by the state of a column
 */
export type RowFilter =
	| { readonly kind: "all" }
	| { readonly kind: "id"; readonly id: IdValue }
	| { readonly kind: "null"; readonly column: string }
	| { readonly kind: "notNull"; readonly column: string }
	/** The foreign key points at a missing record */
	| {
			readonly kind: "orphan";
			readonly column: string;
			readonly references: ForeignKeyReference;
	  };

/**
 * Number of matching rows and a few of their ids
 */
export interface RowSummary {
	readonly count: number;
	readonly sampleIds: readonly IdValue[];
}

/**
 * Values (or combinations of values) that occur in more than one row
 */
export interface DuplicateSummary {
	/** Number of such values */
	readonly count: number;
	readonly samples: readonly {
		/** One value per column */
		readonly values: readonly unknown[];
		readonly rows: RowSummary;
	}[];
}

/** Tables created by an older version, which compare text differently */
export interface OutdatedTextComparison {
	/** Linked by foreign keys, so they can only be converted together */
	readonly tables: readonly string[];
	/** Names of the rules in the database */
	readonly from: string;
	readonly to: string;
	/** Tables Datrix does not manage that prevent the conversion */
	readonly blockedBy: readonly string[];
}

/**
 * For databases where every table has its own rules for whether two texts are
 * equal.
 */
export interface TextComparisonInspector {
	/** Read-only, and never looks at the rows */
	findOutdated(): Promise<readonly OutdatedTextComparison[]>;
	/** Converts the table and all tables that have to go with it */
	convert(tableName: string): Promise<void>;
}

/**
 * Reads the real database structure, as opposed to `getTableSchema`, which
 * returns what `_datrix` recorded. Used by `datrix doctor`, and by
 * `datrix migrate` to tell whether unique fields and indexes are enforced.
 */
export interface StructureInspector {
	/**
	 * Plain column indexes of a table. Primary keys and partial/expression
	 * indexes are excluded.
	 */
	getIndexes(tableName: string): Promise<readonly PhysicalIndex[]>;

	/**
	 * Same as `getIndexes`, for several tables with as few queries as possible.
	 * Absent when indexes of older versions serve `orderBy` as well as new ones.
	 */
	getSortIndexes?(
		tableNames: readonly string[],
	): Promise<ReadonlyMap<string, readonly PhysicalIndex[]>>;

	/** Column names of a table. Absent when the storage has no fixed columns */
	getColumns?(tableName: string): Promise<readonly string[]>;

	/**
	 * Names of the columns that accept NULL. Absent when the database has no
	 * NOT NULL constraints; all columns are checked then.
	 */
	getNullableColumns?(tableName: string): Promise<readonly string[]>;

	/**
	 * Values the database accepts in enum columns, by column. A column without
	 * a constraint is left out. Absent when the database has no constraints.
	 */
	getEnumChecks?(
		tableName: string,
	): Promise<ReadonlyMap<string, readonly string[]>>;

	/** Absent when all tables compare text in the same way */
	readonly textComparison?: TextComparisonInspector;

	/** Absent when the database has no native foreign keys */
	readonly foreignKeys?: {
		list(tableName: string): Promise<readonly PhysicalForeignKey[]>;
	};
}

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
	 *   changes, `addMetaIndex` / `dropMetaIndex` / `setForeignKey` are handled
	 * - 3: `unique` fields are enforced by every operation that adds, changes,
	 *   renames or drops a column, `setUnique` and `fillForeignKey` are handled
	 *   on every database, `findDuplicates()`, `findRows()` and `readRows()` exist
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
	/** Absent when the storage has no physical indexes or constraints */
	readonly inspector?: StructureInspector;
	/**
	 * Find rows a unique constraint on `columns` would reject. As in SQL, rows
	 * where one of the columns has no value are never duplicates.
	 *
	 * Required from migration level 3 on.
	 *
	 * @param sampleSize - Values to return, and ids per value
	 */
	findDuplicates?(
		tableName: string,
		columns: readonly string[],
		sampleSize: number,
	): Promise<DuplicateSummary>;
	/**
	 * Find rows by the state of one column, e.g. foreign keys that point at a
	 * missing record.
	 *
	 * Required from migration level 3 on.
	 *
	 * @param sampleSize - Ids to return, lowest first
	 */
	findRows?(
		tableName: string,
		filter: RowFilter,
		sampleSize: number,
	): Promise<RowSummary>;
	/**
	 * Read columns as they are stored. Queries convert values to the types in
	 * the config, which the columns do not have yet before a migration.
	 *
	 * Required from migration level 3 on.
	 *
	 * @param after - Return rows with a higher id only
	 * @returns Rows with `id` and the columns, ordered by id
	 */
	readRows?(
		tableName: string,
		columns: readonly string[],
		after: IdValue | undefined,
		limit: number,
	): Promise<readonly Readonly<Record<string, unknown>>[]>;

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
