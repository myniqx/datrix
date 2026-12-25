/**
 * Field permissions of filters and sorting
 *
 * A filter on a field answers questions about its value, even if the value is
 * left out of the response. So whatever is returned here, the count included,
 * must not depend on values the caller may not read.
 */

import type {
	DatrixEntry,
	FieldDefinition,
	FieldPermission,
	ParsedQuery,
	PopulateClause,
	SchemaDefinition,
	WhereClause,
} from "@datrix/core";
import { isPermissionFn } from "@datrix/core";
import { handlerError } from "../errors/api-error";
import { evaluatePermissionValue } from "./permission";
import type { RequestContext } from "./types";

type Condition = Record<string, unknown>;

const NOTHING = { id: { $in: [] } };

function isCondition(value: unknown): value is Condition {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!(value instanceof Date)
	);
}

function getField(
	schema: SchemaDefinition,
	name: string,
): FieldDefinition | undefined {
	return Object.hasOwn(schema.fields, name) ? schema.fields[name] : undefined;
}

/** `record`: only a function can tell, for each record */
function readAccess(
	field: FieldDefinition | undefined,
	ctx: RequestContext,
): "allowed" | "denied" | "record" {
	const read = (field?.permission as FieldPermission | undefined)?.read;
	if (read === undefined || read === true) return "allowed";
	if (isPermissionFn(read)) return "record";
	if (!Array.isArray(read)) return "denied";
	if (ctx.user && read.includes(ctx.user.role)) return "allowed";
	return read.some((value) => isPermissionFn(value)) ? "record" : "denied";
}

interface Usage {
	/** Fields of the schema itself whose function has to be asked */
	readonly byRecord: Set<string>;
	/** Uses a field the caller can never read, or not without the related record */
	denied: boolean;
}

function collectWhere(
	where: unknown,
	schema: SchemaDefinition,
	ctx: RequestContext,
	usage: Usage,
	related = false,
): void {
	if (Array.isArray(where)) {
		for (const item of where) collectWhere(item, schema, ctx, usage, related);
		return;
	}
	if (!isCondition(where)) return;
	for (const [key, value] of Object.entries(where)) {
		if (key === "$and" || key === "$or" || key === "$not") {
			collectWhere(value, schema, ctx, usage, related);
			continue;
		}
		const field = getField(schema, key);
		collectField(key, field, ctx, usage, related);
		const target =
			field?.type === "relation"
				? ctx.datrix.getSchema(field.model)
				: undefined;
		if (target) collectWhere(value, target, ctx, usage, true);
	}
}

function collectField(
	name: string,
	field: FieldDefinition | undefined,
	ctx: RequestContext,
	usage: Usage,
	related: boolean,
): void {
	const access = readAccess(field, ctx);
	if (access === "allowed") return;
	if (access === "denied" || related) usage.denied = true;
	else usage.byRecord.add(name);
}

function collectOrderBy(
	orderBy: unknown,
	schema: SchemaDefinition,
	ctx: RequestContext,
	usage: Usage,
	related = false,
): void {
	const items: readonly unknown[] = Array.isArray(orderBy)
		? orderBy
		: [orderBy];
	for (const item of items) {
		const names = isCondition(item)
			? typeof item["field"] === "string"
				? [item["field"]]
				: Object.keys(item)
			: typeof item === "string"
				? [item.replace(/^-/, "")]
				: [];
		for (const name of names) {
			collectField(name, getField(schema, name), ctx, usage, related);
		}
	}
}

/** Relations that are filtered or sorted by an unreadable field come back empty */
function restrictPopulate(
	populate: unknown,
	schema: SchemaDefinition,
	ctx: RequestContext,
): unknown {
	if (!isCondition(populate)) return populate;
	return Object.fromEntries(
		Object.entries(populate).map(([name, options]) => {
			const field = getField(schema, name);
			const target =
				field?.type === "relation"
					? ctx.datrix.getSchema(field.model)
					: undefined;
			if (!target || !isCondition(options)) return [name, options];

			const usage: Usage = { byRecord: new Set(), denied: false };
			collectWhere(options["where"], target, ctx, usage, true);
			collectOrderBy(options["orderBy"], target, ctx, usage, true);
			const { orderBy, ...rest } = options;
			return [
				name,
				{
					...rest,
					...(orderBy !== undefined && !usage.denied && { orderBy }),
					...(usage.denied && { where: NOTHING }),
					...(rest["populate"] !== undefined && {
						populate: restrictPopulate(rest["populate"], target, ctx),
					}),
				},
			];
		}),
	);
}

export function restrictQuery(
	query: ParsedQuery,
	schema: SchemaDefinition,
	ctx: RequestContext,
): ParsedQuery {
	if (query.populate === undefined) return query;
	return {
		...query,
		populate: restrictPopulate(
			query.populate,
			schema,
			ctx,
		) as PopulateClause<DatrixEntry>,
	};
}

/**
 * The filter without its conditions on `fields`: it finds at least the records
 * of the original one, and says nothing about those fields. undefined: finds
 * every record.
 */
function withoutFields(
	where: Condition,
	fields: ReadonlySet<string>,
): Condition | undefined {
	const kept: Condition = {};
	for (const [key, value] of Object.entries(where)) {
		if ((key === "$and" || key === "$or") && Array.isArray(value)) {
			const branches = value.map((item) =>
				isCondition(item) ? withoutFields(item, fields) : item,
			);
			const rest = branches.filter((item) => item !== undefined);
			if (key === "$or" && rest.length < branches.length) continue;
			if (rest.length > 0 || branches.length === 0) kept[key] = rest;
		} else if (key === "$not") {
			if (!usesFields(value, fields)) kept[key] = value;
		} else if (!fields.has(key)) {
			kept[key] = value;
		}
	}
	return Object.keys(kept).length > 0 ? kept : undefined;
}

function usesFields(where: unknown, fields: ReadonlySet<string>): boolean {
	if (Array.isArray(where)) {
		return where.some((item) => usesFields(item, fields));
	}
	if (!isCondition(where)) return false;
	return Object.entries(where).some(
		([key, value]) =>
			fields.has(key) ||
			((key === "$and" || key === "$or" || key === "$not") &&
				usesFields(value, fields)),
	);
}

function isUnique(schema: SchemaDefinition, name: string): boolean {
	const field = getField(schema, name);
	return (
		(field !== undefined && "unique" in field && field.unique === true) ||
		(schema.indexes ?? []).some(
			(index) =>
				index.unique === true &&
				index.fields.length === 1 &&
				index.fields[0] === name,
		)
	);
}

/** Whether a unique field alone keeps the result within `max` records */
function findsFew(
	where: unknown,
	schema: SchemaDefinition,
	max: number,
): boolean {
	if (!isCondition(where)) return false;
	return Object.entries(where).some(([key, value]) => {
		if (key === "$and") {
			return (
				Array.isArray(value) &&
				value.some((item) => findsFew(item, schema, max))
			);
		}
		if (!isUnique(schema, key)) return false;
		const wanted: unknown = isCondition(value)
			? "$eq" in value
				? [value["$eq"]]
				: value["$in"]
			: [value];
		return (
			Array.isArray(wanted) &&
			wanted.length <= max &&
			wanted.every((item) => item !== null && item !== undefined)
		);
	});
}

/**
 * All records of a list request whose filter or order uses unreadable fields,
 * without those the caller may not ask about. undefined: no such field.
 */
export async function findReadableMatches(
	schema: SchemaDefinition,
	ctx: RequestContext,
): Promise<DatrixEntry[] | undefined> {
	const query = ctx.query;
	const usage: Usage = { byRecord: new Set(), denied: false };
	collectWhere(query?.where, schema, ctx, usage);
	collectOrderBy(query?.orderBy, schema, ctx, usage);
	if (usage.denied) return [];
	if (usage.byRecord.size === 0) return undefined;

	const { datrix } = ctx;
	const max = ctx.limits.maxPermissionScan;
	const where = query?.where as Condition | undefined;
	if (!findsFew(where, schema, max)) {
		// Counting the matches themselves would tell how many there are
		const candidates = await datrix.count(
			schema.name,
			where && (withoutFields(where, usage.byRecord) as WhereClause),
		);
		if (candidates > max) {
			throw handlerError.permissionScanExceeded([...usage.byRecord], max);
		}
	}

	const records = await datrix.findMany(schema.name, {
		where: query?.where,
		select: query?.select,
		populate: query?.populate,
		orderBy: query?.orderBy,
	});
	const readable: DatrixEntry[] = [];
	for (const record of records) {
		let allowed = true;
		for (const name of usage.byRecord) {
			const { read } = schema.fields[name]!.permission as FieldPermission;
			allowed = await evaluatePermissionValue(read, ctx, record);
			if (!allowed) break;
		}
		if (allowed) readable.push(record);
	}
	return readable;
}
