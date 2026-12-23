/**
 * State of the form for a new schema, and the description it sends.
 *
 * Only text that is no value at all (a number that is none) is an error here.
 * Everything else is decided by the server.
 */

import type {
	NewField,
	NewFieldType,
	NewSchema,
	PanelFieldType,
	SchemaProblem,
} from "../../../src/shared/protocol";
import { ConnectionError, DatrixRpcError } from "./client";
import { type Draft, type FieldErrors, itemName, parseDraft } from "./form";
import { type FormErrors, NO_ERRORS } from "./form-errors";

export type FieldType = NewFieldType["type"];

type OptionName<T extends FieldType> = Exclude<
	keyof Extract<NewFieldType, { type: T }> & string,
	"type" | "default" | "items"
>;

/** An option as it is entered: a switch, or text */
export interface FieldOption<Name extends string = string> {
	readonly name: Name;
	readonly label: string;
	/** `lines`: a list with one text per line */
	readonly input: "switch" | "text" | "number" | "date" | "pattern" | "lines";
	/** Fixed choices of a `text`, with what they do */
	readonly choices?: Readonly<Record<string, string>>;
	readonly help?: string;
	readonly placeholder?: string;
	/** Always visible, not only under "More options" */
	readonly main?: boolean;
	/** Relations the option is for */
	readonly kinds?: readonly string[];
}

const REQUIRED = {
	name: "required",
	label: "Required",
	input: "switch",
	main: true,
} as const;
const UNIQUE = {
	name: "unique",
	label: "Unique",
	input: "switch",
	main: true,
	help: "No two records can have the same value.",
} as const;
const COMMON = [
	{
		name: "description",
		label: "Description",
		input: "text",
		help: "Shown below the input in the panel.",
	},
	{
		name: "sensitive",
		label: "Sensitive",
		input: "switch",
		help: "The panel never shows the value.",
	},
	{
		name: "hidden",
		label: "Hidden",
		input: "switch",
		help: "Left out of API responses and of the panel.",
	},
] as const;

const TO_ONE_COLUMN = ["belongsTo", "hasOne", "hasMany"] as const;

export const RELATION_KINDS = {
	belongsTo: "Each record has one of the other model, stored in its own column",
	hasOne: "One record of the other model points to each of these",
	hasMany: "Many records of the other model point to each of these",
	manyToMany: "Both sides can have many, stored in a table in between",
} as const;

/** The type stays in sync with what the server accepts */
export const FIELD_OPTIONS: {
	readonly [T in FieldType]: readonly FieldOption<OptionName<T>>[];
} = {
	string: [
		REQUIRED,
		UNIQUE,
		{ name: "minLength", label: "Min length", input: "number" },
		{ name: "maxLength", label: "Max length", input: "number" },
		{
			name: "pattern",
			label: "Pattern",
			input: "pattern",
			placeholder: "^[a-z]+$",
			help: "A regular expression. With flags: /^[a-z]+$/i",
		},
		{
			name: "errorMessage",
			label: "Message",
			input: "text",
			help: "Shown when a value does not match the pattern.",
		},
		...COMMON,
	],
	number: [
		REQUIRED,
		UNIQUE,
		{ name: "integer", label: "Whole numbers", input: "switch", main: true },
		{ name: "min", label: "Min", input: "number" },
		{ name: "max", label: "Max", input: "number" },
		...COMMON,
	],
	boolean: [REQUIRED, ...COMMON],
	date: [
		REQUIRED,
		{ name: "min", label: "Earliest", input: "date" },
		{ name: "max", label: "Latest", input: "date" },
		...COMMON,
	],
	json: [REQUIRED, ...COMMON],
	enum: [
		REQUIRED,
		{
			name: "values",
			label: "Values",
			input: "lines",
			main: true,
			placeholder: "draft\npublished",
			help: "One per line.",
		},
		...COMMON,
	],
	array: [
		REQUIRED,
		{
			name: "unique",
			label: "Unique items",
			input: "switch",
			main: true,
			help: "No value twice in one list.",
		},
		{ name: "minItems", label: "Min items", input: "number" },
		{ name: "maxItems", label: "Max items", input: "number" },
		...COMMON,
	],
	uuid: [REQUIRED, UNIQUE, ...COMMON],
	relation: [
		{ ...REQUIRED, kinds: ["belongsTo"] },
		{
			name: "foreignKey",
			label: "Column",
			input: "text",
			kinds: TO_ONE_COLUMN,
			help: "Name of the column with the id. Without it, one is chosen.",
		},
		{
			name: "through",
			label: "Table in between",
			input: "text",
			kinds: ["manyToMany"],
			help: "Name of the table. Without it, one is chosen.",
		},
		{
			name: "onDelete",
			label: "When the parent is deleted",
			input: "text",
			kinds: TO_ONE_COLUMN,
			choices: {
				cascade: "Delete the children too",
				setNull: "Keep the children, clear the link",
				restrict: "Refuse while there are children",
			},
			help: "The children are the records with the column.",
		},
		{
			name: "onUpdate",
			label: "When the id of the parent changes",
			input: "text",
			kinds: TO_ONE_COLUMN,
			choices: {
				cascade: "Change the link too",
				restrict: "Refuse while there are children",
			},
		},
		...COMMON,
	],
	file: [
		REQUIRED,
		{
			name: "multiple",
			label: "Several files",
			input: "switch",
			main: true,
		},
		{
			name: "allowedTypes",
			label: "Allowed types",
			input: "lines",
			placeholder: "image/*\napplication/pdf",
			help: "MIME types, one per line.",
		},
		{ name: "maxSize", label: "Max size", input: "number", help: "In bytes." },
		...COMMON,
	],
};

export const FIELD_TYPES = Object.keys(FIELD_OPTIONS) as FieldType[];
/** Lists of other lists, relations and files are written in the file */
export const ITEM_TYPES = FIELD_TYPES.filter(
	(type) => !["array", "relation", "file"].includes(type),
);
/** They describe the field, not a value */
const NOT_FOR_ITEMS = new Set([
	"required",
	"unique",
	...COMMON.map((option) => option.name),
]);

export const replaceAt = <T>(
	list: readonly T[],
	index: number,
	item: T,
): readonly T[] => list.map((old, i) => (i === index ? item : old));

export interface TypeDraft {
	readonly type: FieldType;
	/** Text and switches by option. Those of another type wait for its return. */
	readonly options: Readonly<Record<string, string | boolean>>;
}

export interface FieldDraft extends TypeDraft {
	readonly key: string;
	readonly name: string;
	readonly default: Draft;
	readonly items: TypeDraft;
	/** Of a relation */
	readonly kind: string;
	readonly model: string;
}

export interface IndexDraft {
	readonly key: string;
	readonly name: string;
	/** Keys of fields, so that they can be renamed, or names of `TIMESTAMPS` */
	readonly fields: readonly string[];
	readonly unique: boolean;
	/** Empty: the default of the database */
	readonly type: string;
}

export interface SchemaDraft {
	readonly name: string;
	readonly tableName: string;
	readonly file: string;
	readonly label: string;
	readonly image: string;
	readonly fields: readonly FieldDraft[];
	readonly indexes: readonly IndexDraft[];
}

export const TIMESTAMPS = ["createdAt", "updatedAt"] as const;
export const NO_DEFAULT: Draft = { kind: "unset" };

let lastKey = 0;
const newKey = (): string => `new-${++lastKey}`;

export const newField = (): FieldDraft => ({
	key: newKey(),
	name: "",
	type: "string",
	options: {},
	default: NO_DEFAULT,
	items: { type: "string", options: {} },
	kind: "belongsTo",
	model: "",
});

export const newIndex = (): IndexDraft => ({
	key: newKey(),
	name: "",
	fields: [],
	unique: false,
	type: "",
});

export const newSchema = (): SchemaDraft => ({
	name: "",
	tableName: "",
	file: "",
	label: "",
	image: "",
	fields: [newField()],
	indexes: [],
});

/** Options the form shows for a field, or for the items of a list */
export function optionsOf(
	draft: TypeDraft | FieldDraft,
): readonly FieldOption[] {
	const options: readonly FieldOption[] = FIELD_OPTIONS[draft.type];
	if (!("kind" in draft)) {
		return options.filter(({ name }) => !NOT_FOR_ITEMS.has(name));
	}
	return options.filter(
		({ kinds }) => kinds === undefined || kinds.includes(draft.kind),
	);
}

/** Fields that have a column of their own, which an index can use */
export const hasColumn = (field: FieldDraft): boolean =>
	field.type === "relation"
		? field.kind === "belongsTo"
		: field.type !== "file";

export const linesOf = (text: string): string[] =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");

/** The type as the input for its default needs it */
export function valueType(draft: TypeDraft, items?: TypeDraft): PanelFieldType {
	const { type, options } = draft;
	return {
		type,
		...(type === "enum" && {
			values: linesOf(String(options["values"] ?? "")),
		}),
		...(type === "number" && options["integer"] === true && { integer: true }),
		...(type === "array" && items && { items: valueType(items) }),
	};
}

export const hasDefault = (type: FieldType): boolean =>
	type !== "relation" && type !== "file";

type Parsed =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly error: string };

function parsePattern(text: string): Parsed {
	const literal = /^\/(.+)\/([a-z]*)$/s.exec(text);
	try {
		return {
			ok: true,
			value: literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(text),
		};
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/** undefined when nothing was entered, which leaves the option out */
function parseOption(
	option: FieldOption,
	entered: string | boolean | undefined,
): Parsed {
	if (option.input === "switch") {
		return { ok: true, value: entered === true ? true : undefined };
	}
	const text = typeof entered === "string" ? entered : "";
	// Without values an enum is refused by the server, which says so
	if (option.input === "lines") {
		const lines = linesOf(text);
		const isNeeded = option.name === "values";
		return {
			ok: true,
			value: lines.length > 0 || isNeeded ? lines : undefined,
		};
	}
	if (text.trim() === "") return { ok: true, value: undefined };
	switch (option.input) {
		case "number":
		case "date":
			return parseDraft({ type: option.input }, { kind: "text", text });
		case "pattern":
			return parsePattern(text);
		default:
			return { ok: true, value: text.trim() };
	}
}

/** The description of the schema, or what cannot be sent */
export function describeSchema(
	draft: SchemaDraft,
):
	| { readonly ok: true; readonly schema: NewSchema }
	| { readonly ok: false; readonly errors: FieldErrors } {
	const errors: Record<string, readonly string[]> = {};
	const readOptions = (
		type: TypeDraft | FieldDraft,
		path: string,
	): Record<string, unknown> => {
		const result: Record<string, unknown> = { type: type.type };
		for (const option of optionsOf(type)) {
			const parsed = parseOption(option, type.options[option.name]);
			if (!parsed.ok) errors[`${path}.${option.name}`] = [parsed.error];
			else if (parsed.value !== undefined) result[option.name] = parsed.value;
		}
		return result;
	};

	const fields = draft.fields.map((field, index) => {
		const path = `fields[${index}]`;
		const definition = readOptions(field, path);
		if (field.type === "relation") {
			definition["kind"] = field.kind;
			definition["model"] = field.model;
		}
		if (field.type === "array") {
			definition["items"] = readOptions(field.items, `${path}.items`);
		}
		if (hasDefault(field.type)) {
			const parsed = parseDraft(valueType(field, field.items), field.default);
			if (!parsed.ok) {
				const name = `${path}.default`;
				errors[parsed.item === undefined ? name : itemName(name, parsed.item)] =
					[parsed.error];
			} else if (parsed.value !== undefined) {
				definition["default"] = parsed.value;
			}
		}
		return { name: field.name.trim(), ...definition } as NewField;
	});
	if (Object.keys(errors).length > 0) return { ok: false, errors };

	const names = new Map(
		draft.fields.map((field) => [field.key, field.name.trim()]),
	);
	const text = <K extends string>(key: K, value: string) =>
		(value.trim() === "" ? {} : { [key]: value.trim() }) as Partial<
			Record<K, string>
		>;
	const display = {
		...text("label", draft.label),
		...text("image", draft.image),
	};
	return {
		ok: true,
		schema: {
			name: draft.name.trim(),
			...text("tableName", draft.tableName),
			fields,
			...(draft.indexes.length > 0 && {
				indexes: draft.indexes.map((index) => ({
					...text("name", index.name),
					fields: index.fields.map((key) => names.get(key) ?? key),
					...(index.unique && { unique: true }),
					...(text("type", index.type) as { type?: "btree" }),
				})),
			}),
			...(Object.keys(display).length > 0 && { display }),
			...text("file", draft.file),
		},
	};
}

/** Core names only the field for these */
const OPTION_OF_CODE: Readonly<Record<string, string>> = {
	EMPTY_ENUM: "values",
	MISSING_RELATION_MODEL: "model",
	INVALID_RELATION_TARGET: "model",
	FOREIGN_KEY_COLLISION: "foreignKey",
};

/** Paths of everything in the form that can show an error */
function inputPaths(draft: SchemaDraft): ReadonlySet<string> {
	const paths = [
		"name",
		"tableName",
		"file",
		"fields",
		"display.label",
		"display.image",
	];
	for (const [index, field] of draft.fields.entries()) {
		const own = ["name", "type", "default", "kind", "model"].concat(
			optionsOf(field).map(({ name }) => name),
		);
		if (field.type === "array") {
			own.push("items");
			own.push(...optionsOf(field.items).map(({ name }) => `items.${name}`));
		}
		paths.push(...own.map((name) => `fields[${index}].${name}`));
	}
	for (const index of draft.indexes.keys()) {
		for (const name of ["name", "fields", "type"]) {
			paths.push(`indexes[${index}].${name}`);
		}
	}
	return new Set(paths);
}

/** The input for a problem, undefined when it is about the whole form */
function findInput(
	inputs: ReadonlySet<string>,
	{ field: path, code }: SchemaProblem,
): string | undefined {
	if (code === "NO_FIELDS") return "fields";
	if (path === undefined) return undefined;
	const item = /^(.+\.default)\[\d+\]$/.exec(path);
	if (item && inputs.has(item[1]!)) return path;
	if (/^fields\[\d+\]$/.test(path)) {
		const option = `${path}.${OPTION_OF_CODE[code]}`;
		return inputs.has(option) ? option : `${path}.name`;
	}
	// `values[0]` belongs to `values`
	for (let rest = path; rest !== "";) {
		if (inputs.has(rest)) return rest;
		rest = rest.slice(
			0,
			Math.max(rest.lastIndexOf("."), rest.lastIndexOf("["), 0),
		);
	}
	return undefined;
}

/** Errors of the server by input */
export function schemaErrors(error: unknown, draft: SchemaDraft): FormErrors {
	if (error instanceof ConnectionError) {
		return {
			...NO_ERRORS,
			form: [
				`${error.message}. Start it again with \`datrix panel\` and keep this page open, nothing entered here is lost.`,
			],
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	if (!(error instanceof DatrixRpcError))
		return { fields: {}, form: [message] };
	if (["PANEL_FILE_EXISTS", "PANEL_PATH_REFUSED"].includes(error.code)) {
		return { fields: { file: [message] }, form: [] };
	}
	const context = error.details["context"] as
		{ readonly details?: readonly SchemaProblem[] } | undefined;
	if (error.code !== "PANEL_INVALID_SCHEMA" || !context?.details?.length) {
		return { fields: {}, form: [message] };
	}
	const inputs = inputPaths(draft);
	const sentence = (text: string) =>
		text.charAt(0).toUpperCase() + text.slice(1);
	const fields: Record<string, string[]> = {};
	const form: string[] = [];
	for (const problem of context.details) {
		const input = findInput(inputs, problem);
		if (input === undefined) form.push(sentence(problem.message));
		else (fields[input] ??= []).push(sentence(problem.message));
	}
	return { fields, form };
}
