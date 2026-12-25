/**
 * State of a table view. It lives in the URL, so that it survives a reload and
 * the way back from a record.
 *
 * Two steps: `parseSearch` checks the shape without knowing the schema,
 * `resolveView` drops what does not fit the schema and fills in the defaults.
 */

import type {
	DatrixRecord,
	OrderDirection,
	PopulateOptions,
	RawFindManyOptions,
	WhereClause,
} from "@datrix/core";
import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import {
	type Filter,
	isSortable,
	needsValue,
	type Operator,
	OPERATORS,
	toCondition,
	toWhere,
} from "./filters";
import { labelFields, linkOptions } from "./display";
import { findField, findSchema, isToMany } from "./schema";

export const PAGE_SIZES = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_COLUMNS = 8;
/** Related records shown in a cell; one more is loaded to know if there are */
export const CELL_RELATIONS = 3;

export type FilterParam =
	| readonly [field: string, operator: string]
	| readonly [field: string, operator: string, value: string];

/** Search parameters. Absent means default, which keeps links short. */
export interface TableSearch {
	readonly page?: number;
	readonly size?: number;
	/** Field name, with `-` for descending */
	readonly sort?: string;
	/** Field names separated by commas */
	readonly columns?: string;
	readonly filter?: readonly FilterParam[];
}

function parseFilter(value: unknown): FilterParam | undefined {
	if (!Array.isArray(value) || value.length < 2 || value.length > 3) {
		return undefined;
	}
	const parts = value.map((part: unknown) =>
		typeof part === "string" ? part : undefined,
	);
	return parts.includes(undefined)
		? undefined
		: (parts as unknown as FilterParam);
}

/** Keeps the valid parts of the search parameters */
export function parseSearch(raw: Record<string, unknown>): TableSearch {
	const { page, size, sort, columns, filter } = raw;
	const filters = Array.isArray(filter)
		? filter.map(parseFilter).filter((item) => item !== undefined)
		: [];
	return {
		...(Number.isSafeInteger(page) && (page as number) > 1
			? { page: page as number }
			: {}),
		...((PAGE_SIZES as readonly unknown[]).includes(size) &&
		size !== DEFAULT_PAGE_SIZE
			? { size: size as number }
			: {}),
		...(typeof sort === "string" && sort !== "" ? { sort } : {}),
		...(typeof columns === "string" && columns !== "" ? { columns } : {}),
		...(filters.length > 0 ? { filter: filters } : {}),
	};
}

export interface Sort {
	readonly field: string;
	readonly descending: boolean;
}

/** Newest first */
const DEFAULT_SORT: Sort = { field: "id", descending: true };

export interface TableView {
	readonly page: number;
	readonly size: number;
	readonly sort: Sort;
	/** Without `id`, which is always the first column */
	readonly columns: readonly PanelField[];
	readonly filters: readonly Filter[];
	readonly where: WhereClause | undefined;
	/** Filters of the link that cannot be applied to this schema */
	readonly ignoredFilters: number;
}

/**
 * The label first, then the order of the schema. Lists of related records are
 * left out: they need a query of their own, on a column that may have no index.
 */
export function defaultColumns(schema: PanelSchema): readonly PanelField[] {
	const fields = schema.fields.filter(
		(field) => field.name !== "id" && !field.hidden && !isToMany(field),
	);
	const label = labelFields(schema);
	const rank = (field: PanelField) =>
		label.includes(field.name)
			? label.indexOf(field.name) - label.length
			: field.generated
				? 1
				: 0;
	return [...fields]
		.sort((a, b) => rank(a) - rank(b))
		.slice(0, DEFAULT_COLUMNS);
}

function parseColumns(
	schema: PanelSchema,
	names: string | undefined,
): readonly PanelField[] | undefined {
	const fields = [...new Set(names?.split(",") ?? [])]
		.filter((name) => name !== "id")
		.map((name) => findField(schema, name))
		.filter((field) => field !== undefined)
		.filter((field) => !field.hidden);
	return fields.length > 0 ? fields : undefined;
}

function parseSort(schema: PanelSchema, text: string | undefined): Sort {
	if (text === undefined) return DEFAULT_SORT;
	const descending = text.startsWith("-");
	const name = descending ? text.slice(1) : text;
	const field = findField(schema, name);
	return field && isSortable(field)
		? { field: name, descending }
		: DEFAULT_SORT;
}

export function resolveView(
	schema: PanelSchema,
	schemas: readonly PanelSchema[],
	search: TableSearch,
	/** Columns chosen earlier, used when the link names none */
	rememberedColumns?: string | null,
): TableView {
	const filters: Filter[] = [];
	const conditions: WhereClause[] = [];
	for (const param of search.filter ?? []) {
		const filter = fromParam(param);
		const condition = filter && toCondition(filter, schema, schemas);
		if (!condition) continue;
		filters.push(filter);
		conditions.push(condition);
	}
	return {
		page: search.page ?? 1,
		size: search.size ?? DEFAULT_PAGE_SIZE,
		sort: parseSort(schema, search.sort),
		columns:
			parseColumns(schema, search.columns) ??
			parseColumns(schema, rememberedColumns ?? undefined) ??
			defaultColumns(schema),
		filters,
		where: toWhere(conditions),
		ignoredFilters: (search.filter?.length ?? 0) - filters.length,
	};
}

function fromParam([field, operator, value]: FilterParam): Filter | undefined {
	if (!Object.hasOwn(OPERATORS, operator)) return undefined;
	return {
		field,
		operator: operator as Operator,
		...(value !== undefined && { value }),
	};
}

export function toFilterParams(
	filters: readonly Filter[],
): readonly FilterParam[] {
	return filters.map(({ field, operator, value }) =>
		needsValue(operator)
			? ([field, operator, value ?? ""] as const)
			: ([field, operator] as const),
	);
}

/** undefined for the default order, which is not kept in the link */
export function toSortParam(sort: Sort | undefined): string | undefined {
	if (
		!sort ||
		(sort.field === DEFAULT_SORT.field &&
			sort.descending === DEFAULT_SORT.descending)
	) {
		return undefined;
	}
	return `${sort.descending ? "-" : ""}${sort.field}`;
}

/** Order after a click on a column header: ascending, descending, default */
export function nextSort(current: Sort, field: string): Sort | undefined {
	if (current.field !== field) return { field, descending: false };
	return current.descending ? undefined : { field, descending: true };
}

export type ListOptions = RawFindManyOptions & {
	readonly select: readonly string[];
};

/** `select` and `populate` for the given columns */
export function columnOptions(
	columns: readonly PanelField[],
	schemas: readonly PanelSchema[],
): Pick<RawFindManyOptions, "populate"> & { select: readonly string[] } {
	const select = ["id"];
	const populate: Record<string, PopulateOptions<DatrixRecord>> = {};
	for (const field of columns) {
		const { name, relation } = field;
		if (!relation) {
			select.push(name);
			continue;
		}
		const target = findSchema(schemas, relation.model);
		if (!target) continue;
		populate[name] = {
			...linkOptions(target),
			...(isToMany(field) && {
				limit: CELL_RELATIONS + 1,
				orderBy: [{ field: "id", direction: "asc" as const }],
			}),
		};
	}
	return {
		select,
		...(Object.keys(populate).length > 0 && { populate }),
	};
}

/**
 * Options of `findMany` for one page. It asks for one record more than the page
 * has, which tells whether there is a next page without waiting for the count.
 */
export function listOptions(
	view: TableView,
	schemas: readonly PanelSchema[],
): ListOptions {
	const { select, ...options } = columnOptions(view.columns, schemas);
	const direction: OrderDirection = view.sort.descending ? "desc" : "asc";
	return {
		...options,
		// SQL requires it when a filter on a relation makes the rows DISTINCT
		select: [...new Set([...select, view.sort.field])],
		...(view.where && { where: view.where }),
		// The id makes the order unique, otherwise pages could overlap
		orderBy: [...new Set([view.sort.field, "id"])].map((field) => ({
			field,
			direction,
		})),
		limit: view.size + 1,
		offset: (view.page - 1) * view.size,
	};
}
