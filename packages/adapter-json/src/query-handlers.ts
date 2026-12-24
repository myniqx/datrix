import { DatrixEntry, GroupCountData, WhereClause } from "@datrix/core";
import type { IdValue } from "@datrix/core";
import {
	QueryCountObject,
	QueryInsertObject,
	QueryObject,
	QuerySelectObject,
	QueryUpdateObject,
	QueryUpsertObject,
} from "@datrix/core";
import { JsonQueryRunner, applyWindow } from "./runner";
import { JsonPopulator } from "./populate";
import {
	applyDefaultValues,
	applyOnDeleteActions,
	applySelectRecursive,
	checkForeignKeyConstraints,
	checkUniqueConstraints,
	storedValue,
	createPendingUniqueValues,
	defaultSelectFromSchema,
	hydrateDatesFromStorage,
	normalizeDatesForStorage,
} from "./table-utils";
import type { JsonAdapter } from "./adapter";
import type { ExecuteQueryOptions } from "./types";
import { throwQueryMissingData } from "@datrix/core";

export type QueryHandlerResult<T extends DatrixEntry> = {
	rows: T[];
	metadata: {
		rowCount: number;
		affectedRows: number;
		insertIds?: IdValue[];
		count?: number;
		countMany?: GroupCountData[];
	};
	shouldWrite: boolean;
	earlyReturn?: boolean;
};

export async function handleSelect<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QuerySelectObject<T>;
	adapter: JsonAdapter;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query, adapter } = ctx;

	let rows: T[];

	if (query.populate) {
		const filtered = await runner.filterAndSort(query);
		// Copy-at-boundary: populate() writes relation fields ONTO the rows it's
		// given. Without this copy those writes land on the cache's own row
		// objects, and the next write on this table would persist populated
		// data to disk (see issue.md Part 2). Hydrate dates back to `Date`
		// objects at the same boundary (storage is ISO strings, see Part 1).
		rows = filtered.map((r) =>
			hydrateDatesFromStorage(runner.tableSchema, { ...r }),
		);
		const populator = new JsonPopulator(adapter);
		rows = await populator.populate(rows, query);
		// select: undefined means "all non-hidden scalar columns" (core issue 2.2,
		// post-write refetch) — don't fall through to "keep every field".
		const effectiveSelect =
			query.select ?? defaultSelectFromSchema(runner.tableSchema);
		rows = applySelectRecursive<T>(
			rows,
			effectiveSelect,
			query.populate,
		) as T[];
	} else if (query.groupBy && query.groupBy.length > 0) {
		// limit and offset count groups, not the records in them
		const filtered = await runner.filterAndSort({
			...query,
			limit: undefined,
			offset: undefined,
		});
		const groups = await groupRows(
			filtered as unknown as Record<string, unknown>[],
			query.groupBy,
			query.having,
			runner,
		);
		// select is validated to be a subset of groupBy (see builder.ts), so
		// dropping `count` and keeping the group field values is exactly the
		// projected shape the caller asked for.
		rows = applyWindow(groups, query).map(
			({ count: _count, ...fields }) => fields,
		) as unknown as T[];
	} else {
		rows = (await runner.run(query)) as T[];
		// run() only copies rows when it actually projects/dedupes (`select` or
		// `distinct` present); a bare select with neither still returns
		// cache-owned row references — copy so callers can't mutate the cache.
		if (!query.select && !query.distinct) {
			rows = rows.map((r) => ({ ...r })) as T[];
		}
		rows = rows.map((r) =>
			hydrateDatesFromStorage(runner.tableSchema, r),
		) as T[];
	}

	return {
		rows,
		metadata: { rowCount: rows.length, affectedRows: 0 },
		shouldWrite: false,
	};
}

/**
 * Collapse rows into one entry per distinct `groupBy` combination, with a
 * `count` of matching records, then apply `having` as a post-aggregation
 * filter. Shared by `handleCount` (returns the count too) and `handleSelect`
 * (drops `count`, keeps just the distinct group field values).
 */
async function groupRows(
	rows: readonly Record<string, unknown>[],
	groupBy: readonly string[],
	having: WhereClause<DatrixEntry> | undefined,
	runner: JsonQueryRunner,
): Promise<GroupCountData[]> {
	const groups = new Map<string, GroupCountData>();

	for (const row of rows) {
		const key = JSON.stringify(groupBy.map((field) => storedValue(row, field)));
		const existing = groups.get(key);
		if (existing) {
			existing.count++;
			continue;
		}
		const groupValues: Record<string, unknown> = {};
		for (const field of groupBy) {
			groupValues[field] = storedValue(row, field);
		}
		groups.set(key, { ...groupValues, count: 1 });
	}

	let result = [...groups.values()];

	if (having) {
		const matches = await Promise.all(
			result.map((group) => runner.matchWhere(group, having)),
		);
		result = result.filter((_, i) => matches[i]);
	}

	return result.map(
		(group) =>
			hydrateDatesFromStorage(
				runner.tableSchema,
				group as unknown as DatrixEntry,
			) as unknown as GroupCountData,
	);
}

export async function handleCount<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QueryCountObject<T>;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query } = ctx;

	const rows = (await runner.run(query)) as T[];

	if (!query.groupBy || query.groupBy.length === 0) {
		return {
			rows: [] as T[],
			metadata: { rowCount: 0, affectedRows: 0, count: rows.length },
			shouldWrite: false,
			earlyReturn: true,
		};
	}

	const countMany = await groupRows(
		rows as unknown as Record<string, unknown>[],
		query.groupBy,
		query.having,
		runner,
	);

	return {
		rows: [] as T[],
		metadata: { rowCount: 0, affectedRows: 0, countMany },
		shouldWrite: false,
		earlyReturn: true,
	};
}

export async function handleInsert<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QueryInsertObject<T>;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query } = ctx;
	const tableData = runner.tableData;
	const tableSchema = runner.tableSchema;
	const adapter = runner.adapterRef;

	if (!query.data || !Array.isArray(query.data)) {
		throwQueryMissingData({
			queryType: "insert",
			table: query.table,
			adapter: "json",
		});
	}

	const insertedIds: IdValue[] = [];
	const isJunctionTable =
		(tableSchema as unknown as { _isJunctionTable?: boolean })
			?._isJunctionTable === true;
	const pendingUnique = createPendingUniqueValues();

	for (const item of query.data) {
		const newItem = { ...item };

		if (isJunctionTable) {
			// Upsert semantics: a duplicate junction row (e.g. re-linking a
			// relation that's already connected) doesn't insert a new row, but
			// still contributes an id — otherwise `insertedIds` comes back
			// shorter than `query.data` and breaks core's positional
			// query.data[i] <-> rows[i] id mapping (see issue.md Part 8).
			const existingRow = tableData.data.find((row) =>
				Object.keys(newItem).every(
					(key) => key === "id" || row[key] === newItem[key],
				),
			);
			if (existingRow) {
				insertedIds.push(existingRow["id"] as IdValue);
				continue;
			}
		}

		if (!newItem["id"]) {
			tableData.meta.lastInsertId = (tableData.meta.lastInsertId ?? 0) + 1;
			newItem["id"] = tableData.meta.lastInsertId;
		} else {
			const manualId = Number(newItem["id"]);
			if (!isNaN(manualId) && manualId > (tableData.meta.lastInsertId ?? 0)) {
				tableData.meta.lastInsertId = manualId;
			}
		}

		applyDefaultValues(tableSchema, newItem);
		normalizeDatesForStorage(tableSchema, newItem);
		await checkForeignKeyConstraints(tableSchema, newItem, adapter);
		checkUniqueConstraints(
			tableData,
			tableSchema,
			newItem,
			undefined,
			pendingUnique,
		);
		tableData.data.push(newItem);
		insertedIds.push(newItem["id"] as IdValue);
	}

	const rows = insertedIds.map((id) => ({ id })) as T[];

	return {
		rows,
		metadata: {
			rowCount: insertedIds.length,
			affectedRows: insertedIds.length,
			insertIds: insertedIds,
		},
		shouldWrite: true,
	};
}

export async function handleUpsert<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QueryUpsertObject<T>;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query } = ctx;
	const tableData = runner.tableData;
	const tableSchema = runner.tableSchema;
	const adapter = runner.adapterRef;

	if (!query.data || !Array.isArray(query.data)) {
		throwQueryMissingData({
			queryType: "upsert",
			table: query.table,
			adapter: "json",
		});
	}

	const ids: IdValue[] = [];
	const insertedIds: IdValue[] = [];
	const pendingUnique = createPendingUniqueValues();

	for (const item of query.data) {
		const newItem: Record<string, unknown> = { ...item };
		normalizeDatesForStorage(tableSchema, newItem);

		const existingRow = tableData.data.find((row) =>
			query.conflictOn.every((column) => row[column] === newItem[column]),
		);

		if (existingRow) {
			const updateData: Record<string, unknown> = {};
			for (const column of query.update) {
				updateData[column] = newItem[column];
			}
			const updatedRow = { ...existingRow, ...updateData };
			await checkForeignKeyConstraints(tableSchema, updatedRow, adapter);
			checkUniqueConstraints(
				tableData,
				tableSchema,
				updatedRow,
				existingRow["id"] as IdValue,
				pendingUnique,
			);
			Object.assign(existingRow, updateData);
			ids.push(existingRow["id"] as IdValue);
			continue;
		}

		if (!newItem["id"]) {
			tableData.meta.lastInsertId = (tableData.meta.lastInsertId ?? 0) + 1;
			newItem["id"] = tableData.meta.lastInsertId;
		} else {
			const manualId = Number(newItem["id"]);
			if (!isNaN(manualId) && manualId > (tableData.meta.lastInsertId ?? 0)) {
				tableData.meta.lastInsertId = manualId;
			}
		}

		applyDefaultValues(tableSchema, newItem);
		await checkForeignKeyConstraints(tableSchema, newItem, adapter);
		checkUniqueConstraints(
			tableData,
			tableSchema,
			newItem,
			undefined,
			pendingUnique,
		);
		tableData.data.push(newItem);
		ids.push(newItem["id"] as IdValue);
		insertedIds.push(newItem["id"] as IdValue);
	}

	return {
		rows: ids.map((id) => ({ id })) as T[],
		metadata: {
			rowCount: ids.length,
			affectedRows: ids.length,
			insertIds: insertedIds,
		},
		shouldWrite: true,
	};
}

export async function handleUpdate<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QueryUpdateObject<T>;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query } = ctx;
	const tableData = runner.tableData;
	const tableSchema = runner.tableSchema;
	const adapter = runner.adapterRef;

	if (!query.data) {
		throwQueryMissingData({
			queryType: "update",
			table: query.table,
			adapter: "json",
		});
	}

	const updateQuery: QuerySelectObject<T> = {
		...(query as unknown as QuerySelectObject<T>),
		limit: undefined,
		offset: undefined,
		orderBy: undefined,
	};
	const rowsToUpdate = await runner.filterAndSort(updateQuery);

	const updateData: Record<string, unknown> = { ...query.data };
	normalizeDatesForStorage(tableSchema, updateData);

	const pendingUnique = createPendingUniqueValues();
	for (const row of rowsToUpdate) {
		const updatedData = { ...row, ...updateData };
		await checkForeignKeyConstraints(tableSchema, updatedData, adapter);
		checkUniqueConstraints(
			tableData,
			tableSchema,
			updatedData,
			row["id"] as IdValue,
			pendingUnique,
		);
	}

	for (const row of rowsToUpdate) {
		Object.assign(row, updateData);
	}

	const updatedIds = rowsToUpdate.map((r) => r["id"] as IdValue);
	const rows = updatedIds.map((id) => ({ id })) as T[];

	return {
		rows,
		metadata: { rowCount: updatedIds.length, affectedRows: updatedIds.length },
		shouldWrite: true,
	};
}

export async function handleDelete<T extends DatrixEntry>(ctx: {
	runner: JsonQueryRunner;
	query: QueryObject<T>;
	adapter: JsonAdapter;
	queryOptions?: ExecuteQueryOptions;
}): Promise<QueryHandlerResult<T>> {
	const { runner, query, adapter, queryOptions } = ctx;
	const tableData = runner.tableData;

	const deleteQuery: QuerySelectObject<T> = {
		...(query as unknown as QuerySelectObject<T>),
		limit: undefined,
		offset: undefined,
		orderBy: undefined,
	};
	const rowsToDelete = await runner.filterAndSort(deleteQuery);
	const idsToDelete = rowsToDelete.map((r) => r.id as IdValue);

	// Apply ON DELETE actions (restrict/setNull/cascade) before deleting
	// Pass queryOptions to avoid re-acquiring the already-held lock
	await applyOnDeleteActions(query.table, idsToDelete, adapter, queryOptions);

	// A relation of the table to itself changed other rows of it
	const current = await adapter.getCachedTable(query.table);
	if (current) tableData.data = current.data.map((row) => ({ ...row }));

	const idsSet = new Set(idsToDelete);
	const originalLength = tableData.data.length;
	tableData.data = tableData.data.filter(
		(d) => !idsSet.has(d["id"] as IdValue),
	);

	const deletedIds = rowsToDelete.map((r) => r["id"] as IdValue);
	const rows = deletedIds.map((id) => ({ id })) as T[];

	return {
		rows,
		metadata: {
			rowCount: deletedIds.length,
			affectedRows: originalLength - tableData.data.length,
		},
		shouldWrite: true,
	};
}
