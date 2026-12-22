import type { Pool, RowDataPacket } from "mysql2/promise";
import type {
	IdValue,
	PhysicalForeignKey,
	PhysicalIndex,
	RowFilter,
	RowSummary,
	StructureInspector,
} from "@datrix/core";

import { escapeIdentifier } from "./helpers";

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

		findRows: async (
			tableName: string,
			filter: RowFilter,
			sampleSize: number,
		): Promise<RowSummary> => {
			const rows = `FROM ${escapeIdentifier(tableName)} t WHERE ${this.condition(filter)}`;
			const params = filter.kind === "id" ? [filter.id] : [];
			const [total] = await this.select(
				`SELECT COUNT(*) AS total ${rows}`,
				params,
			);
			const count = Number(total!["total"]);
			if (count === 0) return { count, sampleIds: [] };

			const sample = await this.select(
				`SELECT t.\`id\` AS id ${rows} ORDER BY t.\`id\` LIMIT ${sampleSize}`,
				params,
			);
			return { count, sampleIds: sample.map((r) => r["id"] as IdValue) };
		},
	};

	/** Condition on the table aliased as `t` */
	private condition(filter: RowFilter): string {
		switch (filter.kind) {
			case "all":
				return "TRUE";
			case "id":
				return "t.`id` = ?";
			case "null":
				return `t.${escapeIdentifier(filter.column)} IS NULL`;
			case "notNull":
				return `t.${escapeIdentifier(filter.column)} IS NOT NULL`;
			case "orphan": {
				const col = escapeIdentifier(filter.column);
				const refCol = escapeIdentifier(filter.references.column ?? "id");
				return `t.${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${escapeIdentifier(filter.references.table)} r WHERE r.${refCol} = t.${col})`;
			}
		}
	}
}
