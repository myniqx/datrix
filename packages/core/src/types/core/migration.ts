/**
 * Migration System Type Definitions (~200 LOC)
 *
 * Types for database schema migrations, diffing, and history tracking.
 */

import { AlterOperation, QueryRunner, SchemaOperations } from "../adapter";

import { FieldDefinition, IndexDefinition, SchemaDefinition } from "./schema";

/**
 * Migration status
 */
export type MigrationStatus = "pending" | "running" | "completed" | "failed";

/**
 * Migration metadata
 */
export interface MigrationMetadata {
	readonly name: string;
	readonly version: string;
	readonly timestamp: number;
	readonly description?: string;
	readonly author?: string;
}

/**
 * Migration context for execution
 */
export interface MigrationContext {
	readonly version: string;
	readonly dryRun?: boolean;
}

/**
 * Migration operation types
 */
export type MigrationOperationType =
	| "createTable"
	| "dropTable"
	| "alterTable"
	| "createIndex"
	| "dropIndex"
	| "renameTable"
	| "raw"
	| "dataTransfer";

/**
 * Base migration operation
 */
export interface BaseMigrationOperation {
	readonly type: MigrationOperationType;
}

/**
 * Create table operation
 */
export interface CreateTableOperation extends BaseMigrationOperation {
	readonly type: "createTable";
	readonly schema: SchemaDefinition;
}

/**
 * Drop table operation
 */
export interface DropTableOperation extends BaseMigrationOperation {
	readonly type: "dropTable";
	readonly tableName: string;
}

/**
 * Alter table operation
 */
export interface AlterTableOperation extends BaseMigrationOperation {
	readonly type: "alterTable";
	readonly tableName: string;
	readonly operations: readonly AlterOperation[];
}

/**
 * Create index operation
 */
export interface CreateIndexOperation extends BaseMigrationOperation {
	readonly type: "createIndex";
	readonly tableName: string;
	readonly index: IndexDefinition;
}

/**
 * Drop index operation
 */
export interface DropIndexOperation extends BaseMigrationOperation {
	readonly type: "dropIndex";
	readonly tableName: string;
	readonly indexName: string;
}

/**
 * Rename table operation
 */
export interface RenameTableOperation extends BaseMigrationOperation {
	readonly type: "renameTable";
	readonly from: string;
	readonly to: string;
}

/**
 * Raw SQL operation (for custom migrations)
 */
export interface RawSQLOperation extends BaseMigrationOperation {
	readonly type: "raw";
	readonly sql: string;
	readonly params?: readonly unknown[];
}

/**
 * Data transfer operation — runs a callback with the transaction runner.
 * Used for migrating data between tables (e.g. FK → junction, junction → FK).
 */
export interface DataTransferOperation extends BaseMigrationOperation {
	readonly type: "dataTransfer";
	readonly description: string;
	/** Set if one value is written into the rows without one */
	readonly fill?: {
		readonly table: string;
		readonly column: string;
		/** Masked for `sensitive` fields */
		readonly value: unknown;
	};
	readonly execute: (runner: QueryRunner & SchemaOperations) => Promise<void>;
}

/**
 * Union of all migration operations
 */
export type MigrationOperation =
	| CreateTableOperation
	| DropTableOperation
	| AlterTableOperation
	| CreateIndexOperation
	| DropIndexOperation
	| RenameTableOperation
	| RawSQLOperation
	| DataTransferOperation;

/**
 * Migration definition
 */
export interface Migration {
	readonly metadata: MigrationMetadata;
	readonly operations: readonly MigrationOperation[];
}

/**
 * Schema difference types
 */
export type SchemaDiffType =
	| "tableAdded"
	| "tableRemoved"
	| "tableRenamed"
	| "fieldAdded"
	| "fieldRemoved"
	| "fieldModified"
	| "fieldRenamed"
	| "indexAdded"
	| "indexRemoved";

/**
 * Base schema difference
 */
export interface BaseSchemaDiff {
	readonly type: SchemaDiffType;
}

/**
 * Table added difference
 */
export interface TableAddedDiff extends BaseSchemaDiff {
	readonly type: "tableAdded";
	readonly schema: SchemaDefinition;
}

/**
 * Table removed difference
 */
export interface TableRemovedDiff extends BaseSchemaDiff {
	readonly type: "tableRemoved";
	readonly tableName: string;
	/** Recorded schema, absent for tables unknown to `_datrix` */
	readonly schema?: SchemaDefinition;
}

/**
 * Table renamed difference
 */
export interface TableRenamedDiff extends BaseSchemaDiff {
	readonly type: "tableRenamed";
	readonly from: string;
	readonly to: string;
}

/**
 * Field added difference
 */
export interface FieldAddedDiff extends BaseSchemaDiff {
	readonly type: "fieldAdded";
	readonly tableName: string;
	readonly fieldName: string;
	readonly definition: FieldDefinition;
}

/**
 * Field removed difference
 */
export interface FieldRemovedDiff extends BaseSchemaDiff {
	readonly type: "fieldRemoved";
	readonly tableName: string;
	readonly fieldName: string;
	readonly definition: FieldDefinition;
}

/**
 * Field modified difference
 */
export interface FieldModifiedDiff extends BaseSchemaDiff {
	readonly type: "fieldModified";
	readonly tableName: string;
	readonly fieldName: string;
	readonly oldDefinition: FieldDefinition;
	readonly newDefinition: FieldDefinition;
}

/**
 * Field renamed difference
 */
export interface FieldRenamedDiff extends BaseSchemaDiff {
	readonly type: "fieldRenamed";
	readonly tableName: string;
	readonly from: string;
	readonly to: string;
}

/**
 * Index added difference
 */
export interface IndexAddedDiff extends BaseSchemaDiff {
	readonly type: "indexAdded";
	readonly tableName: string;
	readonly index: IndexDefinition;
}

/**
 * Index removed difference
 */
export interface IndexRemovedDiff extends BaseSchemaDiff {
	readonly type: "indexRemoved";
	readonly tableName: string;
	readonly indexName: string;
}

/**
 * Union of all schema differences
 */
export type SchemaDiff =
	| TableAddedDiff
	| TableRemovedDiff
	| TableRenamedDiff
	| FieldAddedDiff
	| FieldRemovedDiff
	| FieldModifiedDiff
	| FieldRenamedDiff
	| IndexAddedDiff
	| IndexRemovedDiff;

/**
 * Schema comparison result
 */
export interface SchemaComparison {
	readonly differences: readonly SchemaDiff[];
	readonly hasChanges: boolean;
}

/**
 * Migration history record (stored in database)
 */
export interface MigrationHistoryRecord {
	readonly id: number;
	readonly name: string;
	readonly version: string;
	readonly appliedAt: Date;
	readonly executionTime: number; // milliseconds
	readonly status: MigrationStatus;
	readonly checksum?: string;
	readonly error?: string;
}

/**
 * Migration execution result
 */
export interface MigrationExecutionResult {
	readonly migration: Migration;
	readonly status: MigrationStatus;
	readonly executionTime: number;
	readonly error?: Error;
	readonly warnings?: readonly string[];
	/** What happened to each operation, in the order they run. */
	readonly operations?: readonly OperationResult[];
}

/**
 * - `completed`: applied, also when a later operation failed
 * - `rolled_back`: applied and undone
 * - `uncertain`: applied, but undoing it was incomplete. MySQL commits
 *   structure changes right away, so these usually remain.
 * - `not_run`: a failure came first
 */
export type OperationStatus =
	"completed" | "failed" | "rolled_back" | "uncertain" | "not_run";

export interface OperationResult {
	readonly operation: MigrationOperation;
	readonly status: OperationStatus;
	/** Only for `failed` */
	readonly error?: string;
}

/**
 * Migration plan (list of migrations to execute)
 */
export interface MigrationFilePlan {
	readonly migrations: readonly Migration[];
	readonly target?: string; // Target version (undefined = latest)
}

/**
 * Migration error
 */
export class MigrationSystemError extends Error {
	constructor(
		message: string,
		public readonly code:
			| "MIGRATION_ERROR"
			| "DIFF_ERROR"
			| "GENERATION_ERROR"
			| "VALIDATION_ERROR",
		public readonly details?: unknown,
	) {
		super(message);
		this.name = "MigrationSystemError";
	}
}

/**
 * A migration that stopped halfway. `result.operations` tells what was applied.
 */
export class MigrationFailedError extends MigrationSystemError {
	constructor(
		message: string,
		public readonly result: MigrationExecutionResult,
	) {
		super(message, "MIGRATION_ERROR", result.error);
		this.name = "MigrationFailedError";
	}
}

/**
 * Schema differ interface
 */
export interface SchemaDiffer {
	/**
	 * Compare two schemas and return differences
	 */
	compare(
		oldSchema: Record<string, SchemaDefinition>,
		newSchema: Record<string, SchemaDefinition>,
	): SchemaComparison;

	/**
	 * Detect field type changes
	 */
	isFieldModified(
		oldField: FieldDefinition,
		newField: FieldDefinition,
	): boolean;
}

/**
 * Migration generator interface
 */
export interface MigrationGenerator {
	/**
	 * Generate migration from schema differences
	 */
	generate(
		differences: readonly SchemaDiff[],
		metadata: Omit<MigrationMetadata, "timestamp">,
	): Migration;

	/**
	 * Generate migration operations from differences
	 */
	generateOperations(
		differences: readonly SchemaDiff[],
	): readonly MigrationOperation[];

	/**
	 * Generate TypeScript migration file content
	 */
	generateFile(migration: Migration): string;
}

/**
 * Migration runner interface
 */
export interface MigrationRunner {
	/**
	 * Get pending migrations
	 */
	getPending(): Promise<readonly Migration[]>;

	/**
	 * Get applied migrations
	 */
	getApplied(): Promise<readonly MigrationHistoryRecord[]>;

	/**
	 * Run pending migrations
	 */
	runPending(options?: {
		readonly target?: string;
		readonly dryRun?: boolean;
	}): Promise<readonly MigrationExecutionResult[]>;

	/**
	 * Run specific migration
	 */
	runOne(migration: Migration): Promise<MigrationExecutionResult>;

	/**
	 * Get migration plan
	 */
	getPlan(options?: { readonly target?: string }): MigrationFilePlan;
}

/**
 * Migration history manager interface
 */
export interface MigrationHistory {
	/**
	 * Initialize migrations table
	 */
	initialize(): Promise<void>;

	/**
	 * Record migration execution
	 */
	record(
		migration: Migration,
		executionTime: number,
		status: MigrationStatus,
		error?: Error,
	): Promise<void>;

	/**
	 * Get all migration records
	 */
	getAll(): Promise<readonly MigrationHistoryRecord[]>;

	/**
	 * Get last applied migration
	 */
	getLast(): Promise<MigrationHistoryRecord | undefined>;

	/**
	 * Check if migration was applied
	 */
	isApplied(version: string): Promise<boolean>;

	/**
	 * Calculate migration checksum
	 */
	calculateChecksum(migration: Migration): string;

	/**
	 * Verify migration integrity
	 */
	verifyChecksum(migration: Migration, record: MigrationHistoryRecord): boolean;
}
