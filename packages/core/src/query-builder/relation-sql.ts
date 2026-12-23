/**
 * SQL for filters on relations, shared by the SQL adapters.
 *
 * A filter on a relation asks whether a related record matches, so it becomes
 * EXISTS. Unlike a JOIN, that is never NULL (which `NOT` would keep, dropping
 * records without a related one), does not repeat rows, and has a scope of its
 * own, so the same relation can be used again inside of it.
 */

import type {
	ISchemaRegistry,
	RelationField,
	SchemaDefinition,
} from "../types/core/schema";

/** `_r1`, `_r2`, ...: only has to differ from the alias it is compared with */
function nextAlias(sourceAlias: string): string {
	const level = /^_r(\d+)$/.exec(sourceAlias)?.[1];
	return `_r${Number(level ?? 0) + 1}`;
}

export function buildRelationExists(options: {
	readonly relation: RelationField;
	readonly source: SchemaDefinition;
	/** Alias or name of the table that has the relation */
	readonly sourceAlias: string;
	readonly registry: ISchemaRegistry;
	readonly quote: (identifier: string) => string;
	/** What the related record has to match, anything if absent */
	readonly condition?: (
		target: SchemaDefinition,
		table: string,
		alias: string,
	) => string;
}): string {
	const { relation, source, sourceAlias, registry, quote } = options;
	const target = registry.get(relation.model)!;
	const table = target.tableName ?? target.name;
	const alias = nextAlias(sourceAlias);
	const related = `${quote(table)} AS ${quote(alias)}`;
	const of = (name: string, column: string) =>
		`${quote(name)}.${quote(column)}`;

	let from: string;
	if (relation.kind === "belongsTo") {
		from = `${related} WHERE ${of(alias, "id")} = ${of(sourceAlias, relation.foreignKey!)}`;
	} else if (relation.kind === "manyToMany") {
		const link = `${alias}_link`;
		const { sourceFK, targetFK } = getJunctionColumns(
			relation,
			source,
			registry,
		);
		from =
			`${quote(relation.through!)} AS ${quote(link)} ` +
			`JOIN ${related} ON ${of(alias, "id")} = ${of(link, targetFK)} ` +
			`WHERE ${of(link, sourceFK)} = ${of(sourceAlias, "id")}`;
	} else {
		from = `${related} WHERE ${of(alias, relation.foreignKey!)} = ${of(sourceAlias, "id")}`;
	}
	const condition = options.condition?.(target, table, alias);
	return `EXISTS (SELECT 1 FROM ${from}${condition ? ` AND (${condition})` : ""})`;
}

/** The first foreign key of a self relation is the source */
function getJunctionColumns(
	relation: RelationField,
	source: SchemaDefinition,
	registry: ISchemaRegistry,
): { readonly sourceFK: string; readonly targetFK: string } {
	const name = relation.through!;
	const junction =
		registry.get(name) ??
		registry.get(registry.findModelByTableName(name) ?? "");
	const links = Object.values(junction?.fields ?? {}).filter(
		(field): field is RelationField =>
			field.type === "relation" && field.kind === "belongsTo",
	);
	const isSelf = relation.model === source.name;
	const own = links.find((field) => field.model === source.name);
	const other = isSelf
		? links[1]
		: links.find((field) => field.model === relation.model);
	return {
		sourceFK: own?.foreignKey ?? `${source.name}Id`,
		targetFK: other?.foreignKey ?? `${relation.model}Id`,
	};
}

const NULL_CHECKS: ReadonlySet<string> = new Set([
	"$null",
	"$notNull",
	"$exists",
]);

/**
 * A condition on a foreign key inside `$not`. Without a related record it
 * would be NULL and stay so under NOT, where it has to be false.
 */
export function requireRelated(
	condition: string,
	column: string,
	operator: string,
	value: unknown,
): string {
	return value === null || NULL_CHECKS.has(operator)
		? condition
		: `(${condition} AND ${column} IS NOT NULL)`;
}
