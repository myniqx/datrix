/**
 * Fields that become required while rows have no value for them.
 *
 * Databases disagree on this: PostgreSQL refuses, MySQL writes values such as
 * '' or 0 into the rows, MongoDB and json leave them without one. So the rows
 * are looked up first, and get a declared default or the value given as answer.
 */

import type {
	AlterOperation,
	DatabaseAdapter,
	DuplicateSummary,
	RowSummary,
} from "../types/adapter";
import type { DatrixEntry, IdValue } from "../types/core/entry";
import {
	MigrationSystemError,
	type MigrationOperation,
} from "../types/core/migration";
import type { WhereClause } from "../types/core/query-builder";
import type { FieldDefinition } from "../types/core/schema";
import { coerceValue } from "../query-builder/where";
import { validateField } from "../validator/field-validator";
import { getFieldReference } from "./structure";

/** Shown instead of the values of `sensitive` fields */
export const MASK = "***";

/** Value written into the rows of a table that have none in a column */
export interface ColumnFill {
	readonly value: unknown;
	/** The column is being added, so every row gets the value */
	readonly all: boolean;
	readonly sensitive: boolean;
	/** Whether the optional column differs from the current one */
	readonly relaxes: boolean;
}

/** Fills by `<table>.<column>`, under their new names */
export type ColumnFills = ReadonlyMap<string, ColumnFill>;

/** Whether every row has to have a value in the column. Ids are generated. */
export function isRequiredColumn(definition: FieldDefinition): boolean {
	return (
		definition.required === true &&
		definition.type !== "relation" &&
		!("primary" in definition && definition.primary) &&
		!("autoIncrement" in definition && definition.autoIncrement)
	);
}

/** Relations have checks of their own */
export function needsValue(definition: FieldDefinition): boolean {
	return isRequiredColumn(definition) && !getFieldReference(definition);
}

/**
 * Columns with rows that have no value. A table without such rows takes a
 * single query, whatever the number of columns.
 */
export async function findEmptyColumns(
	adapter: DatabaseAdapter,
	table: string,
	columns: readonly string[],
	sampleSize: number,
): Promise<ReadonlyMap<string, RowSummary>> {
	const found = new Map<string, RowSummary>();
	if (columns.length === 0) return found;
	const { metadata } = await adapter.executeQuery<DatrixEntry>({
		type: "count",
		table,
		where: {
			$or: columns.map((column) => ({ [column]: { $null: true } })),
		} as unknown as WhereClause<DatrixEntry>,
	});
	if (!metadata.count) return found;
	for (const column of columns) {
		const rows = await adapter.findRows!(
			table,
			{ kind: "null", column },
			sampleSize,
		);
		if (rows.count > 0) found.set(column, rows);
	}
	return found;
}

/**
 * Default that also goes for existing rows, as adapters write it when they add
 * a column. A function makes a value for one new record, so it does not count.
 */
export function getRowDefault(definition: FieldDefinition): unknown {
	const { default: value } = definition;
	return value === null || typeof value === "function" ? undefined : value;
}

/** Text of an answer as a value of the field, not validated yet */
export function parseFieldValue(
	text: string,
	definition: FieldDefinition,
	column: string,
): unknown {
	if (definition.type === "string" || definition.type === "enum") return text;
	if (text.trim() !== "") {
		try {
			const value = coerceValue(text.trim(), definition, column);
			// JSON has no dates
			return definition.type === "array" && definition.items.type === "date"
				? (value as unknown[]).map((entry) =>
						coerceValue(entry, definition.items, column),
					)
				: value;
		} catch {
			// Reported below, without the text
		}
	}
	throw new MigrationSystemError(
		`Not a value for '${column}': expected ${describeFieldValue(definition)}`,
		"VALIDATION_ERROR",
	);
}

const EXPECTED: Partial<Record<FieldDefinition["type"], string>> = {
	number: "a number",
	boolean: "true or false",
	date: "a date such as 2026-01-31T12:00:00Z",
	uuid: "a UUID",
	json: "JSON",
	array: "a JSON array",
	string: "a text",
};

export const describeFieldValue = (definition: FieldDefinition): string =>
	definition.type === "enum"
		? `one of ${definition.values.join(", ")}`
		: (EXPECTED[definition.type] ?? definition.type);

/** @throws when the field does not accept the value */
export function checkFieldValue(
	value: unknown,
	definition: FieldDefinition,
	column: string,
): void {
	const result = validateField(value, definition, column);
	if (result.success) return;
	const reasons = result.error.map(({ code, message }) =>
		// Messages can contain the value
		definition.sensitive ? code : message,
	);
	throw new MigrationSystemError(
		`'${column}' does not accept this value: ${reasons.join("; ")}`,
		"VALIDATION_ERROR",
	);
}

/** A function makes a value for one new record, and cannot be written */
export function relaxDefinition(definition: FieldDefinition): FieldDefinition {
	const relaxed = { ...definition, required: false } as FieldDefinition;
	if (typeof relaxed.default === "function") {
		delete (relaxed as { default?: unknown }).default;
	}
	return relaxed;
}

const alterTable = (
	tableName: string,
	operation: AlterOperation,
): MigrationOperation => ({
	type: "alterTable",
	tableName,
	operations: [operation],
});

/**
 * Write the values on the way to the new column definition: the column is
 * optional until every row has one.
 */
export function applyFills(
	operations: readonly MigrationOperation[],
	fills: ColumnFills,
): readonly MigrationOperation[] {
	if (fills.size === 0) return operations;
	return operations.flatMap((operation) => {
		if (operation.type !== "alterTable") return [operation];
		const { tableName } = operation;
		return operation.operations.flatMap((op): MigrationOperation[] => {
			const fill =
				op.type === "addColumn" || op.type === "modifyColumn"
					? fills.get(`${tableName}.${op.column}`)
					: undefined;
			if (!fill || (op.type !== "addColumn" && op.type !== "modifyColumn")) {
				return [alterTable(tableName, op)];
			}
			const { column } = op;
			const definition =
				op.type === "addColumn" ? op.definition : op.newDefinition;
			const relaxed = relaxDefinition(definition);
			const steps: MigrationOperation[] = [
				fillOperation(tableName, column, fill),
				alterTable(tableName, {
					type: "modifyColumn",
					column,
					newDefinition: definition,
				}),
			];
			if (op.type === "addColumn") {
				steps.unshift(alterTable(tableName, { ...op, definition: relaxed }));
			} else if (fill.relaxes) {
				steps.unshift(alterTable(tableName, { ...op, newDefinition: relaxed }));
			}
			return steps;
		});
	});
}

function fillOperation(
	table: string,
	column: string,
	fill: ColumnFill,
): MigrationOperation {
	const value = fill.sensitive ? MASK : fill.value;
	return {
		type: "dataTransfer",
		description: `Set '${table}.${column}' to ${JSON.stringify(value)} where it has no value`,
		fill: { table, column, value },
		execute: async (runner) => {
			try {
				await runner.executeQuery<DatrixEntry>({
					type: "update",
					table,
					data: { [column]: fill.value } as Partial<DatrixEntry>,
					where: { [column]: { $null: true } } as WhereClause<DatrixEntry>,
				});
			} catch (error) {
				if (!fill.sensitive) throw error;
				// Databases quote the value, and the message is kept in the history
				throw new MigrationSystemError(
					`Could not write the value into '${table}.${column}'`,
					"MIGRATION_ERROR",
				);
			}
		},
	};
}

/** A column of a unique constraint, as it will be */
export interface UniqueColumn {
	/** Name it has right now, null if it is still to be added */
	readonly current: string | null;
	readonly fill: Pick<ColumnFill, "value" | "all"> | undefined;
}

type FilledColumn = {
	readonly current: string;
	readonly fill: NonNullable<UniqueColumn["fill"]>;
};

/** Rows that will have the same values in unique columns once they are filled */
export async function findFilledDuplicates(
	adapter: DatabaseAdapter,
	table: string,
	columns: readonly UniqueColumn[],
	sampleSize: number,
): Promise<DuplicateSummary> {
	const none: DuplicateSummary = { count: 0, samples: [] };
	// A new column without a value: rows are not compared
	if (columns.some(({ current, fill }) => current === null && !fill)) {
		return none;
	}
	// The others are the same in every row
	const varying = columns.filter(({ fill }) => !fill?.all);
	const filled = varying.filter(({ fill }) => fill) as FilledColumn[];
	const untouched = varying.flatMap(({ current, fill }) =>
		fill ? [] : [current!],
	);
	const find = (names: readonly string[], size: number) =>
		adapter.findDuplicates!(table, names, size);

	// Rows that differ here stay different
	if (filled.length > 0 && untouched.length > 0) {
		if ((await find(untouched, 1)).count === 0) return none;
	}

	/** Values of the varying columns, by their current name */
	const groups: { values: Map<string, unknown>; count: number }[] = [];
	const existing =
		varying.length > 0
			? await find(
					varying.map(({ current }) => current!),
					sampleSize,
				)
			: none;

	const isEmptyOr = (column: string, value: unknown) => ({
		$or: [
			{ [column]: { $null: true } },
			// Lists and objects cannot be compared
			...(isScalar(value) ? [{ [column]: { $eq: value } }] : []),
		],
	});
	const where = (conditions: readonly object[]) =>
		conditions.length > 0
			? { where: { $and: conditions } as unknown as WhereClause<DatrixEntry> }
			: {};

	// Each combination of filled columns that get or have the written value,
	// while the others have another one. Usually there is one filled column.
	for (let bits = 1; bits < 2 ** filled.length; bits++) {
		const written = filled.filter((_, i) => bits & (1 << i));
		const others = filled.filter((_, i) => !(bits & (1 << i)));
		const groupBy = [...others.map(({ current }) => current), ...untouched];
		const { metadata } = await adapter.executeQuery<DatrixEntry>({
			type: "count",
			table,
			...where([
				...written.map(({ current, fill }) => isEmptyOr(current, fill.value)),
				...others.map(({ current, fill }) => ({
					[current]: { $ne: fill.value, $null: false },
				})),
				...untouched.map((column) => ({ [column]: { $null: false } })),
			]),
			...(groupBy.length > 0 && { groupBy }),
		});
		const counted =
			groupBy.length > 0
				? (metadata.countMany ?? [])
				: [{ count: metadata.count ?? 0 }];
		for (const { count, ...group } of counted) {
			if (Number(count) < 2) continue;
			groups.push({
				values: new Map([
					...written.map(({ current, fill }) => [current, fill.value] as const),
					...Object.entries(group),
				]),
				count: Number(count),
			});
		}
	}
	if (varying.length === 0) {
		const { metadata } = await adapter.executeQuery<DatrixEntry>({
			type: "count",
			table,
		});
		if ((metadata.count ?? 0) > 1) {
			groups.push({ values: new Map(), count: metadata.count! });
		}
	}

	const samples: DuplicateSummary["samples"][number][] = [];
	for (const { values, count } of groups.slice(0, sampleSize)) {
		const { rows } = await adapter.executeQuery<DatrixEntry>({
			type: "select",
			table,
			select: ["id"],
			...where(
				varying.map(({ current, fill }) => {
					const value = values.get(current!);
					return fill && isSame(value, fill.value)
						? isEmptyOr(current!, value)
						: { [current!]: { $eq: value } };
				}),
			),
			orderBy: [{ field: "id", direction: "asc" }],
			limit: sampleSize,
		});
		samples.push({
			values: columns.map(({ current, fill }) =>
				fill?.all ? fill.value : values.get(current!),
			),
			rows: { count, sampleIds: rows.map((row) => row.id as IdValue) },
		});
	}

	// Rows with the written value are part of a group above
	const others = existing.samples.filter(
		({ values }) =>
			!varying.some(({ fill }, i) => fill && isSame(values[i], fill.value)),
	);
	for (const { values, rows } of others) {
		let next = 0;
		samples.push({
			values: columns.map(({ fill }) =>
				fill?.all ? fill.value : values[next++],
			),
			rows,
		});
	}
	return {
		count:
			groups.length +
			existing.count -
			(existing.samples.length - others.length),
		samples: samples.slice(0, sampleSize),
	};
}

const isScalar = (value: unknown): boolean =>
	typeof value !== "object" || value instanceof Date;

const isSame = (a: unknown, b: unknown): boolean =>
	JSON.stringify(a) === JSON.stringify(b);
