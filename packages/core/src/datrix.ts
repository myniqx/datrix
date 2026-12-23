/**
 * Datrix - Main Class
 *
 * Central orchestrator for the Datrix framework.
 * Manages configuration, database adapter, plugins, and schemas.
 */

import {
	DatrixConfig,
	MigrationConfig,
	DevConfig,
	DEFAULT_MIGRATION_CONFIG,
	DEFAULT_DEV_CONFIG,
} from "./types/core/config";
import { DatabaseAdapter, GroupCountData } from "./types/adapter";
import {
	DatrixPlugin,
	PluginContext,
	SchemaExtension,
} from "./types/core/plugin";
import { WhereClause } from "./types/core/query-builder";
import { CrudOperations } from "./mixins/crud";
import { TransactionCrud } from "./mixins/transaction";
import { AdapterSession, TransactionSession } from "./session";
import { SchemaExtensionContextImpl } from "./plugin/schema-extension-context";
import { Dispatcher, createDispatcher } from "./dispatcher";
import { PluginRegistry } from "./types/core/plugin";
import { SchemaRegistry } from "./schema";
import { DatrixEntry, DatrixId, DatrixRecord } from "./types/core/schema";
import {
	IDatrix,
	RawCrudOptions,
	RawFindManyOptions,
	RawCountManyOptions,
	RawUpsertOptions,
	FallbackInput,
	DatrixTransaction,
	TransactionOptions,
} from "./types/core";
import { DatrixError } from "./types/errors";
import {
	getMigrationSchema,
	DEFAULT_MIGRATION_MODEL,
	getDatrixMetaSchema,
} from "./migration/schema";
import { isOutdated } from "./migration/compatibility";
import { MigrationSession, createMigrationSession } from "./migration/session";
import { validateConfig } from "./config/validator";

/**
 * Datrix initialization options
 */
export interface DatrixInitOptions {
	readonly skipConnection?: boolean;
	/** Connect, but leave pending migrations alone in spite of `migration.auto` */
	readonly skipAutoMigration?: boolean;
	readonly skipPlugins?: boolean;
	readonly skipSchemas?: boolean;
}

/**
 * Config factory function type
 */
export type ConfigFactory = () => DatrixConfig;

/**
 * Datrix Main Class
 */
export class Datrix implements IDatrix {
	private config: DatrixConfig | null = null;
	private adapter: DatabaseAdapter | null = null;
	private pluginRegistry: PluginRegistry = new PluginRegistry();
	private dispatcher: Dispatcher | null = null;
	private _schemas: SchemaRegistry = new SchemaRegistry();
	private initialized = false;

	private _crud!: CrudOperations;
	private _rawCrud!: CrudOperations;

	/**
	 * Initialize with config object directly
	 */
	async initializeWithConfig(
		config: DatrixConfig,
		options: DatrixInitOptions = {},
	): Promise<void> {
		if (this.initialized) {
			return;
		}

		let connected = false;

		try {
			validateConfig(config);

			this.config = config;
			this.adapter = config.adapter;

			// Register plugins
			if (!options.skipPlugins && config.plugins) {
				for (const plugin of config.plugins) {
					this.pluginRegistry.register(plugin);
				}
			}

			// Create dispatcher
			this.dispatcher = createDispatcher(this.pluginRegistry, this);

			// Primary key strategy must be known before any schema is registered
			this._schemas.setIdType(config.idType ?? "int");

			// 1. Register internal _datrix metadata schema
			const datrixMetaSchema = getDatrixMetaSchema();
			this._schemas.register(datrixMetaSchema);

			// 2. Register user schemas
			if (!options.skipSchemas && config.schemas.length > 0) {
				for (const schema of config.schemas) {
					this._schemas.register(schema);
				}
			}

			// 3. Register plugin schemas
			if (!options.skipPlugins) {
				for (const plugin of this.pluginRegistry.getAll()) {
					if (plugin.getSchemas) {
						const pluginSchemas = await plugin.getSchemas();
						for (const schema of pluginSchemas) {
							this._schemas.register(schema);
						}
					}
				}
			}

			// 4. Apply schema extensions
			if (!options.skipPlugins) {
				const extensionContext = new SchemaExtensionContextImpl(
					this._schemas.getAll(),
				);

				for (const plugin of this.pluginRegistry.getAll()) {
					if (plugin.extendSchemas) {
						const extensions = await plugin.extendSchemas(extensionContext);
						this.applySchemaExtensions(extensions);
					}
				}
			}

			// 5. Register internal migration schema
			const migrationModelName =
				config.migration?.modelName ?? DEFAULT_MIGRATION_MODEL;
			const migrationSchema = getMigrationSchema(migrationModelName);
			this._schemas.register(migrationSchema);

			// 5. Finalize registry (process relations, create junction tables)
			this._schemas.finalizeRegistry();
			this._schemas.outdatedAdapter =
				this.adapter && isOutdated(this.adapter)
					? this.adapter.name
					: undefined;

			// Connect to database — after finalize so adapters receive a complete
			// registry (some adapters read schemas during connect)
			if (!options.skipConnection && this.adapter) {
				await this.adapter.connect(this._schemas);
				connected = true;
			}

			// Initialize mixins
			const session = new AdapterSession(
				() => this.adapter!,
				(error) => this.reportAfterCommitError(error),
			);
			this._crud = new CrudOperations(
				this._schemas,
				session,
				() => this.dispatcher!,
			);
			this._rawCrud = new CrudOperations(
				this._schemas,
				session,
				null, // No dispatcher = raw mode (bypasses plugin hooks)
			);

			// Initialize plugins
			if (!options.skipPlugins) {
				const pluginContext: PluginContext = {
					adapter: this.adapter!,
					schemas: this._schemas,
					config: this.config,
					datrix: this,
				};

				await this.pluginRegistry.initAll(pluginContext);
			}

			// Dispatch schema load event
			if (!options.skipPlugins) {
				await this.dispatcher.dispatchSchemaLoad(this._schemas);
			}

			this.initialized = true;

			// Auto-migrate if configured (needs a live connection — skipped
			// together with skipConnection)
			const migrationConfig = this.getMigrationConfig();
			if (
				!options.skipConnection &&
				!options.skipAutoMigration &&
				migrationConfig.auto
			) {
				const session = await createMigrationSession(this);

				if (session.ambiguous.length > 0) {
					const ambiguousIds = session.ambiguous.map((a) => a.id).join(", ");
					throw new DatrixError(
						`Auto-migration aborted: ambiguous schema changes detected (${ambiguousIds}). Run "datrix migrate" interactively to resolve.`,
						{ code: "INIT_FAILED" },
					);
				}

				if (session.idTypeChange) {
					const { from, to } = session.idTypeChange;
					throw new DatrixError(
						`Auto-migration aborted: idType change detected (${from} → ${to}). Run "datrix migrate" to convert existing ids.`,
						{ code: "INIT_FAILED" },
					);
				}

				if (session.hasChanges()) {
					await session.apply();
				}
			}
		} catch (error) {
			// Leave the instance clean so a retry after a transient failure
			// (e.g. DB connection) does not hit DUPLICATE_SCHEMA on re-register
			if (connected && this.adapter) {
				try {
					await this.adapter.disconnect();
				} catch {
					// Disconnect failure must not mask the original init error
				}
			}
			this.reset();

			if (error instanceof DatrixError) {
				throw error;
			}
			throw new DatrixError(
				`Initialization failed: ${error instanceof Error ? error.message : String(error)}`,
				{
					code: "INIT_FAILED",
					cause: error instanceof Error ? error : undefined,
				},
			);
		}
	}

	async shutdown(): Promise<void> {
		if (!this.initialized) {
			return;
		}

		try {
			await this.pluginRegistry.destroyAll();

			if (this.adapter) {
				await this.adapter.disconnect();
			}

			this._schemas.clear();
			this.dispatcher = null;
			this.initialized = false;
		} catch (error) {
			throw new DatrixError(
				`Shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
				{
					code: "SHUTDOWN_FAILED",
					cause: error instanceof Error ? error : undefined,
				},
			);
		}
	}

	getConfig(): DatrixConfig {
		this.ensureInitialized();
		return this.config!;
	}

	getAdapter<T extends DatabaseAdapter = DatabaseAdapter>(): T {
		this.ensureInitialized();
		return this.adapter as T;
	}

	getPlugins(): readonly DatrixPlugin[] {
		this.ensureInitialized();
		return this.pluginRegistry.getAll();
	}

	getPlugin<T extends DatrixPlugin = DatrixPlugin>(name: string): T | null {
		this.ensureInitialized();
		return (this.pluginRegistry.get(name) as T) ?? null;
	}

	hasPlugin(name: string): boolean {
		this.ensureInitialized();
		return this.pluginRegistry.has(name);
	}

	getDispatcher(): Dispatcher {
		this.ensureInitialized();
		return this.dispatcher!;
	}

	getSchemas(): SchemaRegistry {
		this.ensureInitialized();
		return this._schemas;
	}

	getMigrationConfig(): Required<MigrationConfig> {
		this.ensureInitialized();
		const userConfig = this.config!.migration ?? {};
		return { ...DEFAULT_MIGRATION_CONFIG, ...userConfig };
	}

	getDevConfig(): Required<DevConfig> {
		this.ensureInitialized();
		const userConfig = this.config!.dev ?? {};
		return { ...DEFAULT_DEV_CONFIG, ...userConfig };
	}

	isInitialized(): boolean {
		return this.initialized;
	}

	/**
	 * Begin a migration session
	 *
	 * Compares current schemas with database state and returns a session
	 * for reviewing and applying changes.
	 *
	 * @example
	 * ```ts
	 * const session = await datrix.beginMigrate();
	 *
	 * // Check what will change
	 * console.log(session.tablesToCreate);
	 * console.log(session.tablesToDrop);
	 * console.log(session.tablesToAlter);
	 *
	 * // Resolve ambiguous changes (e.g., rename vs drop+add)
	 * if (session.ambiguous.length > 0) {
	 *   session.resolveAmbiguous('user.name->lastname', 'rename');
	 * }
	 *
	 * // Preview operations
	 * const plan = session.getPlan();
	 *
	 * // Apply migrations
	 * await session.apply();
	 * ```
	 */
	async beginMigrate(): Promise<MigrationSession> {
		this.ensureInitialized();

		return await createMigrationSession(this);
	}

	get crud(): CrudOperations {
		this.ensureInitialized();
		return this._crud;
	}

	/**
	 * Raw CRUD operations (bypasses plugin hooks)
	 *
	 * Use this when you need direct database access without
	 * triggering onBeforeQuery/onAfterQuery plugin hooks.
	 *
	 * @example
	 * ```ts
	 * // Normal (with hooks)
	 * const user = await datrix.findOne('User', { id: 1 });
	 *
	 * // Raw (without hooks)
	 * const user = await datrix.raw.findOne('User', { id: 1 });
	 * ```
	 */
	get raw(): CrudOperations {
		this.ensureInitialized();
		return this._rawCrud;
	}

	async findOne<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T | null> {
		this.ensureInitialized();
		return this._crud.findOne<T>(model, where, options);
	}

	async findById<T extends DatrixEntry = DatrixRecord>(
		model: string,
		id: DatrixId,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T | null> {
		this.ensureInitialized();
		return this._crud.findById<T>(model, id, options);
	}

	async findMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		options?: NoInfer<RawFindManyOptions<T>>,
	): Promise<T[]> {
		this.ensureInitialized();
		return this._crud.findMany<T>(model, options);
	}

	async count<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where?: NoInfer<WhereClause<T>>,
	): Promise<number> {
		this.ensureInitialized();
		return this._crud.count<T>(model, where);
	}

	async countMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		options: RawCountManyOptions<T>,
	): Promise<GroupCountData[]> {
		this.ensureInitialized();
		return this._crud.countMany<T>(model, options);
	}

	async create<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(model: string, data: TInput, options?: NoInfer<RawCrudOptions<T>>): Promise<T> {
		this.ensureInitialized();
		return this._crud.create<T, TInput>(model, data, options);
	}

	async createMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(model: string, data: TInput[], options?: NoInfer<RawCrudOptions<T>>): Promise<T[]> {
		this.ensureInitialized();
		return this._crud.createMany<T, TInput>(model, data, options);
	}

	async update<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		id: DatrixId,
		data: TInput,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T> {
		this.ensureInitialized();
		return this._crud.update<T, TInput>(model, id, data, options);
	}

	async updateMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		data: TInput,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T[]> {
		this.ensureInitialized();
		return this._crud.updateMany<T, TInput>(model, where, data, options);
	}

	async upsert<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(model: string, data: TInput, options: NoInfer<RawUpsertOptions<T>>): Promise<T> {
		this.ensureInitialized();
		return this._crud.upsert<T, TInput>(model, data, options);
	}

	async upsertMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(model: string, data: TInput[], options: NoInfer<RawUpsertOptions<T>>): Promise<T[]> {
		this.ensureInitialized();
		return this._crud.upsertMany<T, TInput>(model, data, options);
	}

	async delete<T extends DatrixEntry = DatrixRecord>(
		model: string,
		id: DatrixId,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T> {
		this.ensureInitialized();
		return this._crud.delete<T>(model, id, options);
	}

	async deleteMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T[]> {
		this.ensureInitialized();
		return this._crud.deleteMany<T>(model, where, options);
	}

	/**
	 * Run CRUD operations atomically
	 *
	 * Commits when `fn` resolves and rolls back when it throws. An operation
	 * that fails inside `fn` aborts the transaction even if the error is
	 * caught. Nested transactions are not supported (`tx` has no `transaction`).
	 *
	 * @example
	 * ```ts
	 * const order = await datrix.transaction(async (tx) => {
	 *   const order = await tx.create('order', { total: 100 });
	 *   await tx.update('stock', stockId, { amount: 9 });
	 *   tx.afterCommit(() => mailer.send(order));
	 *   return order;
	 * });
	 * ```
	 */
	async transaction<R>(
		fn: (tx: DatrixTransaction) => Promise<R>,
		options: TransactionOptions = {},
	): Promise<R> {
		this.ensureInitialized();

		const tx = await this.adapter!.beginTransaction();
		const session = new TransactionSession(tx, async (error) => {
			await this.reportAfterCommitError(error);
			if (options.onAfterCommitError) {
				try {
					await options.onAfterCommitError(error);
				} catch (handlerError) {
					console.error(
						"[Datrix] onAfterCommitError handler failed:",
						handlerError,
					);
				}
			}
		});

		let result: R;
		try {
			result = await fn(
				new TransactionCrud(this._schemas, session, () => this.dispatcher!),
			);
			session.throwIfFailed();
			session.close();
			await tx.commit();
		} catch (error) {
			session.close();
			try {
				await tx.rollback();
			} catch {
				// Rollback failure must not mask the original error
			}
			throw error;
		}

		await session.flushAfterCommit();
		return result;
	}

	get schema(): SchemaRegistry {
		this.ensureInitialized();
		return this._schemas;
	}

	getSchema(name: string) {
		this.ensureInitialized();
		return this._schemas.get(name);
	}

	getAllSchemas() {
		this.ensureInitialized();
		return this._schemas.getAll();
	}

	hasSchema(name: string): boolean {
		this.ensureInitialized();
		return this._schemas.has(name);
	}

	reset(): void {
		this.config = null;
		this.adapter = null;
		this.pluginRegistry = new PluginRegistry();
		this.dispatcher = null;
		this._schemas = new SchemaRegistry();
		this.initialized = false;
	}

	private async reportAfterCommitError(error: unknown): Promise<void> {
		console.error("[Datrix] afterCommit callback failed:", error);
		await this.dispatcher?.dispatchAfterCommitError(error);
	}

	private ensureInitialized(): void {
		if (!this.initialized) {
			throw new DatrixError(
				"Datrix not initialized. Use defineConfig() and call the returned function first.",
				{ code: "NOT_INITIALIZED" },
			);
		}
	}

	private applySchemaExtensions(extensions: SchemaExtension[]): void {
		for (const extension of extensions) {
			const schema = this._schemas.get(extension.targetSchema);
			if (!schema) {
				throw new DatrixError(
					`Schema extension target not found: '${extension.targetSchema}'`,
					{ code: "INIT_FAILED" },
				);
			}
			const extendedFields = { ...schema.fields };
			const extendedIndexes = [...(schema.indexes || [])];

			if (extension.fields) {
				for (const [fieldName, fieldDef] of Object.entries(extension.fields)) {
					if (extendedFields[fieldName]) {
						console.warn(
							`[Datrix] Field '${fieldName}' already exists in schema '${extension.targetSchema}'. Skipping.`,
						);
						continue;
					}
					extendedFields[fieldName] = fieldDef;
				}
			}

			if (extension.removeFields) {
				for (const fieldName of extension.removeFields) {
					delete extendedFields[fieldName];
				}
			}

			if (extension.modifyFields) {
				for (const [fieldName, modifications] of Object.entries(
					extension.modifyFields,
				)) {
					if (!extendedFields[fieldName]) {
						console.warn(
							`[Datrix] Cannot modify field '${fieldName}' in schema '${extension.targetSchema}': field not found. Skipping.`,
						);
						continue;
					}

					extendedFields[fieldName] = {
						...extendedFields[fieldName],
						...modifications,
					} as any;
				}
			}

			if (extension.indexes) {
				extendedIndexes.push(...extension.indexes);
			}

			const extendedSchema = {
				...schema,
				fields: extendedFields,
				indexes: extendedIndexes,
			};

			// register() would reject this (duplicate name + reserved fields
			// already present on a schema that came from get())
			this._schemas.replace(extendedSchema);
		}
	}
}

/**
 * Define Datrix configuration
 *
 * Returns a function that when called, returns an initialized Datrix instance.
 * The config factory is only called once on first invocation.
 *
 * @example
 * ```ts
 * // datrix.config.ts
 * import { defineConfig } from '..';
 *
 * export default defineConfig(() => ({
 *   adapter: new JsonAdapter({ root: './data' }),
 *   schemas: [userSchema, topicSchema],
 * }));
 * ```
 *
 * @example
 * ```ts
 * // Usage anywhere
 * import datrix from './datrix.config';
 *
 * const users = await datrix().findMany('user');
 * ```
 */
export function defineConfig(
	factory: ConfigFactory,
): (options?: DatrixInitOptions) => Promise<Datrix> {
	const instance = new Datrix();
	let initPromise: Promise<Datrix> | null = null;

	return async function getDatrixInstance(
		options?: DatrixInitOptions,
	): Promise<Datrix> {
		// Already initialized - return immediately.
		// Caveat: the instance is memoized, so init options only apply to the
		// FIRST call — a skipConnection init leaves the singleton without a
		// connection for later callers. Fine for short-lived CLI processes;
		// long-lived apps should call with no options.
		if (instance.isInitialized()) {
			return instance;
		}

		// Initialization in progress - wait for it
		if (initPromise) {
			return initPromise;
		}

		// Start initialization
		initPromise = (async () => {
			const config = factory();

			try {
				await instance.initializeWithConfig(config, options ?? {});
			} finally {
				initPromise = null;
			}

			return instance;
		})();

		return initPromise;
	};
}
