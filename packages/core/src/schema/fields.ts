import type { FieldDefinition, SchemaDefinition } from "../types/core/schema";

/**
 * Field with this name, for names that come from outside: `constructor` and
 * `__proto__` are found on every object.
 */
export function getOwnField(
	schema: SchemaDefinition,
	name: string,
): FieldDefinition | undefined {
	return Object.hasOwn(schema.fields, name) ? schema.fields[name] : undefined;
}

/** Column core created for a relation, which queries reach by the relation */
export function isGeneratedForeignKey(field: FieldDefinition): boolean {
	return field.hidden === true && "references" in field;
}

/** Field a query may name */
export function getQueryField(
	schema: SchemaDefinition,
	name: string,
): FieldDefinition | undefined {
	const field = getOwnField(schema, name);
	return field && isGeneratedForeignKey(field) ? undefined : field;
}

export function getQueryFieldNames(schema: SchemaDefinition): string[] {
	return Object.keys(schema.fields).filter(
		(name) => !isGeneratedForeignKey(schema.fields[name]!),
	);
}

export function getQueryColumnNames(schema: SchemaDefinition): string[] {
	return getQueryFieldNames(schema).filter(
		(name) => schema.fields[name]!.type !== "relation",
	);
}
