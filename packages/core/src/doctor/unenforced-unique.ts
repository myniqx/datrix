import type { StructureInspector } from "../types/adapter";
import {
	findMissingIndexes,
	findTooStrictIndexes,
	getIndexColumns,
} from "./index-records";
import type { DoctorTable } from "./types";
import { findUnenforcedColumns } from "./unique-fields";

/**
 * Columns `_datrix` records as unique while the database accepts duplicates,
 * or accepts too little.
 */
export interface UnenforcedUnique {
	readonly table: string;
	readonly columns: readonly string[];
	/** It refuses duplicates, but also a second row without a value */
	readonly refusesEmpty?: true;
}

/**
 * The part of the index checks `migrate` can afford on every run: at most one
 * look at the indexes of each table with something unique, never at its rows.
 */
export async function findUnenforcedUnique(
	inspector: StructureInspector,
	tables: readonly DoctorTable[],
): Promise<readonly UnenforcedUnique[]> {
	const found = new Map<string, UnenforcedUnique>();
	for (const table of tables) {
		const { name, stored } = table;
		if (
			!stored.indexes?.some((index) => index.unique) &&
			findUnenforcedColumns(table, []).length === 0
		) {
			continue;
		}
		const physical = await inspector.getIndexes(name);
		for (const columns of [
			...findUnenforcedColumns(table, physical).map((column) => [column]),
			...findMissingIndexes(stored, physical)
				.filter((index) => index.unique)
				.map((index) => getIndexColumns(index, stored)),
		]) {
			found.set(JSON.stringify([name, columns]), { table: name, columns });
		}
		for (const { index } of findTooStrictIndexes(stored, physical)) {
			const columns = getIndexColumns(index, stored);
			found.set(JSON.stringify([name, columns]), {
				table: name,
				columns,
				refusesEmpty: true,
			});
		}
	}
	return [...found.values()];
}
