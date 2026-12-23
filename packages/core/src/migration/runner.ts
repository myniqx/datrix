/**
 * Migration Runner Implementation
 *
 * Executes migrations and manages migration plans.
 */

import type {
	MigrationRunner,
	Migration,
	MigrationHistory,
	MigrationHistoryRecord,
	MigrationExecutionResult,
	MigrationOperation,
	MigrationFilePlan,
	OperationResult,
	OperationStatus,
} from "../types/core/migration";
import { MigrationSystemError } from "../types/core/migration";
import { DatabaseAdapter, Transaction } from "../types/adapter";

type DropTable = Extract<MigrationOperation, { type: "dropTable" }>;

const toError = (error: unknown): Error =>
	error instanceof Error ? error : new Error(String(error));

/**
 * Migration runner implementation
 */
export class ForgeMigrationRunner implements MigrationRunner {
	private readonly adapter: DatabaseAdapter;
	private readonly history: MigrationHistory;
	private readonly migrations: readonly Migration[];

	constructor(
		adapter: DatabaseAdapter,
		history: MigrationHistory,
		migrations: readonly Migration[],
	) {
		this.adapter = adapter;
		this.history = history;
		this.migrations = migrations;
	}

	/**
	 * Get pending migrations
	 */
	async getPending(): Promise<readonly Migration[]> {
		try {
			// Initialize history table
			await this.history.initialize();

			// Get applied migrations
			const appliedResult = await this.history.getAll();

			const appliedVersions = new Set(
				appliedResult
					.filter((record) => record.status === "completed")
					.map((record) => record.version),
			);

			// Filter pending migrations
			const pending = this.migrations.filter(
				(migration) => !appliedVersions.has(migration.metadata.version),
			);

			return pending;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new MigrationSystemError(
				`Failed to get pending migrations: ${message}`,
				"MIGRATION_ERROR",
				error,
			);
		}
	}

	/**
	 * Get applied migrations
	 */
	async getApplied(): Promise<readonly MigrationHistoryRecord[]> {
		await this.history.initialize();
		return await this.history.getAll();
	}

	/**
	 * Run pending migrations
	 */
	async runPending(options?: {
		readonly target?: string;
		readonly dryRun?: boolean;
	}): Promise<readonly MigrationExecutionResult[]> {
		try {
			let migrationsToRun = await this.getPending();

			// Filter by target version if specified
			if (options?.target) {
				const targetIndex = migrationsToRun.findIndex(
					(m) => m.metadata.version === options.target,
				);

				if (targetIndex === -1) {
					throw new MigrationSystemError(
						`Target version ${options.target} not found`,
						"MIGRATION_ERROR",
					);
				}

				migrationsToRun = migrationsToRun.slice(0, targetIndex + 1);
			}

			// Handle dry run - simulate migrations without executing
			if (options?.dryRun) {
				const simulatedResults: MigrationExecutionResult[] =
					migrationsToRun.map((migration): MigrationExecutionResult => ({
						migration,
						status: "pending",
						executionTime: 0,
					}));
				return simulatedResults;
			}

			const results: MigrationExecutionResult[] = [];

			for (const migration of migrationsToRun) {
				const result = await this.runOne(migration);

				results.push(result);

				// Stop on failure
				if (result.status === "failed") {
					break;
				}
			}

			return results;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new MigrationSystemError(
				`Failed to run pending migrations: ${message}`,
				"MIGRATION_ERROR",
				error,
			);
		}
	}

	/**
	 * Run specific migration
	 *
	 * Operations are split into 3 phases for adapter compatibility:
	 * - Phase 1 (pre-tx): createTable — run before transaction
	 * - Phase 2 (tx): alterTable, dataTransfer, createIndex, dropIndex, renameTable, raw — inside transaction
	 * - Phase 3 (post-tx): dropTable — run after successful commit
	 *
	 * This split is necessary because some adapters (e.g. MongoDB) cannot run
	 * DDL operations (create/drop collection) inside a multi-document transaction.
	 * For SQL adapters this is harmless since DDL is transaction-safe anyway.
	 *
	 * A table that cannot be dropped fails the migration, but the committed
	 * changes stay; the next migration only has the drop left to do.
	 *
	 * NOTE: On failure during phase 2, tables created in phase 1 may remain
	 * as empty leftovers. This is acceptable — no data loss occurs.
	 */
	async runOne(migration: Migration): Promise<MigrationExecutionResult> {
		const startTime = Date.now();

		// Split operations into 3 phases, preserving relative order within each phase
		const { preOps, txOps, postOps } = this.splitOperationsByPhase(
			migration.operations,
		);
		const outcomes = new Map<
			MigrationOperation,
			{ readonly status: OperationStatus; readonly error?: string }
		>();
		const operationResults = (): readonly OperationResult[] =>
			[...preOps, ...txOps, ...postOps].map((operation) => ({
				operation,
				...(outcomes.get(operation) ?? { status: "not_run" }),
			}));
		const setApplied = (status: OperationStatus): void => {
			for (const operation of txOps) {
				if (outcomes.get(operation)?.status === "completed") {
					outcomes.set(operation, { status });
				}
			}
		};
		const fail = async (error: Error): Promise<MigrationExecutionResult> => {
			const executionTime = Date.now() - startTime;
			await this.recordSafe(migration, executionTime, "failed", error);
			return {
				migration,
				status: "failed",
				executionTime,
				error,
				operations: operationResults(),
			};
		};

		try {
			// Phase 1: createTable operations (outside transaction)
			for (const operation of preOps) {
				try {
					await this.executeOperationDirect(operation);
					outcomes.set(operation, { status: "completed" });
				} catch (error) {
					const err = toError(error);
					outcomes.set(operation, { status: "failed", error: err.message });
					return await fail(err);
				}
			}

			// Phase 2: DML and non-DDL operations (inside transaction)
			const tx = await this.adapter.beginTransaction();
			for (const operation of txOps) {
				try {
					await this.executeOperation(tx, operation);
					outcomes.set(operation, { status: "completed" });
				} catch (error) {
					outcomes.set(operation, {
						status: "failed",
						error: toError(error).message,
					});
					const { error: err, undone } = await this.rollbackSafe(tx, error);
					setApplied(undone ? "rolled_back" : "uncertain");
					return await fail(err);
				}
			}

			try {
				await tx.commit();
			} catch (error) {
				setApplied("uncertain");
				return await fail(toError(error));
			}

			// Phase 3: dropTable operations (after successful commit). Keep going
			// so one failed drop doesn't leave more leftovers than necessary.
			const failedDrops: { table: string; message: string }[] = [];
			for (const operation of postOps) {
				try {
					await this.executeOperationDirect(operation);
					outcomes.set(operation, { status: "completed" });
				} catch (error) {
					const { message } = toError(error);
					outcomes.set(operation, { status: "failed", error: message });
					failedDrops.push({ table: operation.tableName, message });
				}
			}

			if (failedDrops.length > 0) {
				const tables = failedDrops.map(({ table }) => `'${table}'`).join(", ");
				const reasons = failedDrops.map(({ message }) => message).join("; ");
				return await fail(
					new Error(
						`All other changes were applied, but ${tables} could not be dropped: ${reasons}`,
					),
				);
			}

			const executionTime = Date.now() - startTime;
			const warnings: string[] = [];
			try {
				await this.history.record(migration, executionTime, "completed");
			} catch (error) {
				warnings.push(
					`Failed to record migration history: ${(error as Error).message}`,
				);
			}

			return {
				migration,
				status: "completed",
				executionTime,
				...(warnings.length > 0 && { warnings }),
				operations: operationResults(),
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new MigrationSystemError(
				`Failed to run migration: ${message}`,
				"MIGRATION_ERROR",
				error,
			);
		}
	}

	/**
	 * Split migration operations into 3 phases.
	 * Preserves relative order within each phase.
	 *
	 * - pre: createTable (must exist before DML references them)
	 * - tx: everything else except dropTable
	 * - post: dropTable (safe to drop after data is committed)
	 */
	private splitOperationsByPhase(operations: readonly MigrationOperation[]): {
		readonly preOps: readonly MigrationOperation[];
		readonly txOps: readonly MigrationOperation[];
		readonly postOps: readonly DropTable[];
	} {
		const preOps: MigrationOperation[] = [];
		const txOps: MigrationOperation[] = [];
		const postOps: DropTable[] = [];

		for (const op of operations) {
			if (op.type === "createTable") {
				preOps.push(op);
			} else if (op.type === "dropTable") {
				postOps.push(op);
			} else {
				// renameTable stays in-tx: later tx ops may target the new name
				txOps.push(op);
			}
		}

		return { preOps, txOps, postOps };
	}

	/**
	 * Execute a migration operation directly on the adapter (outside transaction)
	 */
	private async executeOperationDirect(
		operation: MigrationOperation,
	): Promise<void> {
		switch (operation.type) {
			case "createTable":
				return await this.adapter.createTable(operation.schema);
			case "dropTable":
				return await this.adapter.dropTable(operation.tableName);
			case "renameTable":
				return await this.adapter.renameTable(operation.from, operation.to);
			default:
				throw new MigrationSystemError(
					`Operation type '${operation.type}' cannot run outside transaction`,
					"MIGRATION_ERROR",
				);
		}
	}

	/**
	 * Record migration history safely (never throws)
	 */
	private async recordSafe(
		migration: Migration,
		executionTime: number,
		status: "completed" | "failed",
		error?: Error,
	): Promise<void> {
		try {
			await this.history.record(migration, executionTime, status, error);
		} catch {
			// Swallow — recording failure should not mask the original error
		}
	}

	/**
	 * Roll back without letting a rollback problem hide the original error
	 * (e.g. MySQL reports that its implicitly committed DDL cannot be undone).
	 */
	private async rollbackSafe(
		tx: Transaction,
		cause: unknown,
	): Promise<{ readonly error: Error; readonly undone: boolean }> {
		const original = toError(cause);
		try {
			await tx.rollback();
			return { error: original, undone: true };
		} catch (rollbackError) {
			const detail = toError(rollbackError).message;
			return {
				error: new Error(`${original.message} (${detail})`, {
					cause: original,
				}),
				undone: false,
			};
		}
	}

	/**
	 * Get migration plan
	 */
	getPlan(options?: { readonly target?: string }): MigrationFilePlan {
		try {
			let migrations = [...this.migrations];

			if (options?.target) {
				const targetIndex = migrations.findIndex(
					(m) => m.metadata.version === options.target,
				);

				if (targetIndex === -1) {
					throw new MigrationSystemError(
						`Target version ${options.target} not found`,
						"MIGRATION_ERROR",
					);
				}

				migrations = migrations.slice(0, targetIndex + 1);
			}

			return {
				migrations,
				...(options?.target !== undefined && { target: options.target }),
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new MigrationSystemError(
				`Failed to create migration plan: ${message}`,
				"MIGRATION_ERROR",
				error,
			);
		}
	}

	/**
	 * Execute a single migration operation within a transaction
	 */
	private async executeOperation(
		tx: Transaction,
		operation: MigrationOperation,
	): Promise<void> {
		switch (operation.type) {
			case "createTable":
				return await tx.createTable(operation.schema);

			case "dropTable":
				return await tx.dropTable(operation.tableName);

			case "alterTable":
				return await tx.alterTable(operation.tableName, operation.operations);

			case "createIndex":
				return await tx.addIndex(operation.tableName, operation.index);

			case "dropIndex":
				return await tx.dropIndex(operation.tableName, operation.indexName);

			case "renameTable":
				return await tx.renameTable(operation.from, operation.to);

			case "raw":
				await tx.executeRawQuery(operation.sql, operation.params ?? []);
				return;

			case "dataTransfer":
				if (typeof operation.execute !== "function") {
					throw new MigrationSystemError(
						`dataTransfer operation is not executable: '${operation.description}'. ` +
							`Generated migration files cannot carry dataTransfer closures — ` +
							`replace the stub with equivalent 'raw' SQL operations.`,
						"MIGRATION_ERROR",
					);
				}
				return await operation.execute(tx);
		}
	}
}

/**
 * Create migration runner
 */
export function createMigrationRunner(
	adapter: DatabaseAdapter,
	history: MigrationHistory,
	migrations: readonly Migration[],
): MigrationRunner {
	return new ForgeMigrationRunner(adapter, history, migrations);
}
