/**
 * Moves tables from the collation of older versions, which ignores case and
 * accents, to the one new tables get.
 */

import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import {
	DATRIX_META_KEY_PREFIX,
	DATRIX_META_MODEL,
	getFieldReference,
	throwMigrationError,
} from "@datrix/core";
import type {
	OutdatedTextComparison,
	SchemaDefinition,
	TextComparisonInspector,
} from "@datrix/core";
import { LEGACY_COLLATION, buildCollationClause, getServer } from "./collation";
import { findDuplicates } from "./duplicates";
import { escapeIdentifier } from "./helpers";
import { findRows } from "./rows";

const SAMPLE_SIZE = 5;

interface ForeignKey {
	readonly name: string;
	readonly table: string;
	readonly columns: readonly string[];
	readonly refTable: string;
	readonly refColumns: readonly string[];
	readonly onDelete: string;
	readonly onUpdate: string;
}

interface Group {
	readonly tables: readonly string[];
	/** The tables whose default changes. Others were set by the user */
	readonly defaults: ReadonlySet<string>;
	/** Columns to convert, by table */
	readonly columns: ReadonlyMap<string, readonly string[]>;
	/** Constraints on these columns */
	readonly foreignKeys: readonly ForeignKey[];
	/** Tables outside of Datrix with a foreign key on these columns */
	readonly blockedBy: readonly string[];
}

interface Context {
	readonly pool: Pool;
	readonly database: string;
	/** Collation of new tables */
	readonly getCollation: () => Promise<string>;
	readonly getManagedTables: () => Promise<readonly string[]>;
}

/** Names cannot contain a dot, see escapeIdentifier() */
const columnKey = (table: string, column: string): string =>
	`${table}.${column}`;

/** Rewrites a column with everything it has, except for the collation */
export async function buildRecollate(
	runner: Pool | PoolConnection,
	database: string,
	table: string,
	columns: readonly string[],
	collation: string,
): Promise<readonly string[]> {
	if (columns.length === 0) return [];
	const [types] = await runner.execute<RowDataPacket[]>(
		`SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type FROM information_schema.COLUMNS
		 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
		[database, table],
	);
	const [created] = await runner.query<RowDataPacket[]>(
		`SHOW CREATE TABLE ${escapeIdentifier(table)}`,
	);
	const lines = String(created[0]!["Create Table"]).split("\n");

	return columns.map((column) => {
		const type = types.find((row) => row["name"] === column)?.["type"];
		// CONVERT TO CHARACTER SET would be shorter, but it also changes columns
		// with a collation of their own: on MariaDB these include all JSON columns
		const start = `${escapeIdentifier(column)} ${type}`;
		const line = lines.find((l) => l.trimStart().startsWith(start));
		if (line === undefined) {
			throwMigrationError({
				adapter: "mysql",
				message: `Cannot read the definition of '${table}.${column}'`,
				table,
			});
		}
		const rest = line
			.trimStart()
			.slice(start.length)
			.replace(/,$/, "")
			.replace(/^( CHARACTER SET \w+)?( COLLATE \w+)?/, "");
		return `MODIFY COLUMN ${start} ${buildCollationClause(collation)}${rest}`;
	});
}

export class TextConversion implements TextComparisonInspector {
	constructor(private readonly context: Context) {}

	async findOutdated(): Promise<readonly OutdatedTextComparison[]> {
		const to = await this.context.getCollation();
		return (await this.findGroups(to)).map(({ tables, blockedBy }) => ({
			tables,
			from: LEGACY_COLLATION,
			to,
			blockedBy,
		}));
	}

	async convert(table: string): Promise<void> {
		const collation = await this.context.getCollation();
		const group = (await this.findGroups(collation)).find(({ tables }) =>
			tables.includes(table),
		);
		if (!group) return;
		if (group.blockedBy.length > 0) {
			throwMigrationError({
				adapter: "mysql",
				message: `Cannot convert '${table}': foreign keys of ${group.blockedBy.join(", ")} depend on it`,
				table,
			});
		}

		const { pool, database } = this.context;
		const alters: string[] = [];
		for (const name of group.tables) {
			const changes = [
				...(group.defaults.has(name)
					? [`DEFAULT ${buildCollationClause(collation)}`]
					: []),
				...(await buildRecollate(
					pool,
					database,
					name,
					group.columns.get(name) ?? [],
					collation,
				)),
			];
			// One statement, so a table is converted completely or not at all
			alters.push(
				`ALTER TABLE ${escapeIdentifier(name)} ${changes.join(", ")}`,
			);
		}
		await this.assertConvertible(group, collation);

		// FOREIGN_KEY_CHECKS belongs to the session
		const connection = await pool.getConnection();
		try {
			await connection.query("SET FOREIGN_KEY_CHECKS = 0");
			// MariaDB refuses to change columns with a constraint, even now. If the
			// process dies before they are back, `_datrix` still knows them and the
			// check of foreign keys creates them.
			const { isMariaDB } = await getServer(connection);
			const dropped = isMariaDB ? group.foreignKeys : [];
			for (const { table: child, name } of dropped) {
				await connection.query(
					`ALTER TABLE ${escapeIdentifier(child)} DROP FOREIGN KEY ${quote(name)}`,
				);
			}
			let failure: Error | undefined;
			try {
				for (const alter of alters) await connection.query(alter);
			} catch (error) {
				failure = error as Error;
			}
			const missing = await this.restoreForeignKeys(connection, dropped);
			if (failure || missing.length > 0) {
				throwMigrationError({
					adapter: "mysql",
					message: [
						failure && `Conversion stopped: ${failure.message}.`,
						missing.length > 0 &&
							`Foreign keys that could not be created again: ${missing.join(", ")}.`,
						"Run doctor again to continue.",
					]
						.filter(Boolean)
						.join(" "),
					table,
					cause: failure,
				});
			}
			await connection.query("SET FOREIGN_KEY_CHECKS = 1");
			connection.release();
		} catch (error) {
			connection.destroy();
			throw error;
		}
	}

	/** Tables with outdated columns, those linked by them in one group */
	private async findGroups(target: string): Promise<readonly Group[]> {
		if (target === LEGACY_COLLATION) return [];
		const { pool, database } = this.context;
		const [columnRows] = await pool.execute<RowDataPacket[]>(
			`SELECT c.TABLE_NAME AS tableName, c.COLUMN_NAME AS columnName,
			        c.COLLATION_NAME AS collation, t.TABLE_COLLATION AS tableCollation
			 FROM information_schema.COLUMNS c
			 JOIN information_schema.TABLES t
			   ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
			 WHERE c.TABLE_SCHEMA = ? AND t.TABLE_TYPE = 'BASE TABLE'`,
			[database],
		);
		if (
			!columnRows.some(
				(row) =>
					row["collation"] === LEGACY_COLLATION ||
					row["tableCollation"] === LEGACY_COLLATION,
			)
		) {
			return [];
		}

		const managed = new Set(await this.context.getManagedTables());
		const collations = new Map<string, string | null>();
		const tables = new Set<string>();
		const defaults = new Set<string>();
		const outdated = new Map<string, { table: string; column: string }>();
		const add = (table: string, column: string): boolean => {
			const key = columnKey(table, column);
			if (outdated.has(key) || collations.get(key) !== LEGACY_COLLATION) {
				return false;
			}
			outdated.set(key, { table, column });
			tables.add(table);
			return true;
		};
		for (const row of columnRows) {
			const table = row["tableName"] as string;
			const column = row["columnName"] as string;
			collations.set(columnKey(table, column), row["collation"] as string);
			// A table with another default was changed by the user
			if (managed.has(table) && row["tableCollation"] === LEGACY_COLLATION) {
				tables.add(table);
				defaults.add(table);
				add(table, column);
			}
		}

		// Both sides of a foreign key need the same collation. The recorded
		// links also count: an interrupted conversion left no constraint.
		const foreignKeys = await this.getForeignKeys();
		const links = [
			...foreignKeys.flatMap((fk) =>
				fk.columns.map((column, i) => ({
					table: fk.table,
					column,
					refTable: fk.refTable,
					refColumn: fk.refColumns[i]!,
				})),
			),
			...(managed.has(DATRIX_META_MODEL) ? await this.getRecordedLinks() : []),
		];
		for (let changed = true; changed;) {
			changed = false;
			for (const { table, column, refTable, refColumn } of links) {
				const isDone = (t: string, c: string): boolean =>
					collations.get(columnKey(t, c)) === target ||
					outdated.has(columnKey(t, c));
				if (isDone(refTable, refColumn) && add(table, column)) changed = true;
				if (isDone(table, column) && add(refTable, refColumn)) changed = true;
			}
		}

		const groupOf = new Map([...tables].map((table) => [table, table]));
		for (const { table, column, refTable, refColumn } of links) {
			if (
				!outdated.has(columnKey(table, column)) ||
				!outdated.has(columnKey(refTable, refColumn))
			) {
				continue;
			}
			const from = groupOf.get(table)!;
			const to = groupOf.get(refTable)!;
			for (const [name, group] of groupOf) {
				if (group === from) groupOf.set(name, to);
			}
		}

		return [...new Set(groupOf.values())].map((group) => {
			const names = [...tables].filter((name) => groupOf.get(name) === group);
			const columns = new Map(
				names.map((name) => [
					name,
					[...outdated.values()].flatMap(({ table, column }) =>
						table === name ? [column] : [],
					),
				]),
			);
			const involved = (table: string, list: readonly string[]): boolean =>
				list.some((column) => columns.get(table)?.includes(column));
			return {
				tables: names.sort(),
				defaults,
				columns,
				foreignKeys: foreignKeys.filter(
					(fk) =>
						involved(fk.table, fk.columns) ||
						involved(fk.refTable, fk.refColumns),
				),
				blockedBy: names.filter((name) => !managed.has(name)),
			};
		});
	}

	private async getForeignKeys(): Promise<readonly ForeignKey[]> {
		const [rows] = await this.context.pool.execute<RowDataPacket[]>(
			`SELECT k.CONSTRAINT_NAME AS name, k.TABLE_NAME AS tableName, k.COLUMN_NAME AS columnName,
			        k.REFERENCED_TABLE_NAME AS refTable, k.REFERENCED_COLUMN_NAME AS refColumn,
			        r.DELETE_RULE AS onDelete, r.UPDATE_RULE AS onUpdate
			 FROM information_schema.KEY_COLUMN_USAGE k
			 JOIN information_schema.REFERENTIAL_CONSTRAINTS r
			   ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
			  AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
			  AND r.TABLE_NAME = k.TABLE_NAME
			 WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_SCHEMA = k.TABLE_SCHEMA
			 ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
			[this.context.database],
		);
		const found = new Map<
			string,
			ForeignKey & { columns: string[]; refColumns: string[] }
		>();
		for (const row of rows) {
			const key = columnKey(row["tableName"], row["name"]);
			const fk = found.get(key) ?? {
				name: row["name"] as string,
				table: row["tableName"] as string,
				columns: [],
				refTable: row["refTable"] as string,
				refColumns: [],
				onDelete: row["onDelete"] as string,
				onUpdate: row["onUpdate"] as string,
			};
			fk.columns.push(row["columnName"] as string);
			fk.refColumns.push(row["refColumn"] as string);
			found.set(key, fk);
		}
		return [...found.values()];
	}

	private async getRecordedLinks() {
		const [rows] = await this.context.pool.execute<RowDataPacket[]>(
			`SELECT \`key\`, \`value\` FROM ${escapeIdentifier(DATRIX_META_MODEL)} WHERE \`key\` LIKE ?`,
			[`${DATRIX_META_KEY_PREFIX}%`],
		);
		return rows.flatMap((row) => {
			const { fields } = (
				typeof row["value"] === "string"
					? JSON.parse(row["value"])
					: row["value"]
			) as SchemaDefinition;
			const table = (row["key"] as string).slice(DATRIX_META_KEY_PREFIX.length);
			return Object.entries(fields).flatMap(([column, field]) => {
				const reference = getFieldReference(field);
				return reference
					? [
							{
								table,
								column,
								refTable: reference.table,
								refColumn: reference.column ?? "id",
							},
						]
					: [];
			});
		});
	}

	/** Finds what would make the conversion fail, before anything is changed */
	private async assertConvertible(
		group: Group,
		collation: string,
	): Promise<void> {
		const { pool, database } = this.context;
		const refuse = (table: string, problem: string): never =>
			throwMigrationError({
				adapter: "mysql",
				message: `Cannot convert '${table}' to ${collation}: ${problem}. Nothing was changed. Correct these rows and run doctor again.`,
				table,
			});

		// Hardly any: characters newer than the old collation, such as soft
		// hyphens, counted there and are ignored now
		for (const [table, columns] of group.columns) {
			const [rows] = await pool.execute<RowDataPacket[]>(
				`SELECT INDEX_NAME AS indexName, COLUMN_NAME AS columnName, SUB_PART AS length
				 FROM information_schema.STATISTICS
				 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'
				 ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
				[database, table],
			);
			const indexes = new Map<string, RowDataPacket[]>();
			for (const row of rows) {
				const name = row["indexName"] as string;
				indexes.set(name, [...(indexes.get(name) ?? []), row]);
			}
			for (const parts of indexes.values()) {
				const names = parts.map((part) => part["columnName"] as string | null);
				if (!names.some((name) => name !== null && columns.includes(name))) {
					continue;
				}
				// Not a plain index, and none of ours
				if (names.includes(null)) continue;
				const { count, samples } = await findDuplicates(
					pool,
					table,
					names as string[],
					SAMPLE_SIZE,
					parts.map(({ columnName, length }) => {
						const name = escapeIdentifier(columnName as string);
						const value = length === null ? name : `LEFT(${name}, ${length})`;
						return columns.includes(columnName as string)
							? `${value} COLLATE ${collation}`
							: value;
					}),
				);
				if (count > 0) {
					const ids = samples.map(({ rows: r }) => r.sampleIds.join(" = "));
					refuse(
						table,
						`${count} value(s) of the unique ${names.join(" + ")} would be equal (id ${ids.join("; ")})`,
					);
				}
			}
		}

		// Ids written past Datrix in another case were equal so far
		for (const { table, columns, refTable, refColumns } of group.foreignKeys) {
			const [column, refColumn] = [columns[0]!, refColumns[0]!];
			if (columns.length > 1) continue;
			const col = `c.${escapeIdentifier(column)}`;
			const refCol = `p.${escapeIdentifier(refColumn)}`;
			const [[row]] = await pool.query<RowDataPacket[]>(
				`SELECT COUNT(*) AS total FROM ${escapeIdentifier(table)} c
				 JOIN ${escapeIdentifier(refTable)} p ON ${refCol} = ${col}
				 WHERE ${col} COLLATE ${collation} <> ${refCol}`,
			);
			if (Number(row!["total"]) > 0) {
				refuse(
					table,
					`${row!["total"]} row(s) have a '${column}' that differs from ${refTable}.${refColumn} in case or accents`,
				);
			}
		}
	}

	/** @returns the constraints that could not be created, with the reason */
	private async restoreForeignKeys(
		connection: PoolConnection,
		foreignKeys: readonly ForeignKey[],
	): Promise<readonly string[]> {
		const missing: string[] = [];
		for (const fk of foreignKeys) {
			// The checks are off, so the server would not look at the rows: it
			// would copy the table once more for that
			const orphans =
				fk.columns.length === 1
					? await findRows(
							connection,
							this.context.database,
							fk.table,
							{
								kind: "orphan",
								column: fk.columns[0]!,
								references: { table: fk.refTable, column: fk.refColumns[0]! },
							},
							1,
						)
					: { count: 0 };
			const list = (names: readonly string[]): string =>
				names.map(escapeIdentifier).join(", ");
			try {
				if (orphans.count > 0) {
					throw new Error(`${orphans.count} row(s) point at a missing record`);
				}
				await connection.query(
					`ALTER TABLE ${escapeIdentifier(fk.table)} ADD CONSTRAINT ${quote(fk.name)}
					 FOREIGN KEY (${list(fk.columns)}) REFERENCES ${escapeIdentifier(fk.refTable)} (${list(fk.refColumns)})
					 ${action("DELETE", fk.onDelete)} ${action("UPDATE", fk.onUpdate)}`,
				);
			} catch (error) {
				missing.push(
					`${fk.table}.${fk.columns.join(" + ")} (${(error as Error).message})`,
				);
			}
		}
		return missing;
	}
}

/** RESTRICT is the default. MariaDB records it as NO ACTION if it is written */
const action = (event: string, rule: string): string =>
	rule === "RESTRICT" ? "" : `ON ${event} ${rule}`;

/** Constraint names may be the user's, with any character */
const quote = (name: string): string => `\`${name.replace(/`/g, "``")}\``;
