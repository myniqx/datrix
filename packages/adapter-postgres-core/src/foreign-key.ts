import type { ForeignKeyReference } from "@datrix/core";

import type { PostgresQueryTranslator } from "./query-translator";

/**
 * Build `FOREIGN KEY (...) REFERENCES ... ON DELETE ... ON UPDATE ...`,
 * usable in CREATE TABLE and `ALTER TABLE ... ADD`.
 */
export function buildForeignKeyClause(
	translator: PostgresQueryTranslator,
	column: string,
	references: ForeignKeyReference,
): string {
	const col = translator.escapeIdentifier(column);
	const refTable = translator.escapeIdentifier(references.table);
	const refCol = translator.escapeIdentifier(references.column ?? "id");
	const onDelete = references.onDelete
		? ` ON DELETE ${references.onDelete === "setNull" ? "SET NULL" : references.onDelete.toUpperCase()}`
		: "";
	const onUpdate = references.onUpdate
		? ` ON UPDATE ${references.onUpdate.toUpperCase()}`
		: "";
	return `FOREIGN KEY (${col}) REFERENCES ${refTable} (${refCol})${onDelete}${onUpdate}`;
}

/**
 * Condition on table alias `t`: the foreign key points at a missing record
 * (or, with `includeEmpty`, is NULL).
 */
export function buildUnmatchedCondition(
	translator: PostgresQueryTranslator,
	column: string,
	references: ForeignKeyReference,
	includeEmpty: boolean,
): string {
	const col = translator.escapeIdentifier(column);
	const refTable = translator.escapeIdentifier(references.table);
	const refCol = translator.escapeIdentifier(references.column ?? "id");
	const missing = `NOT EXISTS (SELECT 1 FROM ${refTable} r WHERE r.${refCol} = t.${col})`;
	return includeEmpty ? missing : `t.${col} IS NOT NULL AND ${missing}`;
}
