/**
 * Function definitions for hover tooltips in docs.
 * Triggered on fnCall kind tokens (word followed by "(").
 */

export interface FunctionDefinition {
	signature: string;
	description: string;
	/** Link to the full docs page, e.g. "/docs/core/interfaces#findmany" */
	docsPath?: string;
}

export const FUNCTION_DEFINITIONS: Record<string, FunctionDefinition> = {
	// ─── CRUD ──────────────────────────────────────────────────────────────────

	findOne: {
		signature: `findOne<T extends DatrixEntry>(\n  model: string,\n  where: WhereClause<T>,\n  options?: RawCrudOptions<T>,\n): Promise<T | null>`,
		description:
			"Returns the first record matching where, or null if none found.",
		docsPath: "/docs/core/interfaces#findone",
	},

	findById: {
		signature: `findById<T extends DatrixEntry>(\n  model: string,\n  id: DatrixId,\n  options?: RawCrudOptions<T>,\n): Promise<T | null>`,
		description:
			"Shorthand for findOne with where: { id }. Returns null if not found.",
		docsPath: "/docs/core/interfaces#findbyid",
	},

	findMany: {
		signature: `findMany<T extends DatrixEntry>(\n  model: string,\n  options?: RawFindManyOptions<T>,\n): Promise<T[]>`,
		description:
			"Returns all records matching the given options. Returns an empty array if none found.",
		docsPath: "/docs/core/interfaces#findmany",
	},

	count: {
		signature: `count<T extends DatrixEntry>(\n  model: string,\n  where?: WhereClause<T>,\n): Promise<number>`,
		description:
			"Returns the number of records matching where. Omit where to count all records.",
		docsPath: "/docs/core/interfaces#count",
	},

	countMany: {
		signature: `countMany<T extends DatrixEntry>(\n  model: string,\n  options: {\n    where?: WhereClause<T>\n    groupBy: string[]\n    having?: WhereClause<T>\n  },\n): Promise<(Record<string, unknown> & { count: number })[]>`,
		description:
			"Returns one count per distinct group. groupBy is required — countMany without a grouping is just count(). Always resolves to an array, never a bare number.",
		docsPath: "/docs/core/interfaces#countmany",
	},

	create: {
		signature: `create<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  data: TInput,\n  options?: RawCrudOptions<T>,\n): Promise<T>`,
		description:
			"Inserts a single record and returns it. Runs full field validation and injects createdAt / updatedAt automatically.",
		docsPath: "/docs/core/interfaces#create",
	},

	createMany: {
		signature: `createMany<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  data: TInput[],\n  options?: RawCrudOptions<T>,\n): Promise<T[]>`,
		description:
			"Inserts multiple records in a single transaction and returns them all.",
		docsPath: "/docs/core/interfaces#createmany",
	},

	update: {
		signature: `update<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  id: DatrixId,\n  data: TInput,\n  options?: RawCrudOptions<T>,\n): Promise<T>`,
		description:
			"Updates a single record by ID and returns it. Throws RECORD_NOT_FOUND if the ID does not exist.",
		docsPath: "/docs/core/interfaces#update",
	},

	updateMany: {
		signature: `updateMany<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  where: WhereClause<T>,\n  data: TInput,\n  options?: RawCrudOptions<T>,\n): Promise<T[]>`,
		description:
			"Updates all records matching where and returns them. Returns an empty array if no records matched.",
		docsPath: "/docs/core/interfaces#updatemany",
	},

	upsert: {
		signature: `upsert<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  data: TInput,\n  options: RawUpsertOptions<T>,\n): Promise<T>`,
		description:
			"Inserts a record, or updates the existing one when it matches on conflictOn, and returns it. Matched records are updated with the row's own incoming values.",
		docsPath: "/docs/core/interfaces#upsert",
	},

	upsertMany: {
		signature: `upsertMany<T extends DatrixEntry, TInput extends FallbackInput>(\n  model: string,\n  data: TInput[],\n  options: RawUpsertOptions<T>,\n): Promise<T[]>`,
		description:
			"Upserts multiple records in a single statement and returns them all. Rows must have unique conflictOn values within the batch.",
		docsPath: "/docs/core/interfaces#upsertmany",
	},

	delete: {
		signature: `delete<T extends DatrixEntry>(\n  model: string,\n  id: DatrixId,\n  options?: RawCrudOptions<T>,\n): Promise<T>`,
		description:
			"Deletes a single record by ID and returns it. Throws RECORD_NOT_FOUND if the ID does not exist.",
		docsPath: "/docs/core/interfaces#delete",
	},

	deleteMany: {
		signature: `deleteMany<T extends DatrixEntry>(\n  model: string,\n  where: WhereClause<T>,\n  options?: RawCrudOptions<T>,\n): Promise<T[]>`,
		description: "Deletes all records matching where and returns them.",
		docsPath: "/docs/core/interfaces#deletemany",
	},

	// ─── Transactions ──────────────────────────────────────────────────────────

	transaction: {
		signature: `transaction<R>(\n  fn: (tx: DatrixTransaction) => Promise<R>,\n  options?: TransactionOptions,\n): Promise<R>`,
		description:
			"Runs fn inside a database transaction. Commits when fn resolves, rolls back and rethrows when it throws.",
		docsPath: "/docs/core/interfaces#transaction",
	},

	// ─── Schema access ─────────────────────────────────────────────────────────

	getSchemas: {
		signature: `getSchemas(): SchemaRegistry`,
		description: "Returns the full schema registry.",
		docsPath: "/docs/core/interfaces#getschemas",
	},

	getSchema: {
		signature: `getSchema(\n  name: string,\n): SchemaDefinition | undefined`,
		description:
			"Returns a single schema by name, or undefined if not registered.",
		docsPath: "/docs/core/interfaces#getschema",
	},

	hasSchema: {
		signature: `hasSchema(\n  name: string,\n): boolean`,
		description: "Returns true if a schema with the given name is registered.",
		docsPath: "/docs/core/interfaces#hasschema",
	},

	getAllSchemas: {
		signature: `getAllSchemas(): readonly SchemaDefinition[]`,
		description: "Returns all registered schemas as a readonly array.",
		docsPath: "/docs/core/interfaces#getallschemas",
	},

	// ─── Plugin system ─────────────────────────────────────────────────────────

	getPlugin: {
		signature: `getPlugin<T extends DatrixPlugin>(\n  name: string,\n): T | null`,
		description: "Returns the plugin instance by name, or null if not found.",
		docsPath: "/docs/core/interfaces#getplugin",
	},

	getPlugins: {
		signature: `getPlugins(): readonly DatrixPlugin[]`,
		description: "Returns all registered plugin instances.",
		docsPath: "/docs/core/interfaces#getplugins",
	},

	hasPlugin: {
		signature: `hasPlugin(\n  name: string,\n): boolean`,
		description: "Returns true if a plugin with the given name is registered.",
		docsPath: "/docs/core/interfaces#hasplugin",
	},

	// ─── Lifecycle ─────────────────────────────────────────────────────────────

	isInitialized: {
		signature: `isInitialized(): boolean`,
		description:
			"Returns true if datrix has been initialized. Safe to call before initialization.",
		docsPath: "/docs/core/interfaces#isinitialized",
	},

	getConfig: {
		signature: `getConfig(): DatrixConfig`,
		description:
			"Returns the active configuration object. Throws if called before initialization.",
		docsPath: "/docs/core/interfaces#getconfig",
	},

	getAdapter: {
		signature: `getAdapter<T extends DatabaseAdapter>(): T`,
		description: "Returns the active adapter instance.",
		docsPath: "/docs/core/interfaces#getadapter",
	},

	shutdown: {
		signature: `shutdown(): Promise<void>`,
		description:
			"Destroys all plugins, closes the database connection, and resets the instance.",
		docsPath: "/docs/core/interfaces#shutdown",
	},

	// ─── CLI internals ─────────────────────────────────────────────────────────

	beginMigrate: {
		signature: `beginMigrate(): Promise<MigrationSession>`,
		description:
			"Used internally by the Datrix CLI. Compares current schemas against the live database and returns a MigrationSession.",
		docsPath: "/docs/core/interfaces#beginmigrate",
	},

	// ─── Top-level ─────────────────────────────────────────────────────────────

	defineConfig: {
		signature: `defineConfig(\n  factory: () => DatrixConfig,\n): () => Promise<Datrix>`,
		description:
			"Define Datrix configuration. Returns a function that when called, returns an initialized Datrix instance.",
		//	docsPath: "/docs/core/getting-started#defineconfig",
	},

	defineSchema: {
		signature: `defineSchema(\n  definition: SchemaDefinition,\n): SchemaDefinition`,
		description:
			"Define a schema. Pass the result to schemas[] in defineConfig().",
		docsPath: "/docs/core/schema#defineschema",
	},

	// ─── Adapters ───────────────────────────────────────────────────────────────

	PostgresAdapter: {
		signature: `new PostgresAdapter(config: {
  connectionString: string,
  // or instead of it:
  host: string,
  port: number,
  database: string,
  user: string,
  password: string,

  ssl?: boolean | { rejectUnauthorized?: boolean, ca?: string, cert?: string, key?: string },
  connectionTimeoutMillis?: number,
  idleTimeoutMillis?: number,
  max?: number,
  min?: number,
  applicationName?: string,
})`,
		description:
			"PostgreSQL adapter. Pass an instance to the adapter option in defineConfig().",
		docsPath: "/docs/adapters/postgres",
	},

	MySQLAdapter: {
		signature: `new MySQLAdapter(config: {
  connectionString: string,
  // or instead of it:
  host?: string,
  port?: number,
  database: string,
  user: string,
  password: string,

  ssl?: boolean | { rejectUnauthorized?: boolean, ca?: string, cert?: string, key?: string },
  connectionLimit?: number,
  queueLimit?: number,
  waitForConnections?: boolean,
  charset?: string,
  timezone?: string,
})`,
		description:
			"MySQL/MariaDB adapter. Pass an instance to the adapter option in defineConfig().",
		docsPath: "/docs/adapters/mysql",
	},

	MongoDBAdapter: {
		signature: `new MongoDBAdapter(config: {
  uri: string,
  database: string,
  maxPoolSize?: number,
  minPoolSize?: number,
  connectTimeoutMS?: number,
  serverSelectionTimeoutMS?: number,
  appName?: string,
  tls?: boolean,
  tlsCAFile?: string,
  replicaSet?: string,
  authSource?: string,
})`,
		description:
			"MongoDB adapter. Pass an instance to the adapter option in defineConfig().",
		docsPath: "/docs/adapters/mongodb",
	},

	JsonAdapter: {
		signature: `new JsonAdapter(config: {
  root: string,
  lockTimeout?: number,
  staleTimeout?: number,
  cache?: boolean,
  readLock?: boolean,
  standalone?: boolean,
})`,
		description:
			"JSON file-based adapter for development and testing. Stores each schema in a separate JSON file under the root directory.",
		docsPath: "/docs/adapters/json",
	},

	// ─── API Plugin ─────────────────────────────────────────────────────────────

	ApiPlugin: {
		signature: `new ApiPlugin<TRole extends string = string>(\n  options: ApiConfig<TRole>,\n)`,
		description:
			"Turns any Datrix instance into a fully-featured REST API. Auto-generates CRUD routes for every schema, handles authentication, and optionally manages file uploads.",
	},

	// ─── Upload ─────────────────────────────────────────────────────────────────

	Upload: {
		signature: `new Upload<TResolutions extends string = string>(\n  options: UploadOptions<TResolutions>,\n)`,
		description:
			"File upload handler. Pass an instance to ApiPlugin via the upload option. Injects a media schema and exposes /upload endpoints automatically.",
	},

	LocalStorageProvider: {
		signature: `new LocalStorageProvider(options: {\n  basePath: string,          // directory to write files into\n  baseUrl: string,           // public URL prefix\n  ensureDirectory?: boolean, // create basePath if missing — default: true\n})`,
		description: "Stores files on the local filesystem.",
	},

	S3StorageProvider: {
		signature: `new S3StorageProvider(options: {\n  bucket: string,\n  region: string,\n  accessKeyId: string,\n  secretAccessKey: string,\n  endpoint?: string,   // custom endpoint for R2 / MinIO\n  pathPrefix?: string, // optional key prefix\n})`,
		description:
			"Stores files in any S3-compatible object storage (AWS S3, R2, MinIO, etc.).",
	},

	// ─── Query serializer ────────────────────────────────────────────────────────

	queryToParams: {
		signature: `queryToParams<T extends DatrixEntry = DatrixRecord>(\n  query: ParsedQuery<T> | undefined,\n): string`,
		description:
			"Serializes a typed ParsedQuery object into a URL query string. Fully typed — accepts the same shape the server parses, keeping client and server query shapes in sync.",
	},

	serializeQuery: {
		signature: `serializeQuery<T extends DatrixEntry = DatrixEntry>(\n  query: ParsedQuery<T>,\n): RawQueryParams`,
		description:
			"Converts a ParsedQuery object into RawQueryParams. Use queryToParams if you need a ready-to-use query string.",
	},
};
