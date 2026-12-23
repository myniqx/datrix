/**
 * What follows from a renamed table: stored schemas under their new names, and
 * foreign key columns that are named after a model.
 *
 * Core derives such names itself (`<Model>Id` in junction tables and for
 * `hasMany` / `hasOne`), so when the model is renamed the column is still the
 * same one. Columns named by the user are never matched here.
 */

import type { FieldDefinition, SchemaDefinition } from "../types/core/schema";
import { getFieldReference, pinIndexNames } from "./structure";

export interface TableRename {
	readonly from: string;
	readonly to: string;
}

/**
 * The stored schemas as they will be once the tables are renamed, by table.
 * Same changes as `renameTable` of the adapters.
 */
export function renameStoredTables(
	schemas: ReadonlyMap<string, SchemaDefinition>,
	renames: readonly TableRename[],
): Map<string, SchemaDefinition> {
	const newNames = new Map(renames.map(({ from, to }) => [from, to]));
	const result = new Map<string, SchemaDefinition>();
	for (const [table, schema] of schemas) {
		const newName = newNames.get(table);
		const fields: Record<string, FieldDefinition> = {};
		for (const [name, field] of Object.entries(schema.fields)) {
			const references = getFieldReference(field);
			const target = references && newNames.get(references.table);
			fields[name] =
				target === undefined
					? field
					: ({
							...field,
							references: { ...references, table: target },
						} as FieldDefinition);
		}
		result.set(newName ?? table, {
			...schema,
			fields,
			...(newName !== undefined && {
				tableName: newName,
				...(schema.indexes && {
					indexes: pinIndexNames(table, schema.indexes),
				}),
			}),
		});
	}
	return result;
}

interface ForeignKeyColumn {
	readonly name: string;
	readonly target: string;
}

function foreignKeyColumns(schema: SchemaDefinition): ForeignKeyColumn[] {
	return Object.entries(schema.fields).flatMap(([name, field]) => {
		const references = getFieldReference(field);
		return references ? [{ name, target: references.table }] : [];
	});
}

/** Whether a `belongsTo` of the schema itself, so the user, names the column */
function isDeclared(schema: SchemaDefinition, column: string): boolean {
	return Object.values(schema.fields).some(
		(field) =>
			field.type === "relation" &&
			field.kind === "belongsTo" &&
			field.foreignKey === column,
	);
}

/**
 * Foreign keys of a junction table under their names in `newSchema`, or null
 * if the two tables do not link the same models.
 *
 * @returns the renames of the linked tables this depends on
 */
export function matchJunctionTables(
	oldSchema: SchemaDefinition,
	newSchema: SchemaDefinition,
	possibleRenames: readonly TableRename[],
): readonly TableRename[] | null {
	const open = foreignKeyColumns(newSchema).map(({ target }) => target);
	const old = foreignKeyColumns(oldSchema);
	if (old.length !== open.length) return null;
	const needed = new Set<TableRename>();
	for (const { target } of old) {
		const rename = possibleRenames.find(({ from }) => from === target);
		const index = open.indexOf(rename?.to ?? target);
		if (index === -1) return null;
		open.splice(index, 1);
		if (rename) needed.add(rename);
	}
	return [...needed];
}

export interface ForeignKeyRename {
	readonly from: string;
	readonly to: string;
	/** Only the same column if this table is renamed, not replaced */
	readonly follows?: TableRename;
}

/**
 * Foreign key columns that changed their name only because a model did.
 *
 * @param storedSchemas - By table; may contain the renamed tables under
 *   either name
 * @param newSchemas - All configured schemas
 */
export function findForeignKeyRenames(
	oldSchema: SchemaDefinition,
	newSchema: SchemaDefinition,
	storedSchemas: ReadonlyMap<string, SchemaDefinition>,
	newSchemas: readonly SchemaDefinition[],
	possibleRenames: readonly TableRename[],
): readonly ForeignKeyRename[] {
	const isJunction =
		oldSchema._isJunctionTable === true && newSchema._isJunctionTable === true;
	const newColumns = foreignKeyColumns(newSchema);
	const isSelfRelation =
		isJunction &&
		newColumns.length === 2 &&
		newColumns[0]!.target === newColumns[1]!.target;
	// Both columns point at the same table; the registry prefixes them
	const side = (column: string): string =>
		isSelfRelation ? (/^(source|target)/.exec(column)?.[0] ?? column) : "";

	const removed = foreignKeyColumns(oldSchema).filter(
		({ name, target }) =>
			!(name in newSchema.fields) &&
			(isJunction ||
				(name === `${storedSchemas.get(target)?.name}Id` &&
					!isDeclared(oldSchema, name))),
	);
	const added = newColumns.filter(({ name, target }) => {
		if (name in oldSchema.fields) return false;
		if (isJunction) return true;
		const model = newSchemas.find((s) => (s.tableName ?? s.name) === target);
		return name === `${model?.name}Id` && !isDeclared(newSchema, name);
	});

	const target = (column: ForeignKeyColumn): string =>
		possibleRenames.find(({ from }) => from === column.target)?.to ??
		column.target;
	return added.flatMap((column): ForeignKeyRename[] => {
		const matches = removed.filter(
			(old) =>
				target(old) === column.target && side(old.name) === side(column.name),
		);
		const rivals = added.filter(
			(other) =>
				other.target === column.target &&
				side(other.name) === side(column.name),
		);
		if (matches.length !== 1 || rivals.length !== 1) return [];
		const old = matches[0]!;
		const follows = possibleRenames.find(({ from }) => from === old.target);
		return [{ from: old.name, to: column.name, ...(follows && { follows }) }];
	});
}
