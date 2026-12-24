/**
 * JSON Adapter Transaction Implementation
 *
 * Provides ACID-like transaction support for JSON file adapter.
 *
 * Strategy:
 * - BEGIN: Adapter acquires lock, creates isolated txCache
 * - QUERY: Adapter's readTable/writeTable automatically use txCache
 * - COMMIT: Adapter writes modified tables to disk, merges to main cache
 * - ROLLBACK: Adapter discards txCache, releases lock
 *
 * The transaction object is a thin wrapper that delegates to adapter.
 */

import { Transaction, QueryResult, AlterOperation } from "@datrix/core";
import {
	throwTransactionAlreadyCommitted,
	throwTransactionAlreadyRolledBack,
	throwTransactionSavepointNotSupported,
	throwRawQueryNotSupported,
} from "@datrix/core";
import { QueryObject } from "@datrix/core";
import { DatrixEntry, IndexDefinition, SchemaDefinition } from "@datrix/core";
import type { JsonAdapter } from "./adapter";
import { runInTransactionContext } from "./tx-context";

/**
 * JSON Transaction
 *
 * Thin wrapper around adapter that executes queries with transaction options.
 * Actual transaction state is managed by the adapter.
 */
export class JsonTransaction implements Transaction {
	readonly id: string;

	private committed = false;
	private rolledBack = false;

	constructor(
		private adapter: JsonAdapter,
		private commitCallback: () => Promise<void>,
		private rollbackCallback: () => Promise<void>,
	) {
		this.id = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
	}

	/**
	 * Check if transaction is still active
	 */
	private assertActive(): void {
		if (this.committed) {
			throwTransactionAlreadyCommitted({ adapter: "json" });
		}
		if (this.rolledBack) {
			throwTransactionAlreadyRolledBack({ adapter: "json" });
		}
	}

	/**
	 * Execute query within transaction
	 *
	 * Uses adapter's executeQueryWithOptions with skipLock and skipWrite.
	 * Adapter automatically uses transaction cache.
	 */
	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
	): Promise<QueryResult<TResult>> {
		this.assertActive();

		return runInTransactionContext(() =>
			this.adapter.executeQueryWithOptions<TResult>(query, {
				skipLock: true,
				skipWrite: true,
			}),
		);
	}

	/**
	 * Execute raw SQL query (not supported for JSON adapter)
	 */
	async executeRawQuery<TResult extends DatrixEntry>(
		_sql: string,
		_params: readonly unknown[],
	): Promise<QueryResult<TResult>> {
		throwRawQueryNotSupported({ adapter: "json" });
	}

	// ========================================
	// SchemaOperations implementation
	// ========================================

	/**
	 * Create table within transaction
	 */
	async createTable(schema: SchemaDefinition): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.createTableWithOptions(schema, { skipWrite: true }),
		);
	}

	/**
	 * Drop table within transaction
	 */
	async dropTable(tableName: string): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.dropTableWithOptions(tableName, { skipWrite: true }),
		);
	}

	/**
	 * Rename table within transaction
	 */
	async renameTable(from: string, to: string): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.renameTableWithOptions(from, to, { skipWrite: true }),
		);
	}

	/**
	 * Alter table within transaction
	 */
	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
	): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.alterTableWithOptions(tableName, operations, {
				skipWrite: true,
			}),
		);
	}

	/**
	 * Add index within transaction
	 */
	async addIndex(tableName: string, index: IndexDefinition): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.addIndexWithOptions(tableName, index, {
				skipWrite: true,
			}),
		);
	}

	/**
	 * Drop index within transaction
	 */
	async dropIndex(tableName: string, indexName: string): Promise<void> {
		this.assertActive();
		return runInTransactionContext(() =>
			this.adapter.dropIndexWithOptions(tableName, indexName, {
				skipWrite: true,
			}),
		);
	}

	/**
	 * Commit transaction
	 *
	 * Delegates to adapter's commitTransaction which writes to disk.
	 */
	async commit(): Promise<void> {
		this.assertActive();
		try {
			await this.commitCallback();
			this.committed = true;
		} catch (error) {
			// The adapter has restored the files and released the lock
			this.rolledBack = true;
			throw error;
		}
	}

	/**
	 * Rollback transaction
	 *
	 * Delegates to adapter's rollbackTransaction which discards changes.
	 */
	async rollback(): Promise<void> {
		if (this.committed) {
			throwTransactionAlreadyCommitted({ adapter: "json" });
		}

		if (this.rolledBack) {
			return;
		}

		await this.rollbackCallback();
		this.rolledBack = true;
	}

	/**
	 * Create savepoint (not yet implemented for JSON adapter)
	 */
	async savepoint(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "json" });
	}

	/**
	 * Rollback to savepoint (not yet implemented for JSON adapter)
	 */
	async rollbackTo(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "json" });
	}

	/**
	 * Release savepoint (not yet implemented for JSON adapter)
	 */
	async release(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "json" });
	}
}
