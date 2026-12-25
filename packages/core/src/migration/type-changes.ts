/**
 * Fields whose existing values may not fit their new definition: another type,
 * fewer enum values or a shorter `maxLength`.
 *
 * Databases convert values differently and stop at the first one that does not
 * fit, so core converts them, and looks at all of them before anything changes.
 */

import type {
	DatabaseAdapter,
	DuplicateSummary,
	QueryRunner,
	RowSummary,
	SchemaOperations,
} from "../types/adapter";
import type { DatrixEntry, IdValue } from "../types/core/entry";
import {
	MigrationSystemError,
	type MigrationOperation,
} from "../types/core/migration";
import type { WhereClause } from "../types/core/query-builder";
import type { FieldDefinition, IndexDefinition } from "../types/core/schema";
import { normalizeUuid } from "../schema/id";
import { validateField } from "../validator/field-validator";
import { type ColumnFill, relaxDefinition } from "./missing-values";
import { getFieldReference, shortenIdentifier } from "./structure";

const PAGE_SIZE = 1000;

/** PostgreSQL has the lowest limit */
const MAX_IDENTIFIER_LENGTH = 63;

const TEXT_TYPES: ReadonlySet<string> = new Set(["string", "enum"]);

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const ISO_DATE =
	/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;

export interface TypeChange {
	readonly tableName: string;
	readonly column: string;
	readonly oldDefinition: FieldDefinition;
	readonly newDefinition: FieldDefinition;
}

export const typeChangeId = (change: {
	readonly tableName: string;
	readonly column: string;
}): string => `${change.tableName}.${change.column}`;

/** Whether the values of a column have to be looked at or converted */
export function isTypeChange(
	column: string,
	before: FieldDefinition,
	after: FieldDefinition,
): boolean {
	if (
		column === "id" ||
		before.type === "relation" ||
		after.type === "relation" ||
		getFieldReference(before) ||
		getFieldReference(after) ||
		("autoIncrement" in after && after.autoIncrement)
	) {
		return false;
	}
	return before.type !== after.type || isNarrower(before, after);
}

function isNarrower(before: FieldDefinition, after: FieldDefinition): boolean {
	if (before.type === "enum" && after.type === "enum") {
		return before.values.some((value) => !after.values.includes(value));
	}
	return (
		before.type === "string" &&
		after.type === "string" &&
		after.maxLength !== undefined &&
		after.maxLength < (before.maxLength ?? Infinity)
	);
}

/** Whether the database can keep the values as they are */
function keepsValues(before: FieldDefinition, after: FieldDefinition): boolean {
	const isJson = (type: string) => type === "json" || type === "array";
	return (
		before.type === after.type ||
		(TEXT_TYPES.has(after.type) &&
			(TEXT_TYPES.has(before.type) || before.type === "uuid")) ||
		(isJson(before.type) && isJson(after.type))
	);
}

/**
 * The value in the new type, or undefined if it does not fit. Only what the
 * database has to store counts: `min`, `pattern` and the like are for new
 * values, as when they change without the type.
 *
 * @param value - As read from the storage, not null
 */
export function convertValue(
	value: unknown,
	before: FieldDefinition,
	after: FieldDefinition,
): unknown {
	const source = readValue(value, before);
	const converted = toType(source, before, after);
	if (converted === undefined || converted === null) return undefined;
	return validateField(converted, storedPart(after), "value").success
		? converted
		: undefined;
}

/** Databases without a type of their own return another one */
function readValue(value: unknown, { type }: FieldDefinition): unknown {
	switch (type) {
		case "boolean":
			return typeof value === "number" ? value !== 0 : value;
		case "number":
			return Number(value);
		case "date":
			return value instanceof Date ? value : new Date(value as string);
		default:
			return value;
	}
}

function storedPart(field: FieldDefinition): FieldDefinition {
	switch (field.type) {
		case "string":
			return {
				type: "string",
				...(field.maxLength !== undefined && { maxLength: field.maxLength }),
			};
		case "number":
			return {
				type: "number",
				...(field.integer !== undefined && { integer: field.integer }),
			};
		case "enum":
			return { type: "enum", values: field.values };
		case "array":
			return { type: "array", items: { type: "json" } };
		default:
			return { type: field.type } as FieldDefinition;
	}
}

function toType(
	source: unknown,
	before: FieldDefinition,
	after: FieldDefinition,
): unknown {
	if (before.type === after.type) return source;
	const text = typeof source === "string" ? source.trim() : undefined;
	switch (after.type) {
		case "string":
		case "enum":
			return toText(source, before);
		case "number":
			if (typeof source === "boolean") return source ? 1 : 0;
			if (typeof source === "number") return source;
			return text === undefined ? undefined : parseNumber(text);
		case "boolean":
			if (source === true || source === 1) return true;
			if (source === false || source === 0) return false;
			if (text === "1" || text?.toLowerCase() === "true") return true;
			if (text === "0" || text?.toLowerCase() === "false") return false;
			return undefined;
		case "date":
			return text === undefined ? undefined : parseDate(text);
		case "uuid":
			return text === undefined ? undefined : normalizeUuid(text);
		case "json":
			if (before.type === "string") return parseJson(source as string);
			return source instanceof Date ? source.toISOString() : source;
		case "array": {
			const list =
				before.type === "string" ? parseJson(source as string) : source;
			return Array.isArray(list) ? list : undefined;
		}
		default:
			return undefined;
	}
}

function toText(source: unknown, before: FieldDefinition): string {
	if (source instanceof Date) return source.toISOString();
	if (before.type === "json" && typeof source === "string") {
		return JSON.stringify(source);
	}
	return typeof source === "object"
		? JSON.stringify(sortKeys(source))
		: String(source);
}

/** Databases do not keep the order of the keys, or change it */
function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, entry]) => [key, sortKeys(entry)]),
	);
}

function parseNumber(text: string): number | undefined {
	if (!DECIMAL.test(text)) return undefined;
	const value = Number(text);
	// Digits would be lost
	if (Number.isInteger(value) && !Number.isSafeInteger(value)) return undefined;
	return value;
}

/** Without a time zone it is UTC, whatever the server or this machine uses */
function parseDate(text: string): Date | undefined {
	const [, day, time = "00:00", zone = "Z"] = ISO_DATE.exec(text) ?? [];
	if (day === undefined) return undefined;
	const midnight = new Date(`${day}T00:00:00Z`);
	// JavaScript takes February 30 for March 2
	if (
		Number.isNaN(midnight.getTime()) ||
		midnight.toISOString().slice(0, 10) !== day
	) {
		return undefined;
	}
	const offset = /^[+-]\d{4}$/.test(zone)
		? `${zone.slice(0, 3)}:${zone.slice(3)}`
		: zone.toUpperCase();
	const date = new Date(`${day}T${time}${offset}`);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** A column as it is now, and what its values will be */
export interface CheckedColumn {
	/** Name after the migration */
	readonly name: string;
	/** Name right now, null if it is still to be added */
	readonly current: string | null;
	readonly change?: TypeChange | undefined;
	readonly fill?: Pick<ColumnFill, "value" | "all"> | undefined;
}

export interface CheckedConstraint {
	readonly columns: readonly CheckedColumn[];
	/** The constraint goes away in this migration */
	readonly removed: boolean;
}

export interface TypeChangeCheck {
	/** Rows whose value does not fit, by column */
	readonly unfit: ReadonlyMap<
		string,
		{ readonly rows: RowSummary; readonly values: readonly unknown[] }
	>;
	/** In the order of the constraints */
	readonly duplicates: readonly DuplicateSummary[];
}

/**
 * Read a table once and check all converted values.
 */
export async function checkTypeChanges(
	adapter: DatabaseAdapter,
	currentTable: string,
	columns: readonly (CheckedColumn & {
		readonly current: string;
		readonly change: TypeChange;
	})[],
	constraints: readonly CheckedConstraint[],
	sampleSize: number,
): Promise<TypeChangeCheck> {
	const unfit = new Map<
		string,
		{ rows: { count: number; sampleIds: IdValue[] }; values: unknown[] }
	>();
	const groups = constraints.map(
		() =>
			new Map<
				string,
				{ values: unknown[]; count: number; sampleIds: IdValue[] }
			>(),
	);
	const names = new Set(
		[...columns, ...constraints.flatMap((c) => c.columns)].flatMap(
			({ current }) => (current === null ? [] : [current]),
		),
	);

	for await (const row of readAll((after) =>
		adapter.readRows!(currentTable, [...names], after, PAGE_SIZE),
	)) {
		const id = row["id"] as IdValue;
		for (const { name, current, change } of columns) {
			const value = row[current] ?? null;
			if (
				value === null ||
				convertValue(value, change.oldDefinition, change.newDefinition) !==
					undefined
			) {
				continue;
			}
			const found = unfit.get(name) ?? {
				rows: { count: 0, sampleIds: [] },
				values: [],
			};
			unfit.set(name, found);
			if (found.rows.count++ < sampleSize) {
				found.rows.sampleIds.push(id);
				found.values.push(readValue(value, change.oldDefinition));
			}
		}
		constraints.forEach((constraint, i) => {
			const values = constraint.columns.map((column) =>
				valueAfter(row, column),
			);
			if (values.some((value) => value === null)) return;
			const key = JSON.stringify(values);
			const group = groups[i]!.get(key);
			if (!group) {
				groups[i]!.set(key, { values, count: 1, sampleIds: [id] });
			} else if (group.count++ < sampleSize) {
				group.sampleIds.push(id);
			}
		});
	}

	return {
		unfit,
		duplicates: groups.map((group) => {
			const found = [...group.values()].filter(({ count }) => count > 1);
			return {
				count: found.length,
				samples: found
					.slice(0, sampleSize)
					.map(({ values, count, sampleIds }) => ({
						values,
						rows: { count, sampleIds },
					})),
			};
		}),
	};
}

function valueAfter(
	row: Readonly<Record<string, unknown>>,
	{ current, change, fill }: CheckedColumn,
): unknown {
	if (current === null || fill?.all) return fill?.value ?? null;
	const value = row[current] ?? null;
	const converted =
		value !== null && change
			? convertValue(value, change.oldDefinition, change.newDefinition)
			: value;
	return converted ?? fill?.value ?? null;
}

type Row = Readonly<Record<string, unknown>>;

async function* readAll(
	read: (after: IdValue | undefined) => Promise<readonly Row[]>,
): AsyncGenerator<Row> {
	let after: IdValue | undefined;
	for (;;) {
		const rows = await read(after);
		yield* rows;
		if (rows.length < PAGE_SIZE) return;
		after = rows.at(-1)!["id"] as IdValue;
	}
}

export interface TypeChangeOptions {
	/**
	 * Columns have a type in the database. Then the old column stays until every
	 * value is written: MySQL cannot roll back.
	 */
	readonly fixedColumns: boolean;
	/** Columns whose values that do not fit are cleared */
	readonly cleared: ReadonlySet<string>;
	/** Indexes with the column, before and after the migration */
	readonly indexesOf: (change: TypeChange) => {
		readonly current: readonly string[];
		readonly kept: readonly IndexDefinition[];
	};
}

/**
 * Convert the values on the way to the new column definition.
 */
export function applyTypeChanges(
	operations: readonly MigrationOperation[],
	changes: ReadonlyMap<string, TypeChange>,
	options: TypeChangeOptions,
): readonly MigrationOperation[] {
	if (changes.size === 0) return operations;
	return operations.flatMap((operation): MigrationOperation[] => {
		if (operation.type !== "alterTable") return [operation];
		const { tableName } = operation;
		return operation.operations.flatMap((op): MigrationOperation[] => {
			const alter: MigrationOperation = { ...operation, operations: [op] };
			const change =
				op.type === "modifyColumn"
					? changes.get(typeChangeId({ tableName, column: op.column }))
					: undefined;
			if (
				!change ||
				(keepsValues(change.oldDefinition, change.newDefinition) &&
					!options.cleared.has(typeChangeId(change)))
			) {
				return [alter];
			}
			if (
				!options.fixedColumns ||
				keepsValues(change.oldDefinition, change.newDefinition)
			) {
				return [convertOperation(change), alter];
			}
			const { current, kept } = options.indexesOf(change);
			return [
				convertOperation(change, current),
				alter,
				...kept.map((index): MigrationOperation => ({
					type: "createIndex",
					tableName,
					index,
				})),
			];
		});
	});
}

/** @param indexes - Set if the values go into a new column */
function convertOperation(
	change: TypeChange,
	indexes?: readonly string[],
): MigrationOperation {
	const { tableName, column, oldDefinition, newDefinition } = change;
	return {
		type: "dataTransfer",
		description:
			oldDefinition.type === newDefinition.type
				? `Clear values of '${tableName}.${column}' that do not fit`
				: `Convert '${tableName}.${column}' from ${oldDefinition.type} to ${newDefinition.type}`,
		execute: async (runner) => {
			if (!indexes) {
				if (oldDefinition.required) {
					await runner.alterTable(tableName, [
						{
							type: "modifyColumn",
							column,
							newDefinition: relaxDefinition(oldDefinition),
						},
					]);
				}
				await writeConverted(runner, change, column);
				return;
			}
			const old = shortenIdentifier(
				`_datrix_old_${column}`,
				MAX_IDENTIFIER_LENGTH,
			);
			for (const index of indexes) await runner.dropIndex(tableName, index);
			await runner.alterTable(tableName, [
				{ type: "renameColumn", from: column, to: old },
			]);
			await runner.alterTable(tableName, [
				{ type: "addColumn", column, definition: emptyColumn(newDefinition) },
			]);
			await writeConverted(runner, change, old);
			await runner.alterTable(tableName, [{ type: "dropColumn", column: old }]);
		},
	};
}

/** Accepts the values in any order, and starts without one */
function emptyColumn(definition: FieldDefinition): FieldDefinition {
	const column = { ...definition, required: false } as Record<string, unknown>;
	delete column["default"];
	if (definition.type !== "array") delete column["unique"];
	return column as unknown as FieldDefinition;
}

async function writeConverted(
	runner: QueryRunner & SchemaOperations,
	change: TypeChange,
	source: string,
): Promise<void> {
	const { tableName: table, column, oldDefinition, newDefinition } = change;
	const isKept = keepsValues(oldDefinition, newDefinition);
	const read = async (after: IdValue | undefined) =>
		(
			await runner.executeQuery<DatrixEntry>({
				type: "select",
				table,
				select: ["id", source] as never,
				...(after !== undefined && {
					where: { id: { $gt: after } } as unknown as WhereClause<DatrixEntry>,
				}),
				orderBy: [{ field: "id", direction: "asc" }],
				limit: PAGE_SIZE,
			})
		).rows as unknown as readonly Row[];

	let after: IdValue | undefined;
	for (;;) {
		const rows = await read(after);
		const groups = new Map<string, { value: unknown; ids: IdValue[] }>();
		for (const row of rows) {
			const current = row[source] ?? null;
			if (current === null) continue;
			const value = convertValue(current, oldDefinition, newDefinition) ?? null;
			// Already there
			if (value === null ? source !== column : isKept) continue;
			const key = JSON.stringify(value);
			const group = groups.get(key) ?? { value, ids: [] };
			group.ids.push(row["id"] as IdValue);
			groups.set(key, group);
		}
		for (const { value, ids } of groups.values()) {
			try {
				await runner.executeQuery<DatrixEntry>({
					type: "update",
					table,
					data: { [column]: value } as Partial<DatrixEntry>,
					where: { id: { $in: ids } } as unknown as WhereClause<DatrixEntry>,
				});
			} catch (error) {
				if (!newDefinition.sensitive) throw error;
				// Databases quote the value, and the message is kept in the history
				throw new MigrationSystemError(
					`Could not write the converted values of '${table}.${column}'`,
					"MIGRATION_ERROR",
				);
			}
		}
		if (rows.length < PAGE_SIZE) return;
		after = rows.at(-1)!["id"] as IdValue;
	}
}
