/**
 * Writes values Datrix and the database would refuse, the way manual changes
 * or old versions leave them behind.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseAdapter, IdValue } from "@datrix/core";

/** Drops the constraint of the column, if the database has one */
export async function dropForeignKey(
	adapter: DatabaseAdapter,
	table: string,
	column: string,
): Promise<void> {
	const list = await adapter.inspector?.foreignKeys?.list(table);
	const constraint = list?.find((fk) => fk.column === column);
	if (!constraint) return;
	const mysql = adapter.name === "mysql";
	const q = mysql ? "`" : '"';
	await adapter.executeRawQuery(
		`ALTER TABLE ${table} DROP ${mysql ? "FOREIGN KEY" : "CONSTRAINT"} ${q}${constraint.name}${q}`,
		[],
	);
}

export async function setUnchecked(
	adapter: DatabaseAdapter,
	table: string,
	id: IdValue,
	column: string,
	value: IdValue,
): Promise<void> {
	switch (adapter.name) {
		case "json": {
			const { root } = adapter.config as { root: string };
			const file = path.join(root, `${table}.json`);
			const content = JSON.parse(await fs.readFile(file, "utf-8")) as {
				data: Record<string, unknown>[];
			};
			content.data.find((row) => row["id"] === id)![column] = value;
			await fs.writeFile(file, JSON.stringify(content));
			return;
		}
		case "mongodb":
			await adapter.executeRawQuery(
				JSON.stringify({
					update: table,
					updates: [{ q: { id }, u: { $set: { [column]: value } } }],
				}),
				[],
			);
			return;
		default: {
			await dropForeignKey(adapter, table, column);
			const q = adapter.name === "mysql" ? "`" : '"';
			await adapter.executeRawQuery(
				`UPDATE ${table} SET ${q}${column}${q} = '${value}' WHERE id = '${id}'`,
				[],
			);
		}
	}
}

/**
 * Takes the value of a required column away. SQL databases have to accept NULL
 * in it for that; elsewhere the row has no such key afterwards.
 */
export async function clearUnchecked(
	adapter: DatabaseAdapter,
	table: string,
	id: IdValue,
	column: string,
): Promise<void> {
	switch (adapter.name) {
		case "json": {
			const { root } = adapter.config as { root: string };
			const file = path.join(root, `${table}.json`);
			const content = JSON.parse(await fs.readFile(file, "utf-8")) as {
				data: Record<string, unknown>[];
			};
			delete content.data.find((row) => row["id"] === id)![column];
			await fs.writeFile(file, JSON.stringify(content));
			return;
		}
		case "mongodb":
			await adapter.executeRawQuery(
				JSON.stringify({
					update: table,
					updates: [{ q: { id }, u: { $unset: { [column]: "" } } }],
				}),
				[],
			);
			return;
		case "mysql": {
			const { rows } = await adapter.executeRawQuery(
				`SELECT COLUMN_TYPE AS type FROM information_schema.COLUMNS
				 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
				[table, column],
			);
			const { type } = rows[0] as unknown as { type: string };
			await adapter.executeRawQuery(
				`ALTER TABLE ${table} MODIFY COLUMN \`${column}\` ${type} NULL`,
				[],
			);
			await adapter.executeRawQuery(
				`UPDATE ${table} SET \`${column}\` = NULL WHERE id = ?`,
				[id],
			);
			return;
		}
		default:
			await adapter.executeRawQuery(
				`ALTER TABLE ${table} ALTER COLUMN "${column}" DROP NOT NULL`,
				[],
			);
			await adapter.executeRawQuery(
				`UPDATE ${table} SET "${column}" = NULL WHERE id = $1`,
				[id],
			);
	}
}
