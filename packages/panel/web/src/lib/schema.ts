/** Questions the UI asks about schemas and their records */

import type {
	PanelField,
	PanelFieldType,
	PanelSchema,
} from "../../../src/shared/protocol";

export type Row = Readonly<Record<string, unknown>>;
export type RecordId = number | string;

export function findSchema(
	schemas: readonly PanelSchema[],
	name: string,
): PanelSchema | undefined {
	return schemas.find((schema) => schema.name === name);
}

export function findField(
	schema: PanelSchema,
	name: string,
): PanelField | undefined {
	return schema.fields.find((field) => field.name === name);
}

export function typeLabel(field: PanelFieldType): string {
	if (field.type === "array" && field.items) {
		return `${typeLabel(field.items)}[]`;
	}
	return field.relation?.kind ?? field.type;
}

export function isToMany(field: PanelFieldType): boolean {
	const kind = field.relation?.kind;
	return kind === "hasMany" || kind === "manyToMany";
}

/** Id from a link or an input, undefined when no record can have it */
export function parseId(
	schema: PanelSchema,
	text: string,
): RecordId | undefined {
	const value = text.trim();
	if (findField(schema, "id")?.type === "uuid") {
		return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
			? value.toLowerCase()
			: undefined;
	}
	const id = Number(value);
	return /^\d+$/.test(value) && Number.isSafeInteger(id) ? id : undefined;
}

export function recordId(row: Row): RecordId | undefined {
	const id = row["id"];
	return typeof id === "number" || typeof id === "string" ? id : undefined;
}

export function isRow(value: unknown): value is Row {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!(value instanceof Date)
	);
}
