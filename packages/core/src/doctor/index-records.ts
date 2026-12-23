import { getIndexName } from "../migration/structure";
import type { AlterOperation, PhysicalIndex } from "../types/adapter";
import type { IndexDefinition, SchemaDefinition } from "../types/core/schema";
import type { DoctorCheck, DoctorIssue, DoctorTable } from "./types";

/**
 * Same columns and uniqueness. The index type is ignored: databases may
 * substitute it silently (InnoDB turns HASH into BTREE).
 */
function matches(
	index: IndexDefinition,
	physical: PhysicalIndex,
	schema: SchemaDefinition,
): boolean {
	const columns = index.fields.map((name) => {
		const field = schema.fields[name];
		return field?.type === "relation" ? (field.foreignKey ?? name) : name;
	});
	return (
		(index.unique ?? false) === physical.unique &&
		[...columns].sort().join() === [...physical.fields].sort().join()
	);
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

			for (const index of recorded) {
				if (physical.some((p) => matches(index, p, stored))) continue;
				const indexName = getIndexName(table, index);
				report(
					`index '${indexName}' is recorded in _datrix but missing in the database`,
					"remove the record (datrix migrate recreates the index if the schema still declares it)",
					{ type: "dropMetaIndex", indexName },
				);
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
		fields: recorded.fields.map((name) => {
			const field = stored.fields[name];
			return field?.type === "relation" ? (field.foreignKey ?? name) : name;
		}),
	};
	return matches(declared, asPhysical, schema);
}
