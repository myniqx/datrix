/**
 * Unique indexes of fields with `unique: true`.
 *
 * In SQL any number of rows may have no value in a unique column, while a
 * MongoDB unique index treats a missing value and null as a value of its own.
 * These indexes are therefore partial and only cover documents with a value.
 *
 * The filter is a lower bound for the type instead of `$type`: the query
 * planner then recognizes `{ field: value }` as covered, so lookups by a
 * unique field use the index.
 */

import type { Collection, Db, Document, IndexDescriptionInfo } from "mongodb";
import type { DuplicateSummary, FieldDefinition, IdValue } from "@datrix/core";

/** Smallest value of the type the field is stored as: number, else string */
function lowerBound(field: FieldDefinition): number | string {
	return field.type === "number" ? -Infinity : "";
}

/**
 * Whether an index is one created here (there may be another unique index on
 * the same field, declared in the schema's `indexes`).
 */
export function isFieldUniqueIndex(index: IndexDescriptionInfo): boolean {
	const [column, ...others] = Object.keys(index.key);
	const filter = index["partialFilterExpression"] as Document | undefined;
	return (
		index.unique === true &&
		column !== undefined &&
		others.length === 0 &&
		filter?.[column]?.$gte !== undefined
	);
}

export async function createFieldUniqueIndex(
	collection: Collection<Document>,
	column: string,
	field: FieldDefinition,
): Promise<void> {
	const bound = lowerBound(field);
	const existing = await findFieldUniqueIndexes(collection, column);
	if (
		existing.some((i) => i.partialFilterExpression?.[column]?.$gte === bound)
	) {
		return;
	}
	await dropFieldUniqueIndex(collection, column);
	await collection.createIndex(
		{ [column]: 1 },
		{
			unique: true,
			name: `uq_${column}`,
			partialFilterExpression: { [column]: { $gte: bound } },
		},
	);
}

export async function dropFieldUniqueIndex(
	collection: Collection<Document>,
	column: string,
): Promise<void> {
	for (const index of await findFieldUniqueIndexes(collection, column)) {
		await collection.dropIndex(index.name!);
	}
}

async function findFieldUniqueIndexes(
	collection: Collection<Document>,
	column: string,
) {
	const indexes = await collection.indexes();
	return indexes.filter(
		(index) => column in index.key && isFieldUniqueIndex(index),
	);
}

/**
 * Documents a unique index on `columns` would reject.
 */
export async function findDuplicates(
	db: Db,
	tableName: string,
	columns: readonly string[],
	sampleSize: number,
): Promise<DuplicateSummary> {
	const collection = db.collection(tableName);
	const options = { allowDiskUse: true };
	const groups: Document[] = [
		{ $match: Object.fromEntries(columns.map((c) => [c, { $ne: null }])) },
		{
			$group: {
				_id: Object.fromEntries(columns.map((c, i) => [`v${i}`, `$${c}`])),
				count: { $sum: 1 },
			},
		},
		{ $match: { count: { $gt: 1 } } },
	];
	const top = await collection
		.aggregate(
			[...groups, { $sort: { count: -1, _id: 1 } }, { $limit: sampleSize }],
			options,
		)
		.toArray();
	if (top.length === 0) return { count: 0, samples: [] };
	const [total] = await collection
		.aggregate([...groups, { $count: "values" }], options)
		.toArray();

	const samples: DuplicateSummary["samples"][number][] = [];
	for (const { _id, count } of top) {
		const values = columns.map((_, i) => _id[`v${i}`] as unknown);
		const rows = await collection
			.find(Object.fromEntries(columns.map((c, i) => [c, values[i]])))
			.project<{ id: IdValue }>({ _id: 0, id: 1 })
			.sort({ id: 1 })
			.limit(sampleSize)
			.toArray();
		samples.push({
			values,
			rows: { count, sampleIds: rows.map((row) => row.id) },
		});
	}
	return { count: total!["values"] as number, samples };
}
