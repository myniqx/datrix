/**
 * Schema descriptions for the UI: plain data without hooks, permissions and
 * validator functions.
 */

import {
	RESERVED_FIELDS,
	type Datrix,
	type FieldDefinition,
	type RelationField,
	type SchemaDefinition,
} from "@datrix/core";
import type { SchemaAccess } from "./access";
import type { MediaFiles } from "./media";
import type {
	PanelField,
	PanelFieldType,
	PanelReference,
	PanelRelation,
	PanelSchema,
} from "./shared/protocol";

const LABEL_FIELDS = ["name", "title", "email", "slug"];

/** Drops undefined entries, which `exactOptionalPropertyTypes` rejects */
function compact<T extends object>(value: {
	[K in keyof T]: T[K] | undefined;
}): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, item]) => item !== undefined),
	) as T;
}

/**
 * Whether the linked records require this relation. The column alone does not
 * tell: when the hasMany side creates it, it is nullable although the belongsTo
 * side is required.
 */
function needsLink(relation: RelationField, target: SchemaDefinition): boolean {
	const { kind, foreignKey } = relation;
	if ((kind !== "hasOne" && kind !== "hasMany") || !foreignKey) return false;
	return (
		target.fields[foreignKey]?.required === true ||
		Object.values(target.fields).some(
			(field) =>
				field.type === "relation" &&
				field.kind === "belongsTo" &&
				field.foreignKey === foreignKey &&
				field.required === true,
		)
	);
}

function describeRelation(
	field: RelationField,
	access: SchemaAccess,
): PanelRelation {
	const target = access.find(field.model);
	return compact<PanelRelation>({
		model: field.model,
		kind: field.kind,
		foreignKey: field.foreignKey,
		through: field.through,
		writable: target !== undefined && access.mayLink(field, target),
		unlinkable: !target || !needsLink(field, target),
		file: field.fileOptions,
	});
}

function describeType(
	field: FieldDefinition,
	access: SchemaAccess,
): PanelFieldType {
	const { type } = field;
	switch (type) {
		case "string":
			return compact<PanelFieldType>({
				type,
				minLength: field.minLength,
				maxLength: field.maxLength,
				pattern: field.pattern,
				errorMessage: field.errorMessage,
			});
		case "number":
			return compact<PanelFieldType>({
				type,
				min: field.min,
				max: field.max,
				integer: field.integer,
			});
		case "date":
			return compact<PanelFieldType>({ type, min: field.min, max: field.max });
		case "enum":
			return { type, values: field.values };
		case "array":
			return compact<PanelFieldType>({
				type,
				items: describeType(field.items, access),
				minItems: field.minItems,
				maxItems: field.maxItems,
			});
		case "relation":
			return { type, relation: describeRelation(field, access) };
		default:
			return { type };
	}
}

function describeField(
	name: string,
	field: FieldDefinition,
	sensitive: boolean,
	access: SchemaAccess,
): PanelField {
	const hasDefault = field.default !== undefined;
	return {
		...describeType(field, access),
		name,
		required: field.required ?? false,
		unique: "unique" in field && field.unique === true,
		generated: (RESERVED_FIELDS as readonly string[]).includes(name),
		hidden: field.hidden ?? false,
		sensitive,
		hasDefault,
		...(hasDefault &&
			!sensitive &&
			typeof field.default !== "function" && { default: field.default }),
		...(field.description !== undefined && { description: field.description }),
	};
}

function findLabelField(
	schema: SchemaDefinition,
	sensitive: ReadonlySet<string>,
): string {
	const label = LABEL_FIELDS.find((name) => {
		const type = schema.fields[name]?.type;
		return (
			(type === "string" || type === "number" || type === "enum") &&
			!sensitive.has(name)
		);
	});
	return label ?? "id";
}

function findReferences(
	schema: SchemaDefinition,
	all: readonly SchemaDefinition[],
): PanelReference[] {
	const table = schema.tableName ?? schema.name;
	return all.flatMap((other) =>
		Object.entries(other.fields).flatMap(([column, field]) =>
			"references" in field && field.references?.table === table
				? [
						{
							schema: other.name,
							column,
							onDelete: field.references.onDelete ?? null,
						},
					]
				: [],
		),
	);
}

export function describeSchema(
	schema: SchemaDefinition,
	all: readonly SchemaDefinition[],
	access: SchemaAccess,
	media: MediaFiles,
): PanelSchema {
	const sensitive = access.sensitiveFields(schema);
	return {
		name: schema.name,
		tableName: schema.tableName ?? schema.name,
		source: access.source(schema),
		readOnly: access.isReadOnly(schema),
		media: media.isMedia(schema),
		labelField: findLabelField(schema, sensitive),
		fields: Object.entries(schema.fields).map(([name, field]) =>
			describeField(name, field, sensitive.has(name), access),
		),
		referencedBy: findReferences(schema, all),
	};
}

export function schemaOfTable(
	datrix: Datrix,
	table: string,
): SchemaDefinition | undefined {
	return datrix
		.getAllSchemas()
		.find((schema) => (schema.tableName ?? schema.name) === table);
}
