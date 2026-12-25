/**
 * MongoDB Database Adapter
 *
 * Main adapter implementation for MongoDB.
 * Handles connection management, query execution, transactions, and schema operations.
 *
 * Key differences from SQL adapters:
 * - No SQL generation: uses MongoDB native operations (find, insertMany, updateMany, etc.)
 * - Auto-increment IDs: managed via _datrix collection counters (MongoDB has no SERIAL)
 * - Schema-less: ALTER TABLE operations translate to $set/$unset/$rename on all documents
 * - Transactions: require replica set (MongoDB limitation)
 */

import type {
	MongoClient as NativeMongoClient,
	Db,
	ClientSession,
	Collection,
	Document,
	AnyBulkWriteOperation,
} from "mongodb";
import { MongoClient as NativeMongoClientClass } from "mongodb";

import { MongoDBQueryTranslator } from "./query-translator";
import { MongoDBPopulator } from "./populate";
import { MongoClient } from "./mongo-client";
import { resolveNestedWhere } from "./nested-where";
import {
	findDocuments,
	projectRecords,
	selectedFields,
	sortStages,
} from "./find";
import {
	validateFkReferences,
	validateFkReferencesForUpdate,
} from "./fk-validator";
import { applyOnDeleteActions } from "./on-delete";
import { MongoDBExporter } from "./export-import/exporter";
import { MongoDBImporter } from "./export-import/importer";
import type { ExportWriter, ImportReader } from "@datrix/core";
import type {
	MongoDBConfig,
	MongoCountResult,
	MongoFindResult,
	MongoTranslateResult,
	MongoUpsertResult,
} from "./types";
import { COUNTER_KEY_PREFIX } from "./types";
import { getNextIds } from "./helpers";
import {
	createFieldUniqueIndex,
	dropFieldUniqueIndex,
	findDuplicates,
	emptyAsValue,
	uniqueIndexFilter,
} from "./unique-index";
import { fillForeignKey, findRows, readRows } from "./rows";
import { assertExactCollation } from "./collation";
import type { QueryObject, QuerySelectObject } from "@datrix/core";
import type { DatrixEntry } from "@datrix/core";
import type {
	AlterOperation,
	ConnectionState,
	DatabaseAdapter,
	DuplicateSummary,
	GroupCountData,
	QueryMetadata,
	PhysicalIndex,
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
	throwTransactionSavepointNotSupported,
	throwQueryError,
	throwMetaFieldAlreadyExists,
	throwMetaFieldNotFound,
} from "@datrix/core";
import { validateQueryObject } from "@datrix/core";
import type {
	FieldDefinition,
	IndexDefinition,
	ISchemaRegistry,
	SchemaDefinition,
} from "@datrix/core";
import { DATRIX_META_MODEL, DATRIX_META_KEY_PREFIX } from "@datrix/core";
import {
	applyMetaIndexOperation,
	getColumnName,
	getIndexName,
	isUniqueColumn,
	pinIndexNames,
} from "@datrix/core";
import { getSchemaIdKind } from "@datrix/core";
import type { IdValue } from "@datrix/core";

/**
 * Whether an index, or another one on the same columns, has the id in the
 * direction `orderBy` needs. See createIndex for the ones that do not.
 */
function isSortedById(key: Document, keys: ReadonlySet<string>): boolean {
	return "id" in key && keys.has(JSON.stringify({ ...key, id: 1 }));
}

/**
 * MongoDB adapter implementation
 */
export class MongoDBAdapter implements DatabaseAdapter<MongoDBConfig> {
	readonly name = "mongodb";
	readonly migrationLevel = 3;
	readonly config: MongoDBConfig;

	private nativeClient: NativeMongoClient | undefined;
	private db: Db | undefined;
	private state: ConnectionState = "disconnected";
	private _schemas: ISchemaRegistry | undefined;
	private _translator: MongoDBQueryTranslator | undefined;

	constructor(config: MongoDBConfig) {
		this.config = config;
	}

	/**
	 * MongoDB has no native foreign keys — only indexes can be inspected.
	 */
	get inspector(): StructureInspector {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		const db = this.db!;
		const getIndexes = async (
			tableName: string,
		): Promise<readonly PhysicalIndex[]> => {
			const indexes = await db.collection(tableName).indexes();
			const keys = new Set(indexes.map((i) => JSON.stringify(i.key)));
			return indexes.flatMap((i) => {
				const empty = emptyAsValue(i);
				if (!empty) return [];
				const columns = Object.keys(i.key);
				const unique = i.unique ?? false;
				const endsWithId = !unique && columns.at(-1) === "id";
				return {
					name: i.name!,
					fields: endsWithId ? columns.slice(0, -1) : columns,
					unique,
					...(endsWithId && { endsWithId: true as const }),
					...(!unique &&
						!isSortedById(i.key, keys) && { lacksId: true as const }),
					...(empty.length > 0 && { emptyAsValue: empty }),
				};
			});
		};
		return {
			getIndexes,
			// MongoDB lists the indexes of one collection at a time
			getSortIndexes: async (tableNames) =>
				new Map(
					await Promise.all(
						tableNames.map(
							async (name) => [name, await getIndexes(name)] as const,
						),
					),
				),
		};
	}

	private getTranslator(): MongoDBQueryTranslator {
		return this._translator!;
	}

	/**
	 * Get a MongoClient wrapper for operations
	 */
	private createClient<T extends DatrixEntry>(
		session: ClientSession | undefined,
		query: QueryObject<T>,
	): MongoClient<T> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		return new MongoClient(this.db!, session, query);
	}

	/**
	 * Get the _datrix meta collection
	 */
	private getMetaCollection(): Collection<Document> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		return this.db!.collection(DATRIX_META_MODEL);
	}

	// =========================================================================
	// Connection Management
	// =========================================================================

	async connect(schemas: ISchemaRegistry): Promise<void> {
		if (this.state === "connected") return;
		this.state = "connecting";
		this._schemas = schemas;
		this._translator = new MongoDBQueryTranslator(schemas);

		try {
			assertExactCollation(this.config.collation);
			this.nativeClient = new NativeMongoClientClass(this.config.uri, {
				maxPoolSize: this.config.maxPoolSize ?? 10,
				minPoolSize: this.config.minPoolSize ?? 2,
				connectTimeoutMS: this.config.connectTimeoutMS ?? 10000,
				serverSelectionTimeoutMS: this.config.serverSelectionTimeoutMS ?? 5000,
				appName: this.config.appName ?? "datrix",
				...(this.config.tls !== undefined && { tls: this.config.tls }),
				...(this.config.tlsCAFile && { tlsCAFile: this.config.tlsCAFile }),
				...(this.config.replicaSet && { replicaSet: this.config.replicaSet }),
				...(this.config.authSource && { authSource: this.config.authSource }),
			});

			await this.nativeClient.connect();
			this.db = this.nativeClient.db(this.config.database);

			// Verify connection
			await this.db.command({ ping: 1 });
			this.state = "connected";
		} catch (error) {
			this.state = "error";
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "mongodb",
				message: `Failed to connect to MongoDB: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async disconnect(): Promise<void> {
		if (this.state === "disconnected") return;

		try {
			if (this.nativeClient) {
				await this.nativeClient.close();
				this.nativeClient = undefined;
				this.db = undefined;
			}
			this.state = "disconnected";
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwConnectionError({
				adapter: "mongodb",
				message: `Failed to disconnect from MongoDB: ${message}`,
				operation: "disconnect",
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	isConnected(): boolean {
		return this.state === "connected" && this.db !== undefined;
	}

	getConnectionState(): ConnectionState {
		return this.state;
	}

	// =========================================================================
	// Query Execution
	// =========================================================================

	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
		session?: ClientSession,
	): Promise<QueryResult<TResult>> {
		validateQueryObject(query);

		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		const client = this.createClient(session, query);

		try {
			// SELECT with populate
			if (
				query.type === "select" &&
				query.populate &&
				Object.keys(query.populate).length > 0
			) {
				return this.executeWithPopulate<TResult>(query, client);
			}

			const translated = this.getTranslator().translate(query);

			// Resolve nested relation WHERE conditions (cross-collection lookups)
			const resolved = await this.resolveFilterRelations(translated, client);

			switch (resolved.operation) {
				case "find":
					return this.executeFindOp<TResult>(
						resolved as MongoFindResult,
						client,
					);
				case "insertMany":
					return this.executeInsertOp<TResult>(resolved, client);
				case "upsertMany":
					return this.executeUpsertOp<TResult>(resolved, client);
				case "updateMany":
					return this.executeUpdateOp<TResult>(resolved, client);
				case "deleteMany":
					return this.executeDeleteOp<TResult>(resolved, client);
				case "countDocuments":
					return this.executeCountOp<TResult>(resolved, client);
				default:
					throwQueryError({
						adapter: "mongodb",
						message: `Unknown operation: ${(translated as { operation: string }).operation}`,
					});
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			throw this.mapMongoError(error, query);
		}
	}

	private async executeFindOp<TResult extends DatrixEntry>(
		op: MongoFindResult,
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		// MongoDB treats limit(0) as "no limit" — return empty immediately
		if (op.limit === 0) {
			return {
				rows: [] as unknown as readonly TResult[],
				metadata: { rowCount: 0, affectedRows: 0 },
			};
		}

		// distinct/groupBy require a $group stage — aggregation path
		if (op.groupFields && op.groupFields.length > 0) {
			return this.executeGroupedFind(op, client);
		}

		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		const rows = await client.execute(
			`find:${op.collection}`,
			() => findDocuments(collection, op.filter, op, sessionOpts),
			{ filter: op.filter },
		);

		const metadata: QueryMetadata = {
			rowCount: rows.length,
			affectedRows: rows.length,
		};

		return {
			rows: projectRecords(
				rows as unknown as TResult[],
				op.projection && selectedFields(op.projection),
			),
			metadata,
		};
	}

	/**
	 * Execute a `distinct`/`groupBy` select as an aggregation pipeline:
	 * $match → $group on the key fields → $replaceRoot (docs become the group
	 * key) → optional $match (HAVING) → $sort/$skip/$limit → $project.
	 * Semantics mirror the postgres adapter's SELECT DISTINCT / GROUP BY.
	 */
	private async executeGroupedFind<TResult extends DatrixEntry>(
		op: MongoFindResult,
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		const pipeline: Document[] = [];
		if (Object.keys(op.filter).length > 0) {
			pipeline.push({ $match: op.filter });
		}

		const groupId: Record<string, string> = {};
		for (const field of op.groupFields!) {
			groupId[field] = `$${field}`;
		}
		pipeline.push({ $group: { _id: groupId } });
		pipeline.push({ $replaceRoot: { newRoot: "$_id" } });

		if (op.having && Object.keys(op.having).length > 0) {
			pipeline.push({ $match: op.having });
		}
		const sorting = op.order && sortStages(op.order);
		if (sorting) pipeline.push(...sorting.stages);
		if (op.skip !== undefined) pipeline.push({ $skip: op.skip });
		if (op.limit !== undefined) pipeline.push({ $limit: op.limit });
		if (sorting) pipeline.push(...sorting.cleanup);

		if (op.resultFields) {
			const projection: Record<string, number> = { _id: 0 };
			for (const field of op.resultFields) {
				projection[field] = 1;
			}
			pipeline.push({ $project: projection });
		}

		const rows = await client.execute(
			`aggregate:${op.collection}`,
			() => collection.aggregate(pipeline, sessionOpts).toArray(),
			{ pipeline },
		);

		const metadata: QueryMetadata = {
			rowCount: rows.length,
			affectedRows: rows.length,
		};

		return { rows: rows as unknown as readonly TResult[], metadata };
	}

	private async executeInsertOp<TResult extends DatrixEntry>(
		op: {
			readonly collection: string;
			readonly documents: readonly Document[];
		},
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		// Validate FK references (MongoDB has no FK constraints)
		await validateFkReferences(
			op.collection,
			op.documents as readonly Record<string, unknown>[],
			client,
			this._schemas!,
		);

		// Apply schema default values (MongoDB has no DEFAULT constraint)
		const docsWithDefaults = this.applyDefaults(
			op.collection,
			op.documents,
			this._schemas!,
		);

		const metaCollection = this.getMetaCollection();
		const docCount = docsWithDefaults.length;

		// uuid collections: ids are core-generated and already in the documents.
		// int collections: auto-increment ids from the _datrix counters.
		const docsWithIds: Array<Record<string, unknown> & { id: IdValue }> =
			this.isUuidCollection(op.collection)
				? docsWithDefaults.map((doc) => ({
						...doc,
						id: (doc as Record<string, unknown>)["id"] as IdValue,
					}))
				: await (async () => {
						const firstId = await getNextIds(
							metaCollection,
							op.collection,
							docCount,
						);
						return docsWithDefaults.map((doc, index) => ({
							...doc,
							id: firstId + index,
						}));
					})();

		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		await client.execute(
			`insertMany:${op.collection}`,
			() => collection.insertMany(docsWithIds as Document[], sessionOpts),
			{ count: docCount },
		);

		const idRows = docsWithIds.map((doc) => ({ id: doc.id })) as TResult[];
		const metadata: QueryMetadata = {
			rowCount: docCount,
			affectedRows: docCount,
			insertIds: docsWithIds.map((d) => d.id),
		};

		return { rows: idRows, metadata };
	}

	/**
	 * Every row gets an id up front because upserted documents are created by
	 * the server; ids of matched rows are left unused (like a SQL sequence).
	 */
	private async executeUpsertOp<TResult extends DatrixEntry>(
		op: MongoUpsertResult,
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		await validateFkReferences(
			op.collection,
			op.documents as readonly Record<string, unknown>[],
			client,
			this._schemas!,
		);

		const docsWithDefaults = this.applyDefaults(
			op.collection,
			op.documents,
			this._schemas!,
		);
		// uuid: each document already carries its core-generated id
		const uuid = this.isUuidCollection(op.collection);
		const firstId = uuid
			? 0
			: await getNextIds(
					this.getMetaCollection(),
					op.collection,
					docsWithDefaults.length,
				);
		const newId = (doc: Record<string, unknown>, index: number): IdValue =>
			uuid ? (doc["id"] as IdValue) : firstId + index;
		const newIds = docsWithDefaults.map((doc, index) =>
			newId(doc as Record<string, unknown>, index),
		);

		const updateFields = new Set(op.update);
		const conflictFields = new Set(op.conflictOn);
		const filters: Document[] = [];
		const operations: AnyBulkWriteOperation<Document>[] = docsWithDefaults.map(
			(doc, index) => {
				const filter: Document = {};
				const $set: Document = {};
				const $setOnInsert: Document = { id: newIds[index] };
				for (const [key, value] of Object.entries(doc)) {
					if (conflictFields.has(key)) filter[key] = value;
					else if (updateFields.has(key)) $set[key] = value;
					else $setOnInsert[key] = value;
				}
				filters.push(filter);
				return {
					updateOne: {
						filter,
						update:
							Object.keys($set).length > 0
								? { $set, $setOnInsert }
								: { $setOnInsert },
						upsert: true,
					},
				};
			},
		);

		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		const result = await client.execute(
			`bulkWrite:${op.collection}:upsert`,
			() => collection.bulkWrite(operations, { ...sessionOpts, ordered: true }),
			{ count: operations.length },
		);

		const insertedIndexes = new Set(
			Object.keys(result.upsertedIds).map(Number),
		);
		if (op.noReturning) {
			const insertIds = newIds.filter((_, index) => insertedIndexes.has(index));
			return {
				rows: insertIds.map((id) => ({ id })) as TResult[],
				metadata: {
					rowCount: insertIds.length,
					affectedRows: insertIds.length,
					insertIds,
				},
			};
		}
		const matchedFilters = filters.filter(
			(_, index) => !insertedIndexes.has(index),
		);
		const projection: Document = { _id: 0, id: 1 };
		for (const column of op.conflictOn) projection[column] = 1;
		const matchedDocs =
			matchedFilters.length > 0
				? await client.execute(`find:${op.collection}:postUpsert`, () =>
						collection
							.find({ $or: matchedFilters }, { ...sessionOpts, projection })
							.toArray(),
					)
				: [];

		const conflictKey = (doc: Document): string =>
			JSON.stringify(
				op.conflictOn.map((c) =>
					doc[c] instanceof Date ? (doc[c] as Date).getTime() : doc[c],
				),
			);
		const matchedIds = new Map(
			matchedDocs.map((doc) => [conflictKey(doc), doc["id"] as IdValue]),
		);

		const insertIds: IdValue[] = [];
		const ids = filters.map((filter, index) => {
			if (insertedIndexes.has(index)) {
				insertIds.push(newIds[index]!);
				return newIds[index]!;
			}
			return matchedIds.get(conflictKey(filter))!;
		});

		return {
			rows: ids.map((id) => ({ id })) as TResult[],
			metadata: { rowCount: ids.length, affectedRows: ids.length, insertIds },
		};
	}

	private async executeUpdateOp<TResult extends DatrixEntry>(
		op: {
			readonly collection: string;
			readonly filter: Document;
			readonly update: Document;
		},
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		// Validate FK references in $set data (MongoDB has no FK constraints)
		const setData = (op.update as { $set?: Record<string, unknown> }).$set;
		if (setData) {
			await validateFkReferencesForUpdate(
				op.collection,
				setData,
				client,
				this._schemas!,
			);
		}

		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		// Pre-fetch affected IDs (like MySQL adapter - no RETURNING in MongoDB)
		const affectedDocs = await client.execute(
			`find:${op.collection}:preUpdate`,
			() =>
				collection
					.find(op.filter, { ...sessionOpts, projection: { _id: 0, id: 1 } })
					.toArray(),
		);

		await client.execute(
			`updateMany:${op.collection}`,
			() => collection.updateMany(op.filter, op.update, sessionOpts),
			{ filter: op.filter },
		);

		const idRows = affectedDocs.map((doc) => ({ id: doc["id"] })) as TResult[];
		const metadata: QueryMetadata = {
			rowCount: affectedDocs.length,
			affectedRows: affectedDocs.length,
		};

		return { rows: idRows, metadata };
	}

	private async executeDeleteOp<TResult extends DatrixEntry>(
		op: { readonly collection: string; readonly filter: Document },
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		// Pre-fetch IDs to delete (needed for ON DELETE actions)
		const docsToDelete = await client.execute(
			`find:${op.collection}:preDelete`,
			() =>
				collection
					.find(op.filter, { ...sessionOpts, projection: { _id: 0, id: 1 } })
					.toArray(),
		);
		const idsToDelete = docsToDelete.map((d) => d["id"] as number);

		// Apply ON DELETE actions (restrict/setNull/cascade) before deleting
		if (idsToDelete.length > 0) {
			await applyOnDeleteActions(
				op.collection,
				idsToDelete,
				client,
				this._schemas!,
			);
		}

		await client.execute(
			`deleteMany:${op.collection}`,
			() => collection.deleteMany(op.filter, sessionOpts),
			{ filter: op.filter },
		);

		// Contract §3: delete must return the deleted rows. We already
		// pre-fetched their ids above (needed for ON DELETE actions) — reuse
		// them instead of returning an empty array.
		const idRows = docsToDelete.map((doc) => ({ id: doc["id"] })) as TResult[];

		const metadata: QueryMetadata = {
			rowCount: docsToDelete.length,
			affectedRows: docsToDelete.length,
		};

		return { rows: idRows, metadata };
	}

	private async executeCountOp<TResult extends DatrixEntry>(
		op: MongoCountResult,
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		const collection = client.getCollection(op.collection);
		const sessionOpts = client.sessionOptions();

		// GROUP BY count: $group + $sum per group. Contract parity with the
		// postgres/mysql adapters — grouped counts populate
		// metadata.countMany (one entry per group), not metadata.count.
		if (op.groupBy && op.groupBy.length > 0) {
			const pipeline: Document[] = [];
			if (Object.keys(op.filter).length > 0) {
				pipeline.push({ $match: op.filter });
			}

			const groupId: Record<string, string> = {};
			for (const field of op.groupBy) {
				groupId[field] = `$${field}`;
			}
			pipeline.push({ $group: { _id: groupId, count: { $sum: 1 } } });
			// Flatten so HAVING can match on plain group-field names.
			pipeline.push({
				$replaceRoot: {
					newRoot: { $mergeObjects: ["$_id", { count: "$count" }] },
				},
			});
			if (op.having && Object.keys(op.having).length > 0) {
				pipeline.push({ $match: op.having });
			}

			const groups = await client.execute(
				`aggregate:${op.collection}`,
				() => collection.aggregate(pipeline, sessionOpts).toArray(),
				{ pipeline },
			);

			const metadata: QueryMetadata = {
				rowCount: 0,
				affectedRows: 0,
				countMany: groups as unknown as GroupCountData[],
			};

			return { rows: [] as unknown as readonly TResult[], metadata };
		}

		const count = await client.execute(
			`countDocuments:${op.collection}`,
			() => collection.countDocuments(op.filter, sessionOpts),
			{ filter: op.filter },
		);

		const metadata: QueryMetadata = {
			rowCount: 0,
			affectedRows: 0,
			count,
		};

		return { rows: [] as unknown as readonly TResult[], metadata };
	}

	/**
	 * Execute query with populate
	 */
	private async executeWithPopulate<TResult extends DatrixEntry>(
		query: QuerySelectObject<TResult>,
		client: MongoClient<TResult>,
	): Promise<QueryResult<TResult>> {
		// The populate strategies bypass the grouped-find aggregation path —
		// never silently ignore these clauses (contract §4).
		if (
			query.distinct ||
			(query.groupBy && query.groupBy.length > 0) ||
			query.having
		) {
			throwQueryError({
				adapter: "mongodb",
				message:
					"distinct/groupBy/having cannot be combined with populate in the mongodb adapter",
			});
		}

		// MongoDB treats limit(0) as "no limit" (batched strategy) and the
		// lookup strategy would push { $limit: 0 }, which is a server error —
		// short-circuit the same way executeFindOp already does.
		if (query.limit === 0) {
			return {
				rows: [] as unknown as readonly TResult[],
				metadata: { rowCount: 0, affectedRows: 0 },
			};
		}

		const populator = new MongoDBPopulator(
			client,
			this._schemas!,
			this._translator!,
		);

		const translated = this.getTranslator().translate(query) as MongoFindResult;
		const resolved = (await this.resolveFilterRelations(
			translated,
			client,
		)) as MongoFindResult;
		const rows = await populator.populate(
			query,
			resolved.filter,
			resolved.projection,
			resolved.order,
		);

		const metadata: QueryMetadata = {
			rowCount: rows.length,
			affectedRows: rows.length,
		};

		return {
			rows: projectRecords(
				rows,
				resolved.projection && selectedFields(resolved.projection),
				query.populate,
			),
			metadata,
		};
	}

	/**
	 * Apply schema default values to insert documents.
	 * MongoDB has no DEFAULT constraint, so we inject defaults here.
	 */
	/**
	 * Whether the collection's primary key is a core-generated uuid
	 */
	private isUuidCollection(collection: string): boolean {
		const modelName = this._schemas?.findModelByTableName(collection);
		const schema = modelName ? this._schemas!.get(modelName) : undefined;
		return schema !== undefined && getSchemaIdKind(schema) === "uuid";
	}

	private applyDefaults(
		collection: string,
		documents: readonly Document[],
		schemaRegistry: ISchemaRegistry,
	): Document[] {
		const modelName = schemaRegistry.findModelByTableName(collection);
		if (!modelName) return documents as Document[];
		const schema = schemaRegistry.get(modelName);
		if (!schema) return documents as Document[];

		// Collect field defaults and nullable fields.
		// SQL databases store NULL for missing optional columns and apply DEFAULT
		// constraints automatically. MongoDB has neither, so we do both here.
		const fieldDefaults: Record<string, unknown> = {};
		for (const [fieldName, field] of Object.entries(schema.fields)) {
			if (field.type === "relation") continue;
			if (field.hidden) continue;
			if (fieldName === "id") continue;
			if (field.default !== undefined) {
				fieldDefaults[fieldName] = field.default;
			} else if (!field.required) {
				fieldDefaults[fieldName] = null;
			}
		}

		if (Object.keys(fieldDefaults).length === 0) return documents as Document[];

		// Mutate objects in-place to avoid high memory allocation in bulk inserts
		const mutableDocs = documents as Document[];
		for (const doc of mutableDocs) {
			for (const [fieldName, defaultValue] of Object.entries(fieldDefaults)) {
				if (!Object.hasOwn(doc, fieldName)) {
					doc[fieldName] = defaultValue;
				}
			}
		}

		return mutableDocs;
	}

	/**
	 * Resolve nested relation conditions in translated query filter.
	 * Only applies to operations that have a filter (find, count, update, delete).
	 */
	private async resolveFilterRelations<TResult extends DatrixEntry>(
		translated: MongoTranslateResult,
		client: MongoClient<TResult>,
	): Promise<MongoTranslateResult> {
		if (!("filter" in translated) || !translated.filter) return translated;

		const filterKeys = Object.keys(translated.filter);
		if (filterKeys.length === 0) return translated;

		const resolvedFilter = await resolveNestedWhere(
			translated.filter,
			translated.collection,
			client,
			this._schemas!,
		);

		return { ...translated, filter: resolvedFilter } as MongoTranslateResult;
	}

	/**
	 * Map MongoDB errors to DatrixAdapterError
	 */
	private mapMongoError<TResult extends DatrixEntry>(
		error: unknown,
		query?: QueryObject<TResult>,
	): DatrixAdapterError {
		if (error instanceof DatrixAdapterError) return error;

		const message = error instanceof Error ? error.message : String(error);
		const mongoError = error as { code?: number; codeName?: string };

		const datrixCode =
			mongoError.code === 11000 || mongoError.code === 11001
				? ("ADAPTER_UNIQUE_CONSTRAINT" as const)
				: ("ADAPTER_QUERY_ERROR" as const);

		return new DatrixAdapterError(`Query execution failed: ${message}`, {
			adapter: "mongodb",
			code: datrixCode,
			operation: "query",
			context: {
				...(query && { query: { type: query.type, table: query.table } }),
				...(mongoError.code !== undefined && { mongoCode: mongoError.code }),
				...(mongoError.codeName && { mongoCodeName: mongoError.codeName }),
			},
			cause: error instanceof Error ? error : undefined,
		});
	}

	// =========================================================================
	// Raw Query
	// =========================================================================

	async executeRawQuery<TResult extends DatrixEntry>(
		sql: string,
		_params: readonly unknown[],
		session?: ClientSession,
	): Promise<QueryResult<TResult>> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		const client = this.createClient(session, {
			type: "rawQuery",
			table: "raw",
			operation: "raw",
		} as unknown as QueryObject);

		try {
			// Interpret "sql" as a JSON command for MongoDB
			const command = JSON.parse(sql) as Document;
			const sessionOpts = client.sessionOptions();
			const result = await client.execute(
				"rawCommand",
				() => this.db!.command(command, sessionOpts),
				{ command },
			);

			const rows =
				(result as { cursor?: { firstBatch?: Document[] } })?.cursor
					?.firstBatch ?? [];

			const metadata: QueryMetadata = {
				rowCount: rows.length,
				affectedRows: rows.length,
			};

			return { rows: rows as unknown as readonly TResult[], metadata };
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			throw this.mapMongoError(error);
		}
	}

	// =========================================================================
	// Transaction
	// =========================================================================

	async beginTransaction(): Promise<Transaction> {
		if (!this.nativeClient || !this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			const session = this.nativeClient!.startSession();
			session.startTransaction();

			const transaction = new MongoDBTransaction(
				session,
				this,
				`tx_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
			);

			return transaction;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mongodb",
				message: `Failed to begin transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	// =========================================================================
	// Schema Operations
	// =========================================================================

	async createTable(
		schema: SchemaDefinition,
		_session?: ClientSession,
		options?: {
			/**
			 * Set to true when called from the importer.
			 * Skips upsertSchemaMeta so the importer can restore _datrix data as-is.
			 */
			isImport?: boolean;
		},
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			// Create collection
			await this.db!.createCollection(schema.tableName!, {
				...(this.config.collation &&
					schema.name !== DATRIX_META_MODEL && {
						collation: this.config.collation,
					}),
			});

			// _datrix is a key/value meta collection - index on `key`, not `id`
			const collection = this.db!.collection(schema.tableName!);
			if (schema.name === DATRIX_META_MODEL) {
				await collection.createIndex({ key: 1 }, { unique: true });
			} else {
				// Regular collections get unique index on auto-increment `id`
				await collection.createIndex({ id: 1 }, { unique: true });
			}

			for (const [column, field] of Object.entries(schema.fields)) {
				if (schema.name !== DATRIX_META_MODEL && isUniqueColumn(field)) {
					await createFieldUniqueIndex(collection, column, field);
				}
			}

			// Create indexes defined in schema
			if (schema.indexes) {
				for (const index of schema.indexes) {
					await this.createIndex(schema.tableName!, index, schema);
				}
			}

			// Track schema in _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport) {
				if (schema.name !== DATRIX_META_MODEL) {
					const metaExists = await this.tableExists(DATRIX_META_MODEL);
					if (!metaExists) {
						throwMigrationError({
							adapter: "mongodb",
							message: `Cannot create collection '${schema.name}': '${DATRIX_META_MODEL}' collection does not exist yet. Create '${DATRIX_META_MODEL}' first.`,
						});
					}
				}

				await this.upsertSchemaMeta(schema);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to create collection '${schema.name}': ${message}`,
				table: schema.tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async dropTable(
		tableName: string,
		_session?: ClientSession,
		options?: { isImport?: boolean },
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			await this.db!.collection(tableName).drop();

			// Remove schema from _datrix (skip during import — _datrix data will be restored as-is)
			if (!options?.isImport && tableName !== DATRIX_META_MODEL) {
				const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
				const metaCollection = this.getMetaCollection();
				await metaCollection.deleteOne({ key: metaKey });

				// Remove counter
				const counterKey = `${COUNTER_KEY_PREFIX}${tableName}`;
				await metaCollection.deleteOne({ key: counterKey });
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to drop collection '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async renameTable(
		from: string,
		to: string,
		_session?: ClientSession,
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			await this.db!.collection(from).rename(to);

			// Update key in _datrix
			if (from !== DATRIX_META_MODEL && to !== DATRIX_META_MODEL) {
				const metaCollection = this.getMetaCollection();
				const oldKey = `${DATRIX_META_KEY_PREFIX}${from}`;
				const newKey = `${DATRIX_META_KEY_PREFIX}${to}`;
				await metaCollection.updateOne(
					{ key: oldKey },
					{ $set: { key: newKey } },
				);

				// The `key` was just updated, but the JSON stored in `value` still
				// contains the stale tableName from before the rename. Patch it so
				// getTableSchema(to) doesn't return a schema pointing at `from`
				// forever (which would make migration diffing see a phantom rename).
				const renamedDoc = await metaCollection.findOne({ key: newKey });
				if (renamedDoc) {
					const renamedSchema = JSON.parse(
						renamedDoc["value"] as string,
					) as SchemaDefinition;
					if (renamedSchema.tableName !== to) {
						const patchedSchema: SchemaDefinition = {
							...renamedSchema,
							tableName: to,
							...(renamedSchema.indexes && {
								indexes: pinIndexNames(from, renamedSchema.indexes),
							}),
						};
						await metaCollection.updateOne(
							{ key: newKey },
							{
								$set: {
									value: JSON.stringify(patchedSchema),
									updatedAt: new Date(),
								},
							},
						);
					}
				}

				// Rename counter key
				const oldCounterKey = `${COUNTER_KEY_PREFIX}${from}`;
				const newCounterKey = `${COUNTER_KEY_PREFIX}${to}`;
				await metaCollection.updateOne(
					{ key: oldCounterKey },
					{ $set: { key: newCounterKey } },
				);

				// Other stored schemas may reference the renamed collection via
				// `fields.*.references.table` — patch those too, otherwise they
				// keep pointing at a collection name that no longer exists.
				await this.patchStaleReferences(metaCollection, from, to);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to rename collection '${from}' to '${to}': ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Scan every stored schema in `_datrix` and patch any FK
	 * `fields.*.references.table` value that still points at the old
	 * collection name after a rename, writing back only when changed.
	 */
	private async patchStaleReferences(
		metaCollection: Collection<Document>,
		from: string,
		to: string,
	): Promise<void> {
		const docs = await metaCollection
			.find({ key: { $regex: `^${DATRIX_META_KEY_PREFIX}` } })
			.toArray();

		for (const doc of docs) {
			const schema = JSON.parse(doc["value"] as string) as SchemaDefinition;
			let changed = false;

			// The schema was just parsed from JSON, so it is a plain mutable
			// object at runtime even though SchemaDefinition types it readonly.
			for (const fieldDef of Object.values(schema.fields)) {
				const numField = fieldDef as unknown as {
					references?: { table?: string };
				};
				if (numField.references && numField.references.table === from) {
					numField.references.table = to;
					changed = true;
				}
			}

			if (changed) {
				await metaCollection.updateOne(
					{ key: doc["key"] as string },
					{
						$set: {
							value: JSON.stringify(schema),
							updatedAt: new Date(),
						},
					},
				);
			}
		}
	}

	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
		session?: ClientSession,
		/** Receives index changes, which cannot run inside a transaction */
		runAfterCommit?: (change: () => Promise<void>) => void,
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			const collection = this.db!.collection(tableName);
			// updateMany/findOne/updateOne fully support sessions (unlike
			// collection DDL, which MongoDB genuinely can't run in a
			// transaction) — thread it through so a migration rollback also
			// undoes the document rewrites below.
			const sessionOpts = session ? { session } : {};
			const indexChanges: (() => Promise<void>)[] = [];
			// Fields as they are after the operations handled so far
			const stored = await this.readSchemaMeta(tableName, session);
			const fields: Record<string, FieldDefinition | undefined> = {
				...stored?.fields,
			};
			const affectedIndexes = this.findAffectedIndexes(
				tableName,
				stored,
				operations,
			);
			const updateUnique = (
				column: string,
				before: FieldDefinition | undefined,
				after: FieldDefinition | undefined,
			): void => {
				if (after && isUniqueColumn(after)) {
					indexChanges.push(() =>
						createFieldUniqueIndex(collection, column, after),
					);
				} else if (isUniqueColumn(before)) {
					indexChanges.push(() => dropFieldUniqueIndex(collection, column));
				}
				fields[column] = after;
			};

			for (const op of operations) {
				switch (op.type) {
					case "addColumn": {
						// Set default value on all existing documents
						const defaultVal = op.definition.default ?? null;
						await collection.updateMany(
							{},
							{ $set: { [op.column]: defaultVal } },
							sessionOpts,
						);
						updateUnique(op.column, undefined, op.definition);
						break;
					}
					case "dropColumn": {
						await collection.updateMany(
							{},
							{ $unset: { [op.column]: "" } },
							sessionOpts,
						);
						updateUnique(op.column, fields[op.column], undefined);
						break;
					}
					case "modifyColumn": {
						updateUnique(op.column, fields[op.column], op.newDefinition);
						break;
					}
					case "renameColumn": {
						const blocking = (await collection.indexes()).filter(
							(index) => index.unique && emptyAsValue(index)?.includes(op.from),
						);
						if (blocking.length === 0) {
							await collection.updateMany(
								{},
								{ $rename: { [op.from]: op.to } },
								sessionOpts,
							);
						} else {
							// To this index, documents without the old name would be
							// equal. It cannot be dropped in a transaction, so the old
							// name has to stay as long as it exists.
							await collection.updateMany(
								{},
								[{ $set: { [op.to]: `$${op.from}` } }],
								sessionOpts,
							);
							indexChanges.push(async () => {
								for (const { name } of blocking) {
									await this.dropPhysicalIndex(collection, name!);
								}
								await collection.updateMany({}, { $unset: { [op.from]: "" } });
							});
						}
						const field = fields[op.from];
						updateUnique(op.to, undefined, field);
						updateUnique(op.from, field, undefined);
						break;
					}
					case "setUnique":
						updateUnique(op.column, undefined, fields[op.column]);
						break;
					case "fillForeignKey":
						await fillForeignKey(collection, op, sessionOpts);
						break;
				}
			}

			for (const change of indexChanges) {
				if (runAfterCommit) runAfterCommit(change);
				else await change();
			}

			// Update schema in _datrix
			if (tableName !== DATRIX_META_MODEL) {
				await this.applyOperationsToMetaSchema(tableName, operations, session);
			}

			for (const indexName of affectedIndexes) {
				const change = () => this.rebuildIndex(tableName, indexName);
				if (runAfterCommit) runAfterCommit(change);
				else await change();
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to alter collection '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Recorded indexes that have to be created again after a change of columns:
	 * unique ones that need another filter, and those recorded by the name of a
	 * relation whose column is renamed. In SQL databases they adapt by
	 * themselves. Core takes care of the others, which it sees change.
	 */
	private findAffectedIndexes(
		tableName: string,
		stored: SchemaDefinition | undefined,
		operations: readonly AlterOperation[],
	): readonly string[] {
		if (!stored?.indexes) return [];
		const fields = { ...stored.fields };
		const renamed = new Set<string>();
		for (const op of operations) {
			if (op.type === "modifyColumn") fields[op.column] = op.newDefinition;
			if (op.type === "renameColumn") renamed.add(op.from);
		}
		return stored.indexes
			.filter((index) => {
				const columns = index.fields.map((name) =>
					getColumnName(stored.fields, name),
				);
				return (
					columns.some(
						(column, i) => renamed.has(column) && column !== index.fields[i],
					) ||
					(index.unique === true &&
						JSON.stringify(uniqueIndexFilter(columns, stored)) !==
							JSON.stringify(uniqueIndexFilter(columns, { ...stored, fields })))
				);
			})
			.map((index) => getIndexName(tableName, index));
	}

	/** A missing index is not an error */
	private async dropPhysicalIndex(
		collection: Collection<Document>,
		indexName: string,
	): Promise<void> {
		try {
			await collection.dropIndex(indexName);
		} catch (error) {
			// 27 = IndexNotFound
			if ((error as { code?: unknown }).code !== 27) throw error;
		}
	}

	/** Create an index again as `_datrix` describes it now */
	private async rebuildIndex(
		tableName: string,
		indexName: string,
	): Promise<void> {
		const schema = await this.readSchemaMeta(tableName);
		const index = schema?.indexes?.find(
			(i) => getIndexName(tableName, i) === indexName,
		);
		if (!index) return;
		await this.dropPhysicalIndex(this.db!.collection(tableName), indexName);
		await this.createIndex(tableName, index, schema);
	}

	async findDuplicates(
		tableName: string,
		columns: readonly string[],
		sampleSize: number,
	): Promise<DuplicateSummary> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		return findDuplicates(this.db!, tableName, columns, sampleSize);
	}

	async findRows(
		tableName: string,
		filter: RowFilter,
		sampleSize: number,
	): Promise<RowSummary> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		return findRows(this.db!, tableName, filter, sampleSize);
	}

	async readRows(
		tableName: string,
		columns: readonly string[],
		after: IdValue | undefined,
		limit: number,
	): Promise<readonly Readonly<Record<string, unknown>>[]> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}
		return readRows(this.db!, tableName, columns, after, limit);
	}

	/**
	 * Add index and record it in `_datrix`
	 */
	async addIndex(
		tableName: string,
		index: IndexDefinition,
		schema?: SchemaDefinition,
		_session?: ClientSession,
	): Promise<void> {
		if (tableName === DATRIX_META_MODEL) {
			return this.createIndex(tableName, index, schema);
		}
		await this.createIndex(
			tableName,
			index,
			schema ?? (await this.getTableSchema(tableName)) ?? undefined,
		);
		await this.applyOperationsToMetaSchema(tableName, [
			{ type: "addMetaIndex", index },
		]);
	}

	/**
	 * Create the physical index
	 */
	private async createIndex(
		tableNameParam: string,
		index: IndexDefinition,
		schema: SchemaDefinition | undefined,
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			const collection = this.db!.collection(tableNameParam);
			const indexName = getIndexName(tableNameParam, index);

			// Map relation fields to their foreign keys
			const mappedFields = index.fields.map((fieldName) =>
				getColumnName(schema?.fields, fieldName),
			);

			const indexSpec: Record<string, 1 | -1> = {};
			for (const field of mappedFields) {
				indexSpec[field] = 1;
			}
			// Core sorts records with equal values by id, which the index has to
			// contain for that. SQL databases do not need it: InnoDB adds the
			// primary key by itself, and PostgreSQL sorts only the equal ones.
			if (!index.unique) indexSpec["id"] = 1;

			const filter = index.unique
				? uniqueIndexFilter(mappedFields, schema)
				: undefined;
			const options = {
				unique: index.unique ?? false,
				name: indexName,
				...(filter && { partialFilterExpression: filter }),
			};
			try {
				await collection.createIndex(indexSpec, options);
			} catch (error) {
				// 85 = IndexOptionsConflict: `["no"]` and `["no", "id"]` are the same
				// index here. The other one serves `orderBy`, this one has to differ.
				if (index.unique || (error as { code?: unknown }).code !== 85) {
					throw error;
				}
				await collection.createIndex({ ...indexSpec, id: -1 }, options);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to add index on collection '${tableNameParam}': ${message}`,
				table: tableNameParam,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	/**
	 * Drop index and forget it in `_datrix`. A missing index is not an error.
	 */
	async dropIndex(
		tableName: string,
		indexName: string,
		_session?: ClientSession,
	): Promise<void> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			await this.dropPhysicalIndex(this.db!.collection(tableName), indexName);

			if (tableName !== DATRIX_META_MODEL) {
				await this.applyOperationsToMetaSchema(tableName, [
					{ type: "dropMetaIndex", indexName },
				]);
			}
		} catch (error) {
			if (error instanceof DatrixAdapterError) throw error;
			const message = error instanceof Error ? error.message : String(error);
			throwMigrationError({
				adapter: "mongodb",
				message: `Failed to drop index '${indexName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	// =========================================================================
	// Introspection
	// =========================================================================

	async getTables(): Promise<readonly string[]> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			const collections = await this.db!.listCollections().toArray();
			return collections.map((c) => c.name).sort();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "mongodb",
				message: `Failed to get collections: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async getTableSchema(tableName: string): Promise<SchemaDefinition | null> {
		if (!this.db) {
			throwNotConnected({ adapter: "mongodb" });
		}

		try {
			const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
			const metaCollection = this.getMetaCollection();
			const doc = await metaCollection.findOne({ key: metaKey });

			if (!doc) return null;

			return JSON.parse(doc["value"] as string) as SchemaDefinition;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwIntrospectionError({
				adapter: "mongodb",
				message: `Failed to get collection schema for '${tableName}': ${message}`,
				table: tableName,
				cause: error instanceof Error ? error : undefined,
			});
		}
	}

	async tableExists(tableName: string): Promise<boolean> {
		if (!this.db) return false;

		try {
			const collections = await this.db
				.listCollections({ name: tableName })
				.toArray();
			return collections.length > 0;
		} catch {
			return false;
		}
	}

	// =========================================================================
	// Meta Schema Helpers
	// =========================================================================

	private async readSchemaMeta(
		tableName: string,
		session?: ClientSession,
	): Promise<SchemaDefinition | undefined> {
		const doc = await this.getMetaCollection().findOne(
			{ key: `${DATRIX_META_KEY_PREFIX}${tableName}` },
			session ? { session } : {},
		);
		return doc ? JSON.parse(doc["value"] as string) : undefined;
	}

	private async upsertSchemaMeta(schema: SchemaDefinition): Promise<void> {
		const metaCollection = this.getMetaCollection();
		const metaKey = `${DATRIX_META_KEY_PREFIX}${schema.tableName ?? schema.name}`;
		const metaValue = JSON.stringify(schema);
		const now = new Date();

		await metaCollection.updateOne(
			{ key: metaKey },
			{
				$set: { key: metaKey, value: metaValue, updatedAt: now },
				$setOnInsert: { createdAt: now },
			},
			{ upsert: true },
		);
	}

	async exportData(writer: ExportWriter): Promise<void> {
		await new MongoDBExporter(this.db!, this).export(writer);
	}

	async importData(reader: ImportReader): Promise<void> {
		await new MongoDBImporter(this.db!, this).import(reader);
	}

	private async applyOperationsToMetaSchema(
		tableName: string,
		operations: readonly AlterOperation[],
		session?: ClientSession,
	): Promise<void> {
		const metaCollection = this.getMetaCollection();
		const metaKey = `${DATRIX_META_KEY_PREFIX}${tableName}`;
		const sessionOpts = session ? { session } : {};
		const doc = await metaCollection.findOne({ key: metaKey }, sessionOpts);

		if (!doc) {
			throwMigrationError({
				adapter: "mongodb",
				message: `Schema meta for collection '${tableName}' not found in _datrix`,
				table: tableName,
			});
		}

		const schema = JSON.parse(doc!["value"] as string) as SchemaDefinition;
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
							adapter: "mongodb",
							field: op.field,
							table: tableName,
						});
					}
					fields[op.field] = op.definition;
					break;
				case "dropMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "mongodb",
							field: op.field,
							table: tableName,
						});
					}
					delete fields[op.field];
					break;
				case "modifyMetaField":
					if (fields[op.field] === undefined) {
						throwMetaFieldNotFound({
							adapter: "mongodb",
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
		await metaCollection.updateOne(
			{ key: metaKey },
			{ $set: { value: updatedValue, updatedAt: new Date() } },
			sessionOpts,
		);
	}
}

// =============================================================================
// Transaction
// =============================================================================

/**
 * MongoDB transaction implementation
 *
 * Uses ClientSession for transaction management.
 * Delegates query execution to adapter's executeQuery with the session.
 */
class MongoDBTransaction implements Transaction {
	readonly id: string;
	private session: ClientSession;
	private adapter: MongoDBAdapter;
	private committed = false;
	private rolledBack = false;
	private aborted = false;
	/**
	 * createIndex/dropIndex (also those of unique fields) queued here instead
	 * of running immediately — see addIndex/dropIndex below for why.
	 */
	private pendingIndexOps: Array<() => Promise<void>> = [];

	constructor(session: ClientSession, adapter: MongoDBAdapter, id: string) {
		this.session = session;
		this.adapter = adapter;
		this.id = id;
	}

	async executeQuery<TResult extends DatrixEntry>(
		query: QueryObject<TResult>,
	): Promise<QueryResult<TResult>> {
		if (this.committed || this.rolledBack) {
			throwQueryError({
				adapter: "mongodb",
				message: "Transaction already completed",
				query: query as QueryObject,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "mongodb",
				message:
					"Transaction is aborted, commands ignored until end of transaction block",
				query: query as QueryObject,
			});
		}

		try {
			return await this.adapter.executeQuery<TResult>(query, this.session);
		} catch (error) {
			this.aborted = true;
			throw error;
		}
	}

	async executeRawQuery<TResult extends DatrixEntry>(
		sql: string,
		params: readonly unknown[],
	): Promise<QueryResult<TResult>> {
		if (this.committed || this.rolledBack) {
			throwQueryError({
				adapter: "mongodb",
				message: "Transaction already completed",
				sql,
			});
		}

		if (this.aborted) {
			throwQueryError({
				adapter: "mongodb",
				message:
					"Transaction is aborted, commands ignored until end of transaction block",
				sql,
			});
		}

		try {
			return await this.adapter.executeRawQuery<TResult>(
				sql,
				params,
				this.session,
			);
		} catch (error) {
			this.aborted = true;
			throw error;
		}
	}

	async commit(): Promise<void> {
		if (this.committed) {
			throwTransactionError({
				adapter: "mongodb",
				message: "Transaction already committed",
			});
		}
		if (this.rolledBack) {
			throwTransactionError({
				adapter: "mongodb",
				message: "Transaction already rolled back",
			});
		}

		try {
			await this.session.commitTransaction();
			this.committed = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mongodb",
				message: `Failed to commit transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		} finally {
			await this.session.endSession();
		}

		// Run queued createIndex/dropIndex now that the transaction session
		// that held the collection lock is closed (see addIndex/dropIndex).
		const ops = this.pendingIndexOps;
		this.pendingIndexOps = [];
		for (const op of ops) {
			await op();
		}
	}

	async rollback(): Promise<void> {
		if (this.committed) {
			throwTransactionError({
				adapter: "mongodb",
				message: "Transaction already committed",
			});
		}
		if (this.rolledBack) {
			throwTransactionError({
				adapter: "mongodb",
				message: "Transaction already rolled back",
			});
		}

		// A rolled-back transaction never applies its queued DDL.
		this.pendingIndexOps = [];

		try {
			await this.session.abortTransaction();
			this.rolledBack = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throwTransactionError({
				adapter: "mongodb",
				message: `Failed to rollback transaction: ${message}`,
				cause: error instanceof Error ? error : undefined,
			});
		} finally {
			await this.session.endSession();
		}
	}

	async savepoint(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "mongodb" });
	}

	async rollbackTo(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "mongodb" });
	}

	async release(_name: string): Promise<void> {
		throwTransactionSavepointNotSupported({ adapter: "mongodb" });
	}

	/**
	 * MongoDB cannot create/drop/rename collections inside a multi-document
	 * transaction. DDL operations run without the session.
	 */
	async createTable(schema: SchemaDefinition): Promise<void> {
		return this.adapter.createTable(schema);
	}

	async dropTable(tableName: string): Promise<void> {
		return this.adapter.dropTable(tableName);
	}

	async renameTable(from: string, to: string): Promise<void> {
		return this.adapter.renameTable(from, to);
	}

	async alterTable(
		tableName: string,
		operations: readonly AlterOperation[],
	): Promise<void> {
		return this.adapter.alterTable(
			tableName,
			operations,
			this.session,
			(change) => this.pendingIndexOps.push(change),
		);
	}

	/**
	 * createIndex/dropIndex are not transaction-safe operations in MongoDB
	 * either — same reason createTable/dropTable/renameTable run without the
	 * session above. Unlike those, the runner interleaves index ops with
	 * other in-tx operations (e.g. alterTable) on the same collection within
	 * a single migration, so running createIndex immediately deadlocks: it
	 * waits on the lock the still-open transaction holds, while that
	 * transaction's commit is waiting for this call to return. Queue the op
	 * instead and run it once commit() has closed the session.
	 */
	async addIndex(tableName: string, index: IndexDefinition): Promise<void> {
		this.pendingIndexOps.push(() => this.adapter.addIndex(tableName, index));
	}

	async dropIndex(tableName: string, indexName: string): Promise<void> {
		this.pendingIndexOps.push(() =>
			this.adapter.dropIndex(tableName, indexName),
		);
	}
}

/**
 * Create MongoDB adapter
 */
export function createMongoDBAdapter(config: MongoDBConfig): MongoDBAdapter {
	return new MongoDBAdapter(config);
}
