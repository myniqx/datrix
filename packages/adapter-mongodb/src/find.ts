/**
 * Reading documents: sort order of missing values, and complete records
 */

import type {
	Collection,
	CommandOperationOptions,
	Document,
	Filter,
} from "mongodb";
import type {
	DatrixEntry,
	OrderByItem,
	QueryPopulate,
	QueryPopulateOptions,
	SchemaDefinition,
} from "@datrix/core";
import { validateIdentifier } from "./helpers";

export interface SortSpec {
	readonly sort: Record<string, 1 | -1>;
	/**
	 * Computed fields `sort` refers to, for `nulls: "first" | "last"`. Only set
	 * where MongoDB would do it the other way: it takes null as the lowest value.
	 */
	readonly nullRanks?: Document;
}

export function buildSort(
	orderBy: readonly OrderByItem<DatrixEntry>[] | undefined,
	schema: SchemaDefinition | undefined,
): SortSpec | undefined {
	if (!orderBy || orderBy.length === 0) return undefined;
	const sort: Record<string, 1 | -1> = {};
	const nullRanks: Document = {};
	for (const { field: name, direction, nulls } of orderBy) {
		const field = name as string;
		validateIdentifier(field);
		if (
			nulls &&
			nulls !== (direction === "asc" ? "first" : "last") &&
			field !== "id" &&
			!schema?.fields[field]?.required
		) {
			const rank = `_nulls_${field}`;
			nullRanks[rank] = {
				$cond: [{ $eq: [{ $ifNull: [`$${field}`, null] }, null] }, 1, 0],
			};
			sort[rank] = nulls === "last" ? 1 : -1;
		}
		sort[field] = direction === "asc" ? 1 : -1;
	}
	return Object.keys(nullRanks).length > 0 ? { sort, nullRanks } : { sort };
}

/** Pipeline stages for a sort order. `cleanup` belongs after them. */
export function sortStages({ sort, nullRanks }: SortSpec): {
	stages: Document[];
	cleanup: Document[];
} {
	return nullRanks
		? {
				stages: [{ $addFields: nullRanks }, { $sort: sort }],
				cleanup: [{ $unset: Object.keys(nullRanks) }],
			}
		: { stages: [{ $sort: sort }], cleanup: [] };
}

export async function findDocuments(
	collection: Collection<Document>,
	filter: Filter<Document>,
	options: {
		readonly order?: SortSpec | undefined;
		readonly skip?: number | undefined;
		readonly limit?: number | undefined;
		readonly projection?: Document | undefined;
	},
	sessionOptions: CommandOperationOptions,
): Promise<Document[]> {
	const { order, skip, limit } = options;
	const projection = { ...options.projection, _id: 0 };

	if (order?.nullRanks) {
		const { stages, cleanup } = sortStages(order);
		return collection
			.aggregate(
				[
					{ $match: filter },
					...stages,
					...(skip ? [{ $skip: skip }] : []),
					...(limit !== undefined ? [{ $limit: limit }] : []),
					...cleanup,
					{ $project: projection },
				],
				sessionOptions,
			)
			.toArray();
	}

	let cursor = collection.find(filter, { ...sessionOptions, projection });
	if (order) cursor = cursor.sort(order.sort);
	if (skip !== undefined) cursor = cursor.skip(skip);
	if (limit !== undefined) cursor = cursor.limit(limit);
	return cursor.toArray();
}

/**
 * Exactly the fields that were asked for: null where a document has none, and
 * without the foreign keys that were read to find related records.
 */
export function projectRecords<T extends DatrixEntry>(
	records: readonly T[],
	select: readonly string[] | undefined,
	populate?: QueryPopulate<T>,
): T[] {
	const relations = Object.entries(populate ?? {}) as [
		string,
		QueryPopulateOptions<T>,
	][];
	return records.map((record) => {
		const source = record as Record<string, unknown>;
		const result: Record<string, unknown> = select ? {} : { ...source };
		for (const field of select ?? []) {
			result[field] = Object.hasOwn(source, field)
				? (source[field] ?? null)
				: null;
		}
		for (const [name, options] of relations) {
			const related = source[name];
			if (related === undefined) continue;
			const project = (rows: T[]) =>
				projectRecords(
					rows,
					options.select as readonly string[] | undefined,
					options.populate,
				);
			result[name] = Array.isArray(related)
				? project(related as T[])
				: related === null
					? null
					: project([related as T])[0];
		}
		return result as T;
	});
}

/** Field names of an inclusion projection */
export function selectedFields(projection: Document): string[] {
	return Object.keys(projection).filter((field) => projection[field] === 1);
}
