/**
 * CRUD Operations Mixin
 *
 * Provides database CRUD (Create, Read, Update, Delete) operations.
 * This class encapsulates all data manipulation logic.
 */

import { GroupCountData } from "../types/adapter";
import { Session } from "../session";
import {
	ISchemaRegistry,
	DatrixEntry,
	DatrixId,
	DatrixRecord,
} from "../types/core/schema";
import { WhereClause } from "../types/core/query-builder";
import { Dispatcher } from "../dispatcher";
import {
	IRawCrud,
	RawCrudOptions,
	RawFindManyOptions,
	RawCountManyOptions,
	RawUpsertOptions,
	FallbackInput,
} from "../types/core";
import {
	selectFrom,
	countFrom,
	insertInto,
	updateTable,
	upsertInto,
	deleteFrom,
} from "../query-builder";
import { QueryExecutor } from "../query-executor/executor";
import { throwRecordNotFound } from "../query-executor/error-helper";

/**
 * CRUD Operations Class
 *
 * Handles all database CRUD operations with type-safe query building.
 * Uses QueryExecutor for INSERT/UPDATE operations with relation processing.
 * Implements IRawCrud interface.
 */
export class CrudOperations implements IRawCrud {
	private readonly executor: QueryExecutor;

	constructor(
		private readonly schemas: ISchemaRegistry,
		session: Session,
		private readonly getDispatcher: (() => Dispatcher) | null = null,
	) {
		// QueryExecutor handles validation, timestamps, and recursive relations
		this.executor = new QueryExecutor(
			schemas,
			session,
			getDispatcher || (() => ({}) as Dispatcher), // Dummy dispatcher if null
			this,
		);
	}

	/**
	 * Find one record by criteria
	 *
	 * **NEW:** Now supports type-safe nested relation WHERE queries!
	 *
	 * @param model - Model name (e.g., 'User')
	 * @param where - Filter criteria (now supports nested relations)
	 * @param options - Query options (select, populate)
	 * @returns Record or null if not found
	 *
	 * @example
	 * ```ts
	 * // Basic WHERE
	 * const user = await crud.findOne('User', { email: 'test@example.com' });
	 *
	 * // Nested relation WHERE
	 * const post = await crud.findOne('Post', {
	 *   title: { $like: 'Hello%' },
	 *   author: {  // ✅ NEW: Nested WHERE on relations!
	 *     verified: { $eq: true },
	 *     company: {
	 *       country: { name: { $eq: 'Turkey' } }
	 *     }
	 *   }
	 * });
	 *
	 * // With type safety
	 * type Post = { id: number; title: string; author: Relation<User>; };
	 * const typedPost = await crud.findOne<Post>('Post', {
	 *   author: { name: { $like: 'John%' } }  // ✅ Type-checked
	 * });
	 * ```
	 */
	async findOne<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T | null> {
		const builder = selectFrom<T>(model, this.schemas).where(where).limit(1);

		if (options?.select) {
			builder.select(options.select);
		}
		if (options?.populate) {
			builder.populate(options.populate);
		}

		const query = builder.build();

		const results = await this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			action: "findOne",
		});

		return results[0] || null;
	}

	/**
	 * Find one record by ID
	 *
	 * @param model - Model name
	 * @param id - Record ID
	 * @param options - Query options
	 * @returns Record or null
	 *
	 * @example
	 * ```ts
	 * const user = await crud.findById('User', '123');
	 * ```
	 */
	async findById<T extends DatrixEntry = DatrixRecord>(
		model: string,
		id: DatrixId,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T | null> {
		return this.findOne<T>(model, { id } as WhereClause<T>, options);
	}

	/**
	 * Find multiple records
	 *
	 * **NEW:** Now supports type-safe nested relation WHERE queries!
	 *
	 * @param model - Model name
	 * @param options - Query options (with nested relation WHERE support)
	 * @returns Array of records
	 *
	 * @example
	 * ```ts
	 * // Basic query
	 * const users = await crud.findMany('User', {
	 *   where: { role: 'admin' },
	 *   limit: 10,
	 *   orderBy: [{ field: 'createdAt', direction: 'desc' }]
	 * });
	 *
	 * // With nested relation WHERE
	 * const posts = await crud.findMany('Post', {
	 *   where: {
	 *     $and: [
	 *       { published: true },
	 *       { author: { verified: { $eq: true } } }  // ✅ Nested relation
	 *     ]
	 *   }
	 * });
	 * ```
	 */
	async findMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		options?: NoInfer<RawFindManyOptions<T>>,
	): Promise<T[]> {
		const builder = selectFrom<T>(model, this.schemas);

		if (options?.where) {
			builder.where(options.where);
		}
		if (options?.select) {
			builder.select(options.select);
		}
		if (options?.populate) {
			builder.populate(options.populate);
		}
		if (options?.orderBy) {
			builder.orderBy(options?.orderBy);
		}
		if (options?.limit !== undefined) {
			builder.limit(options.limit);
		}
		if (options?.offset !== undefined) {
			builder.offset(options.offset);
		}
		if (options?.groupBy) {
			builder.groupBy(options.groupBy);
		}
		if (options?.having) {
			builder.having(options.having);
		}
		if (options?.distinct !== undefined) {
			builder.distinct(options.distinct);
		}

		const query = builder.build();

		const results = await this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			action: "findMany",
		});

		return results;
	}

	/**
	 * Count records
	 *
	 * **NEW:** Now supports type-safe nested relation WHERE queries!
	 *
	 * @param model - Model name
	 * @param where - Filter criteria (supports nested relations)
	 * @returns Number of matching records
	 *
	 * @example
	 * ```ts
	 * const totalUsers = await crud.count('User');
	 * const adminCount = await crud.count('User', { role: 'admin' });
	 *
	 * // With nested relation WHERE
	 * const verifiedPosts = await crud.count('Post', {
	 *   author: { verified: { $eq: true } }
	 * });
	 * ```
	 */
	async count<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where?: NoInfer<WhereClause<T>>,
	): Promise<number> {
		const builder = countFrom<T>(model, this.schemas);

		if (where) {
			builder.where(where);
		}

		const query = builder.build();

		const result = await this.executor.execute<T, number>(query, {
			noDispatcher: this.getDispatcher === null,
			action: "count",
		});

		return result;
	}

	/**
	 * Count records grouped by one or more fields — one count per distinct
	 * group, unlike `count()` which always returns a single total.
	 *
	 * @param model - Model name
	 * @param options - `where` (optional), `groupBy` (required), and optional
	 *   `having` to filter groups after aggregation
	 * @returns One entry per distinct group: the group's field values plus a
	 *   `count` of matching records. `[]` if nothing matches — never a bare `0`.
	 *
	 * @example
	 * ```ts
	 * const byActive = await crud.countMany('User', { groupBy: ['isActive'] });
	 * // [{ isActive: true, count: 5 }, { isActive: false, count: 3 }]
	 * ```
	 */
	async countMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		options: RawCountManyOptions<T>,
	): Promise<GroupCountData[]> {
		const builder = countFrom<T>(model, this.schemas);

		if (options.where) {
			builder.where(options.where);
		}
		builder.groupBy(options.groupBy);
		if (options.having) {
			builder.having(options.having);
		}

		const query = builder.build();

		const result = await this.executor.execute<T, GroupCountData[]>(query, {
			noDispatcher: this.getDispatcher === null,
			action: "count",
		});

		return result;
	}

	/**
	 * Create a new record
	 *
	 * @param model - Model name
	 * @param data - Record data
	 * @returns Created record
	 *
	 * @example
	 * ```ts
	 * const user = await crud.create('User', {
	 *   email: 'john@example.com',
	 *   name: 'John Doe',
	 *   role: 'user'
	 * });
	 * ```
	 */
	async create<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		data: TInput,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T> {
		const result = await this.createMany<T, TInput>(model, [data], {
			...options,
			action: "create", // pass this to avoid "createMany" action in dispatcher for single record creation
		});

		return result[0]!;
	}

	/**
	 * Create multiple new record
	 *
	 * @param model - Model name
	 * @param data - Record data []
	 * @returns Created records
	 *
	 * @example
	 * ```ts
	 * const user = await crud.create('User', [
	 *   { email: 'john@example.com', name: 'John Doe', role: 'user' },
	 *   { email: 'jane@example.com', name: 'Jane Doe', role: 'user' }
	 * ]);
	 * ```
	 */
	async createMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		data: TInput[],
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T[]> {
		const builder = insertInto<T>(
			model,
			data as unknown as Partial<T>[],
			this.schemas,
		);

		if (options?.select) {
			builder.select(options.select);
		}
		if (options?.populate) {
			builder.populate(options.populate);
		}

		const query = builder.build();

		const result = await this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			noReturning: options?.noReturning ?? false,
			action: options?.action ?? "createMany",
		});

		return result;
	}

	/**
	 * Update a record by ID
	 *
	 * @param model - Model name
	 * @param id - Record ID
	 * @param data - Updated data
	 * @returns Updated record
	 *
	 * @example
	 * ```ts
	 * const user = await crud.update('User', '123', {
	 *   name: 'Jane Doe'
	 * });
	 * ```
	 */
	async update<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		id: DatrixId,
		data: TInput,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T> {
		const result = await this.updateMany<T, TInput>(
			model,
			{ id } as WhereClause<T>,
			data,
			{
				...options,
				action: options?.action ?? "update",
			},
		);

		if (result.length === 0) {
			throwRecordNotFound("update", model, id);
		}

		return result[0]!;
	}

	/**
	 * Update multiple records
	 *
	 * **NEW:** Now supports type-safe nested relation WHERE queries!
	 *
	 * @param model - Model name
	 * @param where - Filter criteria (supports nested relations)
	 * @param data - Updated data
	 * @returns Number of updated records
	 *
	 * @example
	 * ```ts
	 * // Basic WHERE
	 * const count = await crud.updateMany('User',
	 *   { role: 'user' },
	 *   { verified: true }
	 * );
	 *
	 * // With nested relation WHERE
	 * const count2 = await crud.updateMany('Post',
	 *   { author: { verified: { $eq: true } } },  // ✅ NEW: Nested relation
	 *   { featured: true }
	 * );
	 * ```
	 */
	async updateMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		data: TInput,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T[]> {
		const builder = updateTable<T>(
			model,
			data as unknown as Partial<T>,
			this.schemas,
		).where(where);

		if (options?.select || !options?.noReturning) {
			builder.select(options?.select ?? "*");
		}

		if (options?.populate) {
			builder.populate(options.populate);
		}

		const query = builder.build();

		const result = await this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			noReturning: options?.noReturning ?? false,
			action: options?.action || "updateMany",
		});

		return result;
	}

	/**
	 * Insert a record, or update the existing one matching `conflictOn`
	 *
	 * @example
	 * ```ts
	 * const user = await crud.upsert('User',
	 *   { email: 'john@example.com', name: 'John' },
	 *   { conflictOn: ['email'] }
	 * );
	 * ```
	 */
	async upsert<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		data: TInput,
		options: NoInfer<RawUpsertOptions<T>>,
	): Promise<T> {
		const result = await this.upsertMany<T, TInput>(model, [data], {
			...options,
			action: "upsert",
		});

		return result[0]!;
	}

	/**
	 * Insert records, updating the existing ones matching `conflictOn`
	 *
	 * @example
	 * ```ts
	 * const products = await crud.upsertMany('Product',
	 *   [{ sku: 'A-1', price: 10 }, { sku: 'B-2', price: 20 }],
	 *   { conflictOn: ['sku'], update: ['price'] }
	 * );
	 * ```
	 */
	async upsertMany<
		T extends DatrixEntry = DatrixRecord,
		TInput extends FallbackInput = FallbackInput,
	>(
		model: string,
		data: TInput[],
		options: NoInfer<RawUpsertOptions<T>>,
	): Promise<T[]> {
		const builder = upsertInto<T>(
			model,
			data as unknown as Partial<T>[],
			options.conflictOn,
			options.update,
			this.schemas,
		);

		if (options.select) {
			builder.select(options.select);
		}
		if (options.populate) {
			builder.populate(options.populate);
		}

		const query = builder.build();

		return this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			noReturning: options.noReturning ?? false,
			action: options.action ?? "upsertMany",
		});
	}

	/**
	 * Delete a record by ID
	 *
	 * @param model - Model name
	 * @param id - Record ID
	 * @returns True if deleted
	 *
	 * @example
	 * ```ts
	 * const deleted = await crud.delete('User', '123');
	 * ```
	 */
	async delete<T extends DatrixEntry = DatrixRecord>(
		model: string,
		id: DatrixId,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T> {
		const result = await this.deleteMany<T>(model, { id } as WhereClause<T>, {
			...options,
			noReturning: options?.noReturning ?? false,
			action: options?.action ?? "delete",
		});

		if (result.length === 0) {
			throwRecordNotFound("delete", model, id);
		}

		return result[0]!;
	}

	/**
	 * Delete multiple records
	 *
	 * **NEW:** Now supports type-safe nested relation WHERE queries!
	 *
	 * @param model - Model name
	 * @param where - Filter criteria (supports nested relations)
	 * @returns Number of deleted records
	 *
	 * @example
	 * ```ts
	 * // Basic WHERE
	 * const count = await crud.deleteMany('User', { verified: false });
	 *
	 * // With nested relation WHERE
	 * const count2 = await crud.deleteMany('Post', {
	 *   author: { id: { $eq: userId } }  // ✅ NEW: Use relation WHERE instead of authorId
	 * });
	 * ```
	 */
	async deleteMany<T extends DatrixEntry = DatrixRecord>(
		model: string,
		where: NoInfer<WhereClause<T>>,
		options?: NoInfer<RawCrudOptions<T>>,
	): Promise<T[]> {
		const queryBuilder = deleteFrom<T>(model, this.schemas).where(where);

		if (options?.select || !options?.noReturning)
			queryBuilder.select(options?.select ?? "*");

		if (options?.populate) queryBuilder.populate(options.populate);

		const query = queryBuilder.build();

		const result = await this.executor.execute<T, T[]>(query, {
			noDispatcher: this.getDispatcher === null,
			noReturning: options?.noReturning ?? !(query?.select || query?.populate),
			action: options?.action ?? "deleteMany",
		});

		return result;
	}
}
