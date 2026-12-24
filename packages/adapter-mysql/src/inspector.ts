import type { Pool, RowDataPacket } from "mysql2/promise";
import type {
	IdValue,
	PhysicalForeignKey,
	PhysicalIndex,
	StructureInspector,
	TextComparisonInspector,
} from "@datrix/core";

import { findEnumChecks } from "./enum-checks";

const ACTIONS: Record<string, string> = {
	CASCADE: "cascade",
	"SET NULL": "setNull",
	RESTRICT: "restrict",
	"SET DEFAULT": "setDefault",
};

/**
 * Reads the real indexes and constraints from information_schema.
 */
export class MySQLInspector implements StructureInspector {
	constructor(
		private readonly pool: Pool,
		private readonly database: string,
		readonly textComparison: TextComparisonInspector,
	) {}

	private async select(
		sql: string,
		params: IdValue[] = [],
	): Promise<RowDataPacket[]> {
		const [rows] = await this.pool.execute<RowDataPacket[]>(sql, params);
		return rows;
	}

	async getIndexes(tableName: string): Promise<readonly PhysicalIndex[]> {
		const rows = await this.select(
			`SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, COLUMN_NAME AS columnName
			 FROM information_schema.STATISTICS
			 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY'
			 ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
			[this.database, tableName],
		);

		const indexes = new Map<string, PhysicalIndex & { fields: string[] }>();
		const expressions = new Set<string>();
		for (const row of rows) {
			const name = row["name"] as string;
			// expression parts have no column name
			if (row["columnName"] === null) {
				expressions.add(name);
				continue;
			}
			const index = indexes.get(name) ?? {
				name,
				unique: Number(row["nonUnique"]) === 0,
				fields: [],
			};
			index.fields.push(row["columnName"] as string);
			indexes.set(name, index);
		}
		return [...indexes.values()].filter((i) => !expressions.has(i.name));
	}

	async getColumns(tableName: string): Promise<readonly string[]> {
		const rows = await this.select(
			`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
			 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
			[this.database, tableName],
		);
		return rows.map((row) => row["name"] as string);
	}

	async getNullableColumns(tableName: string): Promise<readonly string[]> {
		const rows = await this.select(
			`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
			 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND IS_NULLABLE = 'YES'`,
			[this.database, tableName],
		);
		return rows.map((row) => row["name"] as string);
	}

	async getEnumChecks(
		tableName: string,
	): Promise<ReadonlyMap<string, readonly string[]>> {
		const columns = await this.getColumns(tableName);
		const checks = await findEnumChecks(this.pool, this.database, tableName);
		return new Map(
			columns.flatMap((column) => {
				const check = checks.find((c) => c.column === column.toLowerCase());
				return check ? [[column, check.values] as const] : [];
			}),
		);
	}

	readonly foreignKeys = {
		list: async (tableName: string): Promise<readonly PhysicalForeignKey[]> => {
			const rows = await this.select(
				`SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS columnName,
				        k.REFERENCED_TABLE_NAME AS refTable, k.REFERENCED_COLUMN_NAME AS refColumn,
				        r.DELETE_RULE AS onDelete, r.UPDATE_RULE AS onUpdate
				 FROM information_schema.KEY_COLUMN_USAGE k
				 JOIN information_schema.REFERENTIAL_CONSTRAINTS r
				   ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
				  AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
				  AND r.TABLE_NAME = k.TABLE_NAME
				 WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
				[this.database, tableName],
			);
			return rows.map((row) => ({
				name: row["name"] as string,
				column: row["columnName"] as string,
				references: {
					table: row["refTable"] as string,
					column: row["refColumn"] as string,
					onDelete: ACTIONS[row["onDelete"] as string],
					onUpdate: ACTIONS[row["onUpdate"] as string],
				},
			}));
		},
	};
}
