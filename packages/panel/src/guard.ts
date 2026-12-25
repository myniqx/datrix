/**
 * Checks the arguments of a data call and masks its result.
 *
 * The checks accept every shape the query builder accepts and ignore the rest:
 * malformed input is reported by the query builder.
 */

import type {
	RelationField,
	SchemaDefinition,
	WhereClause,
} from "@datrix/core";
import type { SchemaAccess } from "./access";
import { PanelError } from "./errors";
import type { MediaFiles } from "./media";
import {
	DATA_METHODS,
	type DataMethod,
	SENSITIVE_MASK,
} from "./shared/protocol";

type PlainObject = Record<string, unknown>;

/**
 * Accepted options per method. Core has internal ones (`action`) that change
 * what hooks see, so unknown keys are refused.
 */
const RETURNING = ["select", "populate", "noReturning"];
const OPTIONS: Partial<Record<DataMethod, readonly string[]>> = {
	findOne: RETURNING,
	findById: RETURNING,
	findMany: [
		...RETURNING,
		"where",
		"orderBy",
		"limit",
		"offset",
		"groupBy",
		"having",
		"distinct",
	],
	countMany: ["where", "groupBy", "having"],
	create: RETURNING,
	createMany: RETURNING,
	update: RETURNING,
	updateMany: RETURNING,
	upsert: [...RETURNING, "conflictOn", "update"],
	upsertMany: [...RETURNING, "conflictOn", "update"],
	delete: RETURNING,
	deleteMany: RETURNING,
};

const READ_METHODS: ReadonlySet<DataMethod> = new Set([
	"findOne",
	"findById",
	"findMany",
	"count",
	"countMany",
]);

function isObject(value: unknown): value is PlainObject {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!(value instanceof Date) &&
		!(value instanceof RegExp)
	);
}

function asArray(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [value];
}

export class Guard {
	constructor(
		private readonly access: SchemaAccess,
		private readonly media: MediaFiles,
	) {}

	/** Throws when the call is not allowed. Returns the schema it works on. */
	check(method: DataMethod, args: readonly unknown[]): SchemaDefinition {
		if (args.length > DATA_METHODS[method]) {
			throw new PanelError(
				`Too many arguments for ${method}`,
				"PANEL_INVALID_REQUEST",
			);
		}
		const schema = this.access.get(args[0]);
		if (!READ_METHODS.has(method)) this.requireWritable(schema);

		switch (method) {
			case "findOne":
			case "deleteMany":
				this.checkWhere(schema, args[1]);
				this.checkOptions(method, schema, args[2]);
				break;
			case "count":
				this.checkWhere(schema, args[1]);
				break;
			case "findMany":
			case "countMany":
				this.checkOptions(method, schema, args[1]);
				break;
			case "findById":
			case "delete":
				this.checkId(args[1]);
				this.checkOptions(method, schema, args[2]);
				break;
			case "create":
			case "createMany":
			case "upsert":
			case "upsertMany":
				this.checkData(schema, args[1]);
				this.checkOptions(method, schema, args[2]);
				break;
			case "update":
				this.checkId(args[1]);
				this.checkData(schema, args[2]);
				this.checkOptions(method, schema, args[3]);
				break;
			case "updateMany":
				this.checkWhere(schema, args[1]);
				this.checkData(schema, args[2]);
				this.checkOptions(method, schema, args[3]);
				break;
		}
		return schema;
	}

	/**
	 * Copy of a result with the secret fields masked, relations included. Media
	 * records get the address of their file.
	 */
	mask(schema: SchemaDefinition, result: unknown): unknown {
		if (Array.isArray(result)) {
			return result.map((item) => this.mask(schema, item));
		}
		if (!isObject(result)) return result;

		const sensitive = this.access.sensitiveFields(schema);
		const masked: PlainObject = {};
		for (const [key, value] of Object.entries(result)) {
			if (value === null || value === undefined) {
				masked[key] = value;
			} else if (sensitive.has(key)) {
				masked[key] = SENSITIVE_MASK;
			} else {
				const target = this.relationTarget(schema, key)?.target;
				masked[key] = target ? this.mask(target, value) : value;
			}
		}
		return this.media.isMedia(schema) ? this.media.addUrls(masked) : masked;
	}

	private relationTarget(
		schema: SchemaDefinition,
		name: string,
	): { relation: RelationField; target: SchemaDefinition } | undefined {
		if (!Object.hasOwn(schema.fields, name)) return undefined;
		const field = schema.fields[name];
		if (field?.type !== "relation") return undefined;
		const target = this.access.find(field.model);
		return target && { relation: field, target };
	}

	private requireWritable(schema: SchemaDefinition): void {
		if (this.access.isReadOnly(schema)) {
			throw new PanelError(
				`'${schema.name}' is a system table and read-only in the panel`,
				"PANEL_READ_ONLY",
				{ schema: schema.name },
			);
		}
	}

	/**
	 * Names are compared as strings because the query builder uses them as keys,
	 * where `["password"]` finds the same field as `"password"`.
	 */
	private refuseSensitive(
		schema: SchemaDefinition,
		value: unknown,
		action: string,
	): void {
		const name = String(value);
		if (this.access.sensitiveFields(schema).has(name)) {
			throw new PanelError(
				`'${schema.name}.${name}' is a sensitive field, ${action} is not allowed`,
				"PANEL_SENSITIVE_FIELD",
				{ schema: schema.name, field: name },
			);
		}
	}

	/** An object here would be merged into the WHERE as operators */
	/** Core has no name for this column in queries, so the adapter is asked */
	checkReferences(
		name: unknown,
		column: unknown,
		ids: unknown,
	): { table: string; where: WhereClause } {
		const schema = this.access.get(name);
		const field =
			typeof column === "string" && Object.hasOwn(schema.fields, column)
				? schema.fields[column]
				: undefined;
		if (!field || !("references" in field) || !Array.isArray(ids)) {
			throw new PanelError(
				"Expected a schema, a foreign key and a list of ids",
				"PANEL_INVALID_REQUEST",
			);
		}
		this.refuseSensitive(schema, column, "filtering by it");
		for (const id of ids) this.checkId(id);
		return {
			table: schema.tableName ?? schema.name,
			where: { [column as string]: { $in: ids } } as WhereClause,
		};
	}

	private checkId(id: unknown): void {
		if (typeof id !== "string" && typeof id !== "number") {
			throw new PanelError(
				"id must be a string or a number",
				"PANEL_INVALID_REQUEST",
			);
		}
	}

	private checkOptions(
		method: DataMethod,
		schema: SchemaDefinition,
		options: unknown,
	): void {
		if (options === undefined) return;
		if (!isObject(options)) {
			throw new PanelError(
				`Options of ${method} must be an object`,
				"PANEL_INVALID_REQUEST",
			);
		}
		const allowed = OPTIONS[method] ?? [];
		for (const key of Object.keys(options)) {
			if (!allowed.includes(key)) {
				throw new PanelError(
					`Unknown option for ${method}: ${key}`,
					"PANEL_INVALID_REQUEST",
				);
			}
		}

		this.checkWhere(schema, options["where"]);
		this.checkWhere(schema, options["having"]);
		this.checkOrderBy(schema, options["orderBy"]);
		this.checkPopulate(schema, options["populate"]);
		for (const name of asArray(options["groupBy"])) {
			this.refuseSensitive(schema, name, "grouping by it");
		}
		// Finds existing rows by value, like a filter
		for (const name of asArray(options["conflictOn"])) {
			this.refuseSensitive(schema, name, "matching by it");
		}
		// The number of distinct rows tells which records share a value
		if (options["distinct"]) {
			for (const name of asArray(options["select"])) {
				this.refuseSensitive(schema, name, "selecting it with distinct");
			}
		}
	}

	private checkWhere(schema: SchemaDefinition, where: unknown): void {
		if (Array.isArray(where)) {
			for (const item of where) this.checkWhere(schema, item);
			return;
		}
		if (!isObject(where)) return;

		for (const [key, value] of Object.entries(where)) {
			if (key === "$and" || key === "$or" || key === "$not") {
				this.checkWhere(schema, value);
				continue;
			}
			this.refuseSensitive(schema, key, "filtering by it");
			const target = this.relationTarget(schema, key)?.target;
			if (target) this.checkWhere(target, value);
		}
	}

	/** `["-name"]`, `{ name: "asc" }` or `[{ field, direction }]` */
	private checkOrderBy(schema: SchemaDefinition, orderBy: unknown): void {
		for (const item of asArray(orderBy)) {
			const names = isObject(item)
				? [item["field"], ...Object.keys(item)]
				: [item, String(item).replace(/^-/, "")];
			for (const name of names) {
				this.refuseSensitive(schema, name, "sorting by it");
			}
		}
	}

	/** Only the object form has nested options to check */
	private checkPopulate(schema: SchemaDefinition, populate: unknown): void {
		if (!isObject(populate)) return;
		for (const [name, options] of Object.entries(populate)) {
			const target = this.relationTarget(schema, name)?.target;
			if (!target || !isObject(options)) continue;
			this.checkWhere(target, options["where"]);
			this.checkOrderBy(target, options["orderBy"]);
			this.checkPopulate(target, options["populate"]);
		}
	}

	private checkData(schema: SchemaDefinition, data: unknown): void {
		for (const item of asArray(data)) {
			if (!isObject(item)) continue;
			for (const [key, value] of Object.entries(item)) {
				if (
					value === SENSITIVE_MASK &&
					this.access.sensitiveFields(schema).has(key)
				) {
					throw new PanelError(
						`'${schema.name}.${key}' still contains the mask; leave the field out to keep its value`,
						"PANEL_SENSITIVE_FIELD",
						{ schema: schema.name, field: key },
					);
				}
				const relation = this.relationTarget(schema, key);
				if (relation) {
					this.checkRelationData(relation.relation, relation.target, value);
				}
			}
		}
	}

	private checkRelationData(
		relation: RelationField,
		target: SchemaDefinition,
		value: unknown,
	): void {
		if (value === undefined) return;
		const operations = isObject(value) ? value : {};
		const nested = ["create", "update", "delete"].filter(
			(key) => operations[key] !== undefined,
		);
		if (nested.length > 0) this.requireWritable(target);

		const links =
			nested.length === 0 ||
			["connect", "disconnect", "set"].some(
				(key) => operations[key] !== undefined,
			);
		if (links && !this.access.mayLink(relation, target)) {
			this.requireWritable(target);
		}

		this.checkData(target, operations["create"]);
		for (const item of asArray(operations["update"])) {
			if (!isObject(item)) continue;
			this.checkWhere(target, item["where"]);
			this.checkData(target, item["data"]);
		}
	}
}
