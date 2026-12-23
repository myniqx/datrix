/**
 * JSON Adapter Configuration
 */
export interface JsonAdapterConfig extends Record<string, unknown> {
	/**
	 * Root directory to store JSON files
	 */
	readonly root: string;
	/**
	 * ms to wait for lock before failing (default: 5000)
	 */
	lockTimeout?: number;
	/**
	 * ms after which a lock is considered stale (default: 30000)
	 */
	staleTimeout?: number;
	/**
	 * Enable in-memory cache with mtime validation (default: true)
	 * Cache stores parsed JSON data and validates against file mtime
	 */
	cache?: boolean;
	/**
	 * Require lock for read operations (default: false)
	 * Enable this if you need strict read consistency in concurrent write scenarios
	 */
	readLock?: boolean;
	/**
	 * Standalone mode: automatically creates _datrix metadata table on connect (default: false)
	 * Use this when running the JSON adapter without Datrix core (e.g. direct adapter usage or tests)
	 */
	standalone?: boolean;
	/**
	 * Language whose rules sort text, e.g. "tr" (BCP 47). By default text is
	 * sorted by its character codes. Whether two texts are equal does not depend
	 * on it.
	 */
	readonly locale?: string;
}

/**
 * File structure for a table
 */
export interface JsonTableFile<T = Record<string, unknown>> {
	meta: {
		version: number;
		lastInsertId?: number;
		updatedAt: string;
		name: string;
	};
	data: T[];
}

/**
 * Cache entry for table data
 */
export interface CacheEntry {
	data: JsonTableFile;
	mtime: number;
}

/**
 * Options for executeQuery to support transactions
 */
export interface ExecuteQueryOptions {
	/** Skip lock acquisition (transaction already holds lock) */
	skipLock?: boolean;
	/** Skip writing to disk (transaction will write on commit) */
	skipWrite?: boolean;
	/**
	 * Set when the call originates from the active JsonTransaction.
	 * Only calls carrying this flag see the transaction cache/tombstones —
	 * plain (non-transactional) queries always read main cache/disk, even
	 * while a transaction is in progress, avoiding dirty reads.
	 */
	inTransaction?: boolean;
	/**
	 * Records (`table:id`) a delete in progress already takes care of, so that
	 * foreign keys that form a circle do not cascade forever.
	 */
	deleting?: ReadonlySet<string>;
}

/**
 * Options for schema operations to support transactions
 */
export interface SchemaOperationOptions {
	/** Skip lock acquisition (transaction already holds lock) */
	skipLock?: boolean;
	/** Skip writing to disk (transaction will write on commit) */
	skipWrite?: boolean;
	/** Skip _datrix metadata operations (used during import) */
	isImport?: boolean;
	/**
	 * Set when the call originates from the active JsonTransaction.
	 * See `ExecuteQueryOptions.inTransaction`.
	 */
	inTransaction?: boolean;
}
