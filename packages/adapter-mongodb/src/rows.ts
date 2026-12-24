/**
 * Documents selected by the state of one field, for the data checks of
 * migrations and doctor. A missing field counts as null, like everywhere else.
 */

import type { ClientSession, Collection, Db, Document, Filter } from "mongodb";
import type {
	AlterOperation,
	ForeignKeyReference,
	IdValue,
	RowFilter,
	RowSummary,
} from "@datrix/core";

import { IS_NOT_NULL, IS_NULL } from "./query-translator";

/** Values per `$in`, far below the size limit of a command */
const BATCH_SIZE = 1000;

export async function findRows(
	db: Db,
	tableName: string,
	filter: RowFilter,
	sampleSize: number,
): Promise<RowSummary> {
	const collection = db.collection(tableName);
	if (filter.kind === "orphan") {
		return findOrphans(collection, filter, sampleSize);
	}
	const condition = toCondition(filter);
	const count = await collection.countDocuments(condition);
	if (count === 0) return { count, sampleIds: [] };
	const sample = await collection
		.find(condition)
		.project<{ id: IdValue }>({ _id: 0, id: 1 })
		.sort({ id: 1 })
		.limit(sampleSize)
		.toArray();
	return { count, sampleIds: sample.map(({ id }) => id) };
}

/** Fields as they are stored, ordered by id */
export async function readRows(
	db: Db,
	tableName: string,
	columns: readonly string[],
	after: IdValue | undefined,
	limit: number,
): Promise<readonly Record<string, unknown>[]> {
	return db
		.collection(tableName)
		.find(after === undefined ? {} : { id: { $gt: after } })
		.project<Record<string, unknown>>({
			_id: 0,
			...Object.fromEntries(["id", ...columns].map((name) => [name, 1])),
		})
		.sort({ id: 1 })
		.limit(limit)
		.toArray();
}

function toCondition(
	filter: Exclude<RowFilter, { kind: "orphan" }>,
): Filter<Document> {
	switch (filter.kind) {
		case "all":
			return {};
		case "id":
			return { id: filter.id };
		case "null":
			return { [filter.column]: IS_NULL };
		case "notNull":
			return { [filter.column]: IS_NOT_NULL };
	}
}

/** Keeps documents whose `localField` matches no referenced document */
const withoutTarget = (
	localField: string,
	references: ForeignKeyReference,
): Document[] => [
	{
		$lookup: {
			from: references.table,
			localField,
			foreignField: references.column ?? "id",
			as: "target",
		},
	},
	{ $match: { target: { $size: 0 } } },
];

/** One entry per value that points nowhere, so each is looked up only once */
const missingValues = (
	column: string,
	references: ForeignKeyReference,
): Document[] => [
	{ $match: { [column]: { $ne: null } } },
	{ $group: { _id: `$${column}`, count: { $sum: 1 } } },
	...withoutTarget("_id", references),
];

async function findOrphans(
	collection: Collection<Document>,
	{ column, references }: Extract<RowFilter, { kind: "orphan" }>,
	sampleSize: number,
): Promise<RowSummary> {
	const [total] = await collection
		.aggregate<{ count: number }>(
			[
				...missingValues(column, references),
				{ $group: { _id: null, count: { $sum: "$count" } } },
			],
			{ allowDiskUse: true },
		)
		.toArray();
	if (!total) return { count: 0, sampleIds: [] };

	const sample = await collection
		.aggregate<{ id: IdValue }>([
			{ $match: { [column]: { $ne: null } } },
			{ $sort: { id: 1 } },
			{ $project: { _id: 0, id: 1, [column]: 1 } },
			...withoutTarget(column, references),
			{ $limit: sampleSize },
		])
		.toArray();
	return { count: total.count, sampleIds: sample.map(({ id }) => id) };
}

export async function fillForeignKey(
	collection: Collection<Document>,
	op: Extract<AlterOperation, { type: "fillForeignKey" }>,
	sessionOpts: { session?: ClientSession },
): Promise<void> {
	const { column, references, value, includeEmpty } = op;
	const update = { $set: { [column]: value } };
	const fill = (values: unknown[]) =>
		collection.updateMany({ [column]: { $in: values } }, update, sessionOpts);

	let batch: unknown[] = [];
	const missing = collection.aggregate(missingValues(column, references), {
		allowDiskUse: true,
		...sessionOpts,
	});
	for await (const { _id } of missing) {
		batch.push(_id);
		if (batch.length === BATCH_SIZE) {
			await fill(batch);
			batch = [];
		}
	}
	if (batch.length > 0) await fill(batch);
	if (includeEmpty) {
		await collection.updateMany({ [column]: null }, update, sessionOpts);
	}
}
