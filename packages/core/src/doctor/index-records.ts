import { getColumnName, getIndexName } from "../migration/structure";
import type { AlterOperation, PhysicalIndex } from "../types/adapter";
import type { IndexDefinition, SchemaDefinition } from "../types/core/schema";
import type { DoctorCheck, DoctorIssue, DoctorTable } from "./types";

/** Relations are indexed by their foreign key */
export function getIndexColumns(
	index: IndexDefinition,
	schema: SchemaDefinition,
): readonly string[] {
	return index.fields.map((name) => getColumnName(schema.fields, name));
}

/** Indexes recorded in `_datrix` that are not in `physical` */
export function findMissingIndexes(
	stored: SchemaDefinition,
	physical: readonly PhysicalIndex[],
): readonly IndexDefinition[] {
	return (stored.indexes ?? []).filter(
		(index) => !physical.some((p) => matches(index, p, stored)),
	);
}

/**
 * Unique indexes recorded in `_datrix` that let only one row be without a value
 * in an optional column, together with the index in the database.
 */
export function findTooStrictIndexes(
	stored: SchemaDefinition,
	physical: readonly PhysicalIndex[],
): readonly {
	readonly index: IndexDefinition;
	readonly existing: PhysicalIndex;
}[] {
	return (stored.indexes ?? []).flatMap((index) => {
		const existing = index.unique
			? physical.find(
					(p) =>
						matches(index, p, stored) &&
						p.emptyAsValue?.some((column) => !stored.fields[column]?.required),
				)
			: undefined;
		return existing ? [{ index, existing }] : [];
	});
}

/**
 * Same columns and uniqueness. The index type is ignored: databases may
 * substitute it silently (InnoDB turns HASH into BTREE).
 */
function matches(
	index: IndexDefinition,
	physical: PhysicalIndex,
	schema: SchemaDefinition,
): boolean {
	const columns = [...getIndexColumns(index, schema)].sort().join();
	return (
		(index.unique ?? false) === physical.unique &&
		(columns === [...physical.fields].sort().join() ||
			(physical.endsWithId === true &&
				columns === [...physical.fields, "id"].sort().join()))
	);
}

function servesOrderBy(
	{ fields, lacksId, emptyFirst }: PhysicalIndex,
	stored: SchemaDefinition,
): boolean {
	const isOptional = (column: string): boolean =>
		column !== "id" && stored.fields[column]?.required !== true;
	return (
		!lacksId &&
		(!emptyFirst ||
			fields.every((c) => isOptional(c) === emptyFirst.includes(c)))
	);
}

/** Recorded indexes that an older version created and that do not serve `orderBy` */
export function findOutdatedIndexes(
	stored: SchemaDefinition,
	physical: readonly PhysicalIndex[],
): readonly {
	readonly index: IndexDefinition;
	readonly existing: PhysicalIndex;
}[] {
	return (stored.indexes ?? []).flatMap((index) => {
		const existing = physical.find((p) => matches(index, p, stored));
		return existing && !servesOrderBy(existing, stored)
			? [{ index, existing }]
			: [];
	});
}

/**
 * `_datrix` must list exactly the datrix indexes that exist in the database.
 *
 * Versions up to 0.3.1 did not record index changes made on existing tables,
 * which made every following migration repeat them.
 */
export const indexRecordsCheck: DoctorCheck = {
	id: "index-records",
	title: "Index records",

	async detect({ adapter, inspector, tables }) {
		if (!inspector) return [];
		const issues: DoctorIssue[] = [];

		const inspect = async ({ name: table, schema, stored }: DoctorTable) => {
			const physical = await inspector.getIndexes(table);
			const recorded = stored.indexes ?? [];
			const report = (
				message: string,
				fixDescription: string,
				operation: AlterOperation,
			): void => {
				issues.push({
					check: "index-records",
					table,
					message,
					fixDescription,
					fix: () => adapter.alterTable(table, [operation]),
				});
			};

			for (const index of findMissingIndexes(stored, physical)) {
				const indexName = getIndexName(table, index);
				report(
					`index '${indexName}' is recorded in _datrix but missing in the database`,
					"remove the record (datrix migrate recreates the index if the schema still declares it)",
					{ type: "dropMetaIndex", indexName },
				);
			}

			for (const { index, existing } of findOutdatedIndexes(stored, physical)) {
				issues.push({
					check: "index-records",
					table,
					message: `index '${existing.name}' was created by an older version and does not help with orderBy`,
					fixDescription: "create the index again",
					fix: async () => {
						await adapter.dropIndex(table, existing.name);
						await adapter.addIndex(table, index);
					},
				});
			}

			for (const index of schema.indexes ?? []) {
				if (recorded.some((r) => physicalTwin(r, index, stored, schema))) {
					continue;
				}
				const indexName = getIndexName(table, index);
				const existing = physical.find((p) => p.name === indexName);
				if (!existing) continue; // not migrated yet

				if (matches(index, existing, schema)) {
					report(
						`index '${indexName}' exists in the database but is not recorded in _datrix`,
						"record the index",
						{ type: "addMetaIndex", index },
					);
				} else if (
					// a recorded index under this name is replaced by migrate
					!recorded.some((r) => getIndexName(table, r) === indexName)
				) {
					issues.push({
						check: "index-records",
						table,
						message: `index '${indexName}' exists in the database with a different definition than the schema`,
						details: [
							`database: ${existing.unique ? "unique " : ""}(${existing.fields.join(", ")})`,
							"Drop it manually, then run datrix migrate.",
						],
					});
				}
			}
		};

		for (const table of tables) await inspect(table);
		return issues;
	},
};

/**
 * Whether a recorded index covers the same columns as a declared one.
 */
function physicalTwin(
	recorded: IndexDefinition,
	declared: IndexDefinition,
	stored: SchemaDefinition,
	schema: SchemaDefinition,
): boolean {
	const asPhysical: PhysicalIndex = {
		name: "",
		unique: recorded.unique ?? false,
		fields: getIndexColumns(recorded, stored),
	};
	return matches(declared, asPhysical, schema);
}
