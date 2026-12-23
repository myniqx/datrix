/**
 * The `display` option of a schema: how tools that show data, such as
 * `datrix panel`, present a record. It has no effect on queries or migrations.
 *
 * The registry checks it once. Tools read it with `parseDisplayTemplate` and
 * `getTemplateOrigin` and can rely on what is checked here.
 */

import type {
	FieldDefinition,
	FieldType,
	SchemaDefinition,
	SchemaDisplay,
	SchemaValidationError,
} from "../types/core/schema";

/** Fixed text and fields whose values go in between */
export type DisplayTemplate = readonly (string | { readonly field: string })[];

/**
 * `"{kind} · {amount}"` in parts. Text without braces is the name of a single
 * field. undefined when the braces do not match.
 */
export function parseDisplayTemplate(
	text: string,
): DisplayTemplate | undefined {
	if (!/[{}]/.test(text)) return [{ field: text }];
	// Fields are at the odd positions
	const parts = text.split(/\{([^{}]+)\}/);
	if (parts.some((part, index) => index % 2 === 0 && /[{}]/.test(part))) {
		return undefined;
	}
	return parts
		.map((part, index) => (index % 2 === 0 ? part : { field: part }))
		.filter((part) => part !== "");
}

/**
 * Origin of the addresses an image template makes. undefined unless it starts
 * with `http(s)://` and a fixed host: which servers are contacted must not
 * depend on the data.
 */
export function getTemplateOrigin(
	template: DisplayTemplate,
): string | undefined {
	const [start] = template;
	if (typeof start !== "string") return undefined;
	const address = /^https?:\/\/[^/?#\\\s]+(?=[/?#])/i.exec(start)?.[0];
	if (address === undefined || !URL.canParse(address)) return undefined;
	const { origin, host, username, password } = new URL(address);
	// A host such as `*` would have a meaning in a content security policy
	return username === "" &&
		password === "" &&
		/^([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d+)?$/i.test(host)
		? origin
		: undefined;
}

const LABEL_TYPES: readonly FieldType[] = [
	"string",
	"number",
	"boolean",
	"date",
	"enum",
	"json",
	"uuid",
];
const ADDRESS_TYPES: readonly FieldType[] = [
	"string",
	"number",
	"enum",
	"uuid",
];

/** The foreign key of a sensitive relation is as secret as the relation */
function isSensitive(schema: SchemaDefinition, name: string): boolean {
	return Object.entries(schema.fields).some(
		([fieldName, field]) =>
			field.sensitive === true &&
			(fieldName === name ||
				(field.type === "relation" &&
					field.kind === "belongsTo" &&
					(field.foreignKey ?? `${fieldName}Id`) === name)),
	);
}

/** Why a field cannot be used, undefined when it can */
function fieldProblem(
	schema: SchemaDefinition,
	name: string,
	types: readonly FieldType[],
): string | undefined {
	const field = Object.hasOwn(schema.fields, name)
		? schema.fields[name]
		: undefined;
	if (!field || (field.hidden && !isSensitive(schema, name))) {
		const known = Object.entries(schema.fields)
			.filter(([, other]) => !other.hidden && types.includes(other.type))
			.map(([other]) => other);
		return `field '${name}' does not exist. Usable fields: ${known.join(", ")}`;
	}
	if (isSensitive(schema, name)) {
		return `field '${name}' is sensitive and cannot be shown`;
	}
	return types.includes(field.type)
		? undefined
		: `field '${name}' has the type '${field.type}', supported are ${types.join(", ")}`;
}

function templateProblems(
	schema: SchemaDefinition,
	text: string,
	types: readonly FieldType[],
): string[] {
	const template = parseDisplayTemplate(text);
	if (!template) {
		return [
			`the braces in "${text}" do not match, write placeholders as {field}`,
		];
	}
	return template
		.map((part) =>
			typeof part === "string"
				? undefined
				: fieldProblem(schema, part.field, types),
		)
		.filter((problem) => problem !== undefined);
}

/** Uploaded files, which have an address without a `display.image` */
function isMediaSchema(schema: SchemaDefinition): boolean {
	return (["key", "mimeType"] as const).every(
		(name) => schema.fields[name]?.type === "string",
	);
}

function relationProblem(
	name: string,
	field: Extract<FieldDefinition, { type: "relation" }>,
	target: SchemaDefinition | undefined,
): string | undefined {
	if (field.kind === "hasMany" || field.kind === "manyToMany") {
		return `'${name}' can point to several records, use a relation to a single one`;
	}
	// The registry reports a missing target itself
	if (!target || isMediaSchema(target)) return undefined;
	const image = target.display?.image;
	if (image === undefined) {
		return `'${name}' points to '${target.name}', which has no display.image`;
	}
	return target.fields[image]?.type === "relation"
		? `the image of '${target.name}', which '${name}' points to, is a relation as well. Only one relation can be followed`
		: undefined;
}

function imageProblems(
	schema: SchemaDefinition,
	image: string,
	schemas: ReadonlyMap<string, SchemaDefinition>,
): string[] {
	if (/[{}]/.test(image)) {
		const problems = templateProblems(schema, image, ADDRESS_TYPES);
		if (problems.length > 0) return problems;
		return getTemplateOrigin(parseDisplayTemplate(image) ?? []) === undefined
			? [
					`"${image}" has to start with http:// or https:// and a fixed host, as in "https://cdn.example.com/{key}"`,
				]
			: [];
	}
	if (image.includes("://")) {
		return [`"${image}" has no placeholder, add one such as {key}`];
	}
	const problem = fieldProblem(schema, image, ["string", "relation"]);
	if (problem !== undefined) return [problem];
	const field = schema.fields[image];
	const relation =
		field?.type === "relation"
			? relationProblem(image, field, schemas.get(field.model))
			: undefined;
	return relation === undefined ? [] : [relation];
}

/** Problems of the `display` option of a schema whose relations are processed */
export function validateDisplay(
	schema: SchemaDefinition,
	schemas: ReadonlyMap<string, SchemaDefinition>,
): SchemaValidationError[] {
	const display: unknown = schema.display;
	if (display === undefined) return [];
	const error = (path: string, message: string): SchemaValidationError => ({
		field: path,
		message: `${path}: ${message}`,
		code: "INVALID_DISPLAY",
	});
	if (
		typeof display !== "object" ||
		display === null ||
		Array.isArray(display)
	) {
		return [error("display", "has to be an object with 'label' or 'image'")];
	}
	return Object.entries(display).flatMap(([key, value]: [string, unknown]) => {
		const path = `display.${key}`;
		if (value === undefined) return [];
		if (key !== "label" && key !== "image") {
			return [error(path, "unknown option, use 'label' or 'image'")];
		}
		if (typeof value !== "string" || value.trim() === "") {
			return [error(path, "has to be the name of a field or a template")];
		}
		const problems =
			key === ("label" satisfies keyof SchemaDisplay)
				? templateProblems(schema, value, LABEL_TYPES)
				: imageProblems(schema, value, schemas);
		return problems.map((problem) => error(path, problem));
	});
}
