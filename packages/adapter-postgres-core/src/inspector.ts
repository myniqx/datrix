import type {
	IdValue,
	PhysicalForeignKey,
	PhysicalIndex,
	RowFilter,
	RowSummary,
	StructureInspector,
} from "@datrix/core";

import type { PgRunner } from "./driver";
import { buildUnmatchedCondition } from "./foreign-key";
import type { PostgresQueryTranslator } from "./query-translator";

/** pg_constraint.confdeltype / confupdtype ("a" = NO ACTION) */
const ACTIONS: Record<string, string> = {
	c: "cascade",
	n: "setNull",
	r: "restrict",
	d: "setDefault",
};

/**
 * Reads the real indexes and constraints from the system catalogs.
 */
export class PostgresInspector implements StructureInspector {
	constructor(
		private readonly runner: PgRunner,
		private readonly translator: PostgresQueryTranslator,
	) {}

	async getIndexes(tableName: string): Promise<readonly PhysicalIndex[]> {
		const result = await this.runner.query<{
			name: string;
			isUnique: boolean;
			column: string;
		}>(
			`SELECT i.relname AS "name", ix.indisunique AS "isUnique", a.attname AS "column"
			 FROM pg_index ix
			 JOIN pg_class i ON i.oid = ix.indexrelid
			 CROSS JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
			 JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
			 WHERE ix.indrelid = to_regclass($1)
			   AND NOT ix.indisprimary
			   AND ix.indisvalid
			   AND ix.indpred IS NULL
			   AND ix.indexprs IS NULL
			   AND k.ord <= ix.indnkeyatts
			 ORDER BY i.relname, k.ord`,
			[this.translator.escapeIdentifier(tableName)],
		);

		const indexes = new Map<string, PhysicalIndex & { fields: string[] }>();
		for (const row of result.rows) {
			const index = indexes.get(row.name) ?? {
				name: row.name,
				unique: row.isUnique,
				fields: [],
			};
			index.fields.push(row.column);
			indexes.set(row.name, index);
		}
		return [...indexes.values()];
	}

	async getColumns(tableName: string): Promise<readonly string[]> {
		const result = await this.runner.query<{ name: string }>(
			`SELECT attname AS "name" FROM pg_attribute
			 WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped`,
			[this.translator.escapeIdentifier(tableName)],
		);
		return result.rows.map((row) => row.name);
	}

	readonly foreignKeys = {
		list: async (tableName: string): Promise<readonly PhysicalForeignKey[]> => {
			const result = await this.runner.query<{
				name: string;
				column: string;
				refTable: string;
				refColumn: string;
				onDelete: string;
				onUpdate: string;
			}>(
				`SELECT con.conname AS "name", a.attname AS "column",
				        ref.relname AS "refTable", ra.attname AS "refColumn",
				        con.confdeltype::text AS "onDelete", con.confupdtype::text AS "onUpdate"
				 FROM pg_constraint con
				 JOIN pg_class ref ON ref.oid = con.confrelid
				 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
				 JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = con.confkey[1]
				 WHERE con.contype = 'f'
				   AND con.conrelid = to_regclass($1)
				   AND array_length(con.conkey, 1) = 1`,
				[this.translator.escapeIdentifier(tableName)],
			);
			return result.rows.map((row) => ({
				name: row.name,
				column: row.column,
				references: {
					table: row.refTable,
					column: row.refColumn,
					onDelete: ACTIONS[row.onDelete],
					onUpdate: ACTIONS[row.onUpdate],
				},
			}));
		},

		findRows: async (
			tableName: string,
			filter: RowFilter,
			sampleSize: number,
		): Promise<RowSummary> => {
			const rows = `FROM ${this.translator.escapeIdentifier(tableName)} t WHERE ${this.condition(filter)}`;
			const params = filter.kind === "id" ? [filter.id] : [];
			const total = await this.runner.query<{ count: string }>(
				`SELECT COUNT(*) AS "count" ${rows}`,
				params,
			);
			const count = Number(total.rows[0]!.count);
			if (count === 0) return { count, sampleIds: [] };

			const sample = await this.runner.query<{ id: IdValue }>(
				`SELECT t."id" AS "id" ${rows} ORDER BY t."id" LIMIT ${sampleSize}`,
				params,
			);
			return { count, sampleIds: sample.rows.map((r) => r.id) };
		},
	};

	/** Condition on the table aliased as `t` */
	private condition(filter: RowFilter): string {
		switch (filter.kind) {
			case "all":
				return "TRUE";
			case "id":
				return `t."id" = $1`;
			case "null":
				return `t.${this.translator.escapeIdentifier(filter.column)} IS NULL`;
			case "notNull":
				return `t.${this.translator.escapeIdentifier(filter.column)} IS NOT NULL`;
			case "orphan":
				return buildUnmatchedCondition(
					this.translator,
					filter.column,
					filter.references,
					false,
				);
		}
	}
}
