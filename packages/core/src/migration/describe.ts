/**
 * Plain descriptions of migrations for people and scripts. Shared by the CLI
 * and the panel.
 */

import type { IdValue } from "../types/core/entry";
import type { MigrationOperation } from "../types/core/migration";

export type OperationDescription =
	| { readonly type: "createTable" | "dropTable"; readonly table: string }
	| { readonly type: "renameTable"; readonly from: string; readonly to: string }
	| {
			readonly type: "createIndex";
			readonly table: string;
			readonly fields: readonly string[];
	  }
	| {
			readonly type: "dropIndex";
			readonly table: string;
			readonly index: string;
	  }
	| {
			readonly type: "addColumn" | "dropColumn" | "modifyColumn";
			readonly table: string;
			readonly column: string;
	  }
	| {
			readonly type: "renameColumn";
			readonly table: string;
			readonly from: string;
			readonly to: string;
	  }
	| {
			readonly type: "fillForeignKey";
			readonly table: string;
			readonly column: string;
			readonly value: IdValue | null;
	  }
	| {
			/** Rows without a value get one */
			readonly type: "fillColumn";
			readonly table: string;
			readonly column: string;
			/** Masked for `sensitive` fields */
			readonly value: unknown;
	  }
	| { readonly type: "dataTransfer"; readonly description: string }
	| { readonly type: "raw" };

/** One flat entry per database change; `_datrix` bookkeeping is left out */
export function describeOperation(
	operation: MigrationOperation,
): readonly OperationDescription[] {
	switch (operation.type) {
		case "createTable":
			return [
				{
					type: "createTable",
					table: operation.schema.tableName ?? operation.schema.name,
				},
			];
		case "dropTable":
			return [{ type: "dropTable", table: operation.tableName }];
		case "renameTable":
			return [{ type: "renameTable", from: operation.from, to: operation.to }];
		case "createIndex":
			return [
				{
					type: "createIndex",
					table: operation.tableName,
					fields: operation.index.fields,
				},
			];
		case "dropIndex":
			return [
				{
					type: "dropIndex",
					table: operation.tableName,
					index: operation.indexName,
				},
			];
		case "alterTable":
			return operation.operations.flatMap((op): OperationDescription[] => {
				const table = operation.tableName;
				switch (op.type) {
					case "addColumn":
					case "dropColumn":
					case "modifyColumn":
						return [{ type: op.type, table, column: op.column }];
					case "renameColumn":
						return [{ type: op.type, table, from: op.from, to: op.to }];
					case "fillForeignKey":
						return [
							{ type: op.type, table, column: op.column, value: op.value },
						];
					default:
						return [];
				}
			});
		case "dataTransfer":
			if (operation.fill) return [{ type: "fillColumn", ...operation.fill }];
			return [{ type: "dataTransfer", description: operation.description }];
		case "raw":
			return [{ type: "raw" }];
	}
}

/**
 * Whether an error looks like the database lacks the structure recorded in
 * `_datrix`, which plans are based on. `datrix doctor` checks that.
 */
export function suggestsStructureMismatch(message: string): boolean {
	return /already exists|does not exist|duplicate (key|column) name|unknown column|can't drop/i.test(
		message,
	);
}
