/**
 * From the description of a new schema to its source code.
 *
 * The description comes from the browser. `readSchema` turns it into a plain
 * schema definition that has known options with values of the right kind, and
 * nothing else. Whether the schema makes sense is decided by core. Code is
 * printed from that definition only, and every value as a literal.
 */

import {
	type Datrix,
	type FieldDefinition,
	type FieldType,
	type SchemaDefinition,
	SchemaRegistry,
	type SchemaValidationError,
	defineSchema,
	validateField,
	validateFieldName,
} from "@datrix/core";
import { PanelError } from "../errors";

type Read = (value: unknown, path: string) => unknown;

/** Names end up in file names, type names and code */
const MODEL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_FIELDS = 500;
const MAX_DEPTH = 8;

function invalid(path: string, message: string): never {
	throw new PanelError(`${path}: ${message}`, "PANEL_INVALID_SCHEMA", {
		details: [{ field: path, message, code: "INVALID_OPTION" }],
	});
}

const ofType =
	(type: "string" | "boolean"): Read =>
	(value, path) =>
		typeof value === type ? value : invalid(path, `has to be a ${type}`);

const string = ofType("string");
const boolean = ofType("boolean");

const number: Read = (value, path) =>
	typeof value === "number" && Number.isFinite(value)
		? value
		: invalid(path, "has to be a number");

const count: Read = (value, path) =>
	Number.isSafeInteger(value) && (value as number) >= 0
		? value
		: invalid(path, "has to be a whole number of 0 or more");

const date: Read = (value, path) =>
	value instanceof Date && !Number.isNaN(value.getTime())
		? value
		: invalid(path, "has to be a date");

const regExp: Read = (value, path) =>
	value instanceof RegExp
		? value
		: invalid(path, "has to be a regular expression");

const strings: Read = (value, path) =>
	Array.isArray(value)
		? value.map((item, index) => string(item, `${path}[${index}]`))
		: invalid(path, "has to be a list of texts");

const oneOf =
	(...values: readonly string[]): Read =>
	(value, path) =>
		values.includes(value as string)
			? value
			: invalid(path, `has to be one of ${values.join(", ")}`);

/** Data as it can be written in a literal: no functions, no class instances */
const literal: Read = (value, path) => readLiteral(value, path, 0);

function readLiteral(value: unknown, path: string, depth: number): unknown {
	if (depth > MAX_DEPTH) return invalid(path, "is nested too deeply");
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "boolean"
	) {
		return value;
	}
	if (typeof value === "number") return number(value, path);
	if (value instanceof Date) return date(value, path);
	if (Array.isArray(value)) {
		return value.map((item, index) =>
			readLiteral(item, `${path}[${index}]`, depth + 1),
		);
	}
	if (typeof value === "object" && isPlain(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => {
				// In a literal it would set the prototype
				if (key === "__proto__") invalid(path, "has a key that is not allowed");
				return [key, readLiteral(item, `${path}.${key}`, depth + 1)];
			}),
		);
	}
	return invalid(path, "has to be a fixed value");
}

function isPlain(value: object): boolean {
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === null || prototype === Object.prototype;
}

/** Copies the options in `shape`, in that order, and refuses all others */
function readObject(
	value: unknown,
	path: string,
	shape: Readonly<Record<string, Read>>,
): Record<string, unknown> {
	if (typeof value !== "object" || value === null || !isPlain(value)) {
		return invalid(path, "has to be an object");
	}
	const given = new Map(Object.entries(value));
	for (const key of given.keys()) {
		if (!Object.hasOwn(shape, key)) {
			invalid(path === "schema" ? key : `${path}.${key}`, "unknown option");
		}
	}
	const result: Record<string, unknown> = {};
	for (const [key, read] of Object.entries(shape)) {
		const item = given.get(key);
		if (item === undefined) continue;
		result[key] = read(item, path === "schema" ? key : `${path}.${key}`);
	}
	return result;
}

const COMMON: Readonly<Record<string, Read>> = {
	required: boolean,
	description: string,
	hidden: boolean,
	sensitive: boolean,
};
const WITH_DEFAULT = { ...COMMON, default: literal };

const field: Read = (value, path) => readField(value, path, 0);

function readField(value: unknown, path: string, depth: number): unknown {
	if (depth > MAX_DEPTH) return invalid(path, "is nested too deeply");
	const type = (value as { type?: unknown } | null)?.type;
	if (typeof type !== "string" || !Object.hasOwn(OPTIONS, type)) {
		return invalid(path, "has an unknown type");
	}
	return readObject(value, path, {
		type: string,
		...OPTIONS[type as FieldType],
		...(type === "array" && {
			items: (item: unknown, itemPath: string) =>
				readField(item, itemPath, depth + 1),
		}),
	});
}

const OPTIONS: Readonly<Record<FieldType, Readonly<Record<string, Read>>>> = {
	string: {
		unique: boolean,
		minLength: count,
		maxLength: count,
		pattern: regExp,
		errorMessage: string,
		...WITH_DEFAULT,
	},
	number: {
		unique: boolean,
		min: number,
		max: number,
		integer: boolean,
		...WITH_DEFAULT,
	},
	boolean: WITH_DEFAULT,
	date: { min: date, max: date, ...WITH_DEFAULT },
	json: WITH_DEFAULT,
	enum: { values: strings, ...WITH_DEFAULT },
	array: {
		items: field,
		minItems: count,
		maxItems: count,
		unique: boolean,
		...WITH_DEFAULT,
	},
	uuid: { unique: boolean, ...WITH_DEFAULT },
	relation: {
		kind: oneOf("belongsTo", "hasOne", "hasMany", "manyToMany"),
		model: string,
		foreignKey: string,
		through: string,
		onDelete: oneOf("cascade", "setNull", "restrict"),
		onUpdate: oneOf("cascade", "restrict"),
		...COMMON,
	},
	file: { multiple: boolean, allowedTypes: strings, maxSize: count, ...COMMON },
};

function checkName(name: string, path: string): void {
	const result = validateFieldName(name);
	// Dots separate relations in queries
	if (!result.valid || name.includes(".")) {
		invalid(path, `'${name}' cannot be used as the name of a field`);
	}
}

const fields: Read = (value, path) => {
	if (!Array.isArray(value)) return invalid(path, "has to be a list");
	if (value.length > MAX_FIELDS) return invalid(path, "has too many entries");
	const result: Record<string, unknown> = {};
	value.forEach((item: unknown, index) => {
		const { name, ...definition } = (item ?? {}) as Record<string, unknown>;
		const itemPath = `${path}[${index}]`;
		if (typeof name !== "string" || name === "") {
			return invalid(`${itemPath}.name`, "is missing");
		}
		checkName(name, `${itemPath}.name`);
		if (Object.hasOwn(result, name)) {
			invalid(`${itemPath}.name`, "there is another field with this name");
		}
		result[name] = field(definition, itemPath);
	});
	return result;
};

const indexes: Read = (value, path) =>
	Array.isArray(value)
		? value.map((item, index) =>
				readObject(item, `${path}[${index}]`, {
					name: (name, namePath) =>
						TABLE_NAME.test(string(name, namePath) as string)
							? name
							: invalid(namePath, "is not a valid name"),
					fields: strings,
					unique: boolean,
					type: oneOf("btree", "hash", "gist", "gin"),
				}),
			)
		: invalid(path, "has to be a list");

/** Turns what the browser sent into a schema, without judging its content */
export function readSchema(description: unknown): SchemaDefinition {
	const schema = readObject(description, "schema", {
		name: (name, path) =>
			typeof name === "string" && MODEL_NAME.test(name)
				? name
				: invalid(
						path,
						"has to start with a letter and contain only letters, digits and _",
					),
		tableName: (name, path) =>
			typeof name === "string" && TABLE_NAME.test(name)
				? name
				: invalid(path, "may contain only letters, digits and _"),
		fields,
		indexes,
		display: (display, path) =>
			readObject(display, path, { label: string, image: string }),
	});
	if (schema["name"] === undefined) invalid("name", "is missing");
	checkName(schema["name"] as string, "name");
	schema["fields"] ??= {};
	return schema as unknown as SchemaDefinition;
}

const tableOf = (schema: SchemaDefinition): string =>
	(schema.tableName ?? schema.name).toLowerCase();

/** `fields[2]`, because the name of a field can be the one of an option */
function pathOfField(
	schema: SchemaDefinition,
	name: string | undefined,
): string | undefined {
	const index = Object.keys(schema.fields).indexOf(name ?? "");
	return index < 0 ? undefined : `fields[${index}]`;
}

/** Lets core check the schema together with all that exist */
export function validateSchema(datrix: Datrix, schema: SchemaDefinition): void {
	const { name } = schema;
	const current = datrix.getSchemas();
	const existing = current
		.getAll()
		.find((other) => other.name.toLowerCase() === name.toLowerCase());
	if (existing) {
		invalid("name", `there already is a schema '${existing.name}'`);
	}

	const registry = new SchemaRegistry({
		strict: true,
		allowOverwrite: false,
		validateRelations: true,
		idType: current.getIdType(),
	});
	try {
		registry.fromJSON(current.toJSON());
		registry.register(defineSchema<SchemaDefinition>(schema));
		registry.finalizeRegistry();
	} catch (error) {
		const { message, code, schemaName, details } = error as Error & {
			code?: string;
			schemaName?: string;
			details?: unknown;
		};
		const own = schemaName === undefined || schemaName === name;
		const list = (
			Array.isArray(details)
				? (details as SchemaValidationError[])
				: [
						{
							field: (details as { field?: string } | undefined)?.field,
							message,
							code: code ?? "INVALID_SCHEMA",
						},
					]
		).map(({ field, ...problem }) => {
			// `display.label` is a path already. Other schemas are not in the form.
			const path =
				code === "INVALID_DISPLAY" || code === "DUPLICATE_TABLE_NAME"
					? field
					: pathOfField(schema, field);
			return own && path !== undefined ? { field: path, ...problem } : problem;
		});
		throw new PanelError(
			Array.isArray(details) && code !== "INVALID_DISPLAY"
				? `${message}: ${list.map((item) => item.message).join("; ")}`
				: message,
			"PANEL_INVALID_SCHEMA",
			{ details: list },
		);
	}

	// Core compares exact names, but some databases ignore the case
	const tables = new Map<string, string>();
	for (const other of registry.getAll()) {
		const taken = tables.get(tableOf(other));
		if (
			taken !== undefined &&
			!(current.has(taken) && current.has(other.name))
		) {
			invalid(
				"tableName",
				`the table '${other.tableName}' is used by '${current.has(taken) ? taken : other.name}'`,
			);
		}
		tables.set(tableOf(other), other.name);
	}
	const columns = registry.get(name)!.fields;
	for (const [position, index] of (schema.indexes ?? []).entries()) {
		if (index.fields.length === 0) {
			invalid(`indexes[${position}].fields`, "names no field");
		}
		for (const column of index.fields) {
			const definition = Object.hasOwn(columns, column)
				? columns[column]
				: undefined;
			const usable =
				definition !== undefined &&
				(definition.type !== "relation" || definition.kind === "belongsTo");
			if (!usable) {
				invalid(
					`indexes[${position}].fields`,
					`there is no column for '${column}'`,
				);
			}
		}
	}
	for (const [fieldName, definition] of Object.entries(schema.fields)) {
		checkDefault(
			fieldName,
			definition,
			`${pathOfField(schema, fieldName)}.default`,
		);
	}
}

function checkDefault(
	name: string,
	definition: FieldDefinition,
	path: string,
): void {
	if (definition.default === undefined) return;
	const result = validateField(definition.default, definition, name);
	if (!result.success) {
		invalid(path, `does not fit the field: ${result.error[0]?.message}`);
	}
}

export interface SourceStyle {
	readonly quote: '"' | "'";
	readonly semicolon: boolean;
	readonly eol: string;
	/** One level */
	readonly indent: string;
	/** Name of the exported constant */
	readonly constant: string;
	readonly exported: "named" | "default" | "commonjs";
}

export function printString(value: string, quote: '"' | "'"): string {
	// JSON leaves out the line separators, which some tools treat as new lines
	const json = JSON.stringify(value).replace(
		/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
	if (quote === '"') return json;
	return `'${json.slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

function printRegExp(value: RegExp, quote: '"' | "'"): string {
	// `source` is escaped so that it can stand between slashes
	const text = String(value);
	if (/^[\x20-\x7e]+$/.test(text)) return text;
	const args = [value.source, value.flags]
		.filter((part) => part !== "")
		.map((part) => printString(part, quote));
	return `new RegExp(${args.join(", ")})`;
}

const LINE_WIDTH = 80;

function print(value: unknown, quote: '"' | "'", indent: string): string {
	if (typeof value === "string") return printString(value, quote);
	if (value instanceof Date) {
		return `new Date(${printString(value.toISOString(), quote)})`;
	}
	if (value instanceof RegExp) return printRegExp(value, quote);
	if (typeof value !== "object" || value === null) {
		return Object.is(value, -0) ? "-0" : String(value);
	}

	const inner = `${indent}\t`;
	const isArray = Array.isArray(value);
	const parts = isArray
		? value.map((item) => print(item, quote, inner))
		: Object.entries(value).map(([key, item]) => {
				const name = /^[A-Za-z_$][\w$]*$/.test(key)
					? key
					: printString(key, quote);
				return `${name}: ${print(item, quote, inner)}`;
			});
	const [start, end] = isArray ? "[]" : "{}";
	if (parts.length === 0) return `${start}${end}`;
	const gap = isArray ? "" : " ";
	const line = `${start}${gap}${parts.join(", ")}${gap}${end}`;
	const isShort =
		!line.includes("\n") && indent.length * 2 + line.length < LINE_WIDTH - 20;
	// The schema itself, its fields and `display` always take several lines
	const isOuter = indent === "" || (indent === "\t" && !isArray);
	if (isShort && !isOuter) return line;
	return `${start}\n${parts.map((part) => `${inner}${part},\n`).join("")}${indent}${end}`;
}

export function printSchema(
	schema: SchemaDefinition,
	{ quote, semicolon, eol, indent, constant, exported }: SourceStyle,
): string {
	const end = semicolon ? ";" : "";
	const core = printString("@datrix/core", quote);
	const definition = `defineSchema(${print(schema, quote, "")})${end}\n`;
	const source = {
		named: `import { defineSchema } from ${core}${end}\n\nexport const ${constant} = ${definition}`,
		default: `import { defineSchema } from ${core}${end}\n\nexport default ${definition}`,
		commonjs: `const { defineSchema } = require(${core})${end}\n\nexports.${constant} = ${definition}`,
	}[exported];
	// Tabs and line breaks inside of values are escaped
	return source
		.replace(/^\t+/gm, (tabs) => indent.repeat(tabs.length))
		.replaceAll("\n", eol);
}
