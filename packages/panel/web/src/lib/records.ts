/**
 * Queries for records. All keys start with `["records", model]`, so a write can
 * invalidate everything that shows records of a schema.
 */

import type { DatrixId, DatrixRecord, WhereClause } from "@datrix/core";
import {
	keepPreviousData,
	type QueryClient,
	queryOptions,
} from "@tanstack/react-query";
import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import { datrix } from "./client";
import { linkOptions } from "./display";
import { isToMany, type RecordId, type Row } from "./schema";
import { columnOptions, type ListOptions } from "./view";

export const recordsKey = (model: string) => ["records", model] as const;

/**
 * After a write. Everything is loaded again, because a write can change records
 * of other schemas: links, cascading deletes, hooks.
 */
export async function refreshRecords(client: QueryClient): Promise<void> {
	client.removeQueries({ queryKey: ["records"], type: "inactive" });
	await client.invalidateQueries({ queryKey: ["records"] });
}

/** The json adapter leaves out fields without a value, the others return null */
function fillNulls(rows: readonly Row[], names: readonly string[]): Row[] {
	const empty = Object.fromEntries(names.map((name) => [name, null]));
	return rows.map((row) => ({ ...empty, ...row }));
}

export function listQuery(model: string, options: ListOptions) {
	return queryOptions({
		queryKey: [...recordsKey(model), "list", options],
		queryFn: async (): Promise<Row[]> =>
			fillNulls(
				await datrix.findMany<DatrixRecord>(model, options),
				options.select,
			),
		placeholderData: keepPreviousData,
	});
}

/**
 * Separate from the rows and independent of page and order: on a large table it
 * takes far longer than a page of rows.
 */
export function countQuery(model: string, where: WhereClause | undefined) {
	return queryOptions({
		queryKey: [...recordsKey(model), "count", where ?? null],
		queryFn: () => (where ? datrix.count(model, where) : datrix.count(model)),
		staleTime: 60_000,
	});
}

/** A record with all its fields and the records it points to */
export function recordQuery(
	schema: PanelSchema,
	id: RecordId,
	schemas: readonly PanelSchema[],
) {
	const single = schema.fields.filter(
		(field) => field.relation && !isToMany(field),
	);
	const { populate } = columnOptions(single, schemas);
	return queryOptions({
		queryKey: [...recordsKey(schema.name), "record", id],
		queryFn: (): Promise<Row | null> =>
			datrix.findById<DatrixRecord>(
				schema.name,
				id as DatrixId,
				populate ? { populate } : {},
			),
	});
}

/** One page of a hasMany or manyToMany relation, with one record more */
export function relatedQuery(
	schema: PanelSchema,
	id: RecordId,
	field: PanelField,
	target: PanelSchema,
	columns: readonly PanelField[],
	page: { readonly limit: number; readonly offset: number },
) {
	const link = linkOptions(target);
	const select = [
		...new Set([
			...link.select,
			...columns.filter((c) => !c.relation).map((column) => column.name),
		]),
	];
	return queryOptions({
		queryKey: [
			...recordsKey(schema.name),
			"related",
			id,
			field.name,
			select,
			page,
		],
		queryFn: async (): Promise<Row[]> => {
			const record: Row | null = await datrix.findById<DatrixRecord>(
				schema.name,
				id as DatrixId,
				{
					select: ["id"],
					populate: {
						[field.name]: {
							...link,
							select,
							orderBy: [{ field: "id", direction: "asc" }],
							limit: page.limit + 1,
							offset: page.offset,
						},
					},
				},
			);
			const related = record?.[field.name];
			return Array.isArray(related) ? fillNulls(related as Row[], select) : [];
		},
		placeholderData: keepPreviousData,
	});
}
