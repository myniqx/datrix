/**
 * State of a record form and the data it sends.
 *
 * Every field has a draft: what was entered, as text where the browser has text.
 * "Not set", null and an empty text are different drafts, because a default
 * applies only to the first.
 */

import type {
	PanelField,
	PanelFieldType,
	PanelSchema,
} from "../../../src/shared/protocol";
import { SENSITIVE_MASK } from "../../../src/shared/protocol";
import { encode } from "../../../src/shared/codec";
import { formatDate, toJson } from "./format";
import { isToMany, type RecordId, recordId, type Row } from "./schema";

export type Draft =
	/** Not sent: the default of the field applies. Only when creating. */
	| { readonly kind: "unset" }
	| { readonly kind: "null" }
	/** A secret value that exists but is not shown */
	| { readonly kind: "masked" }
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "boolean"; readonly value: boolean }
	| { readonly kind: "list"; readonly items: readonly Draft[] }
	/** belongsTo, hasOne */
	| { readonly kind: "record"; readonly row: Row }
	/**
	 * hasMany, manyToMany: only the changes. The links that exist are never sent,
	 * so the ones that are not loaded stay as they are.
	 */
	| {
			readonly kind: "links";
			readonly connect: readonly Row[];
			readonly disconnect: readonly Row[];
	  };

export type Drafts = Readonly<Record<string, Draft>>;
export type FieldErrors = Readonly<Record<string, readonly string[]>>;

const UNSET: Draft = { kind: "unset" };
export const NULL: Draft = { kind: "null" };
export const textDraft = (text: string): Draft => ({ kind: "text", text });
const NO_LINKS: Draft = { kind: "links", connect: [], disconnect: [] };

/** Fields of the form. The columns of relations are edited as the relation. */
export function formFields(schema: PanelSchema): readonly PanelField[] {
	const columns = new Set(
		schema.fields
			.filter((field) => field.relation?.kind === "belongsTo")
			.map((field) => field.relation?.foreignKey),
	);
	return schema.fields.filter(
		(field) =>
			!field.generated &&
			!field.hidden &&
			!columns.has(field.name) &&
			field.relation?.writable !== false,
	);
}

/** Text for `<input type="datetime-local">`, in the time zone of the browser */
function dateText(value: unknown): string {
	const date = value instanceof Date ? value : new Date(String(value));
	if (Number.isNaN(date.getTime())) return "";
	const milliseconds = date.getMilliseconds();
	const fraction = milliseconds
		? `.${String(milliseconds).padStart(3, "0")}`
		: "";
	return `${formatDate(date).replace(" ", "T")}${fraction}`;
}

/** Draft of a stored value */
function valueDraft(field: PanelFieldType, value: unknown): Draft {
	if (value === null || value === undefined) return NULL;
	if (field.type === "json") return textDraft(toJson(value, 2));
	if (field.type === "date") return textDraft(dateText(value));
	if (field.type === "boolean" && typeof value === "boolean") {
		return { kind: "boolean", value };
	}
	const { items } = field;
	if (field.type === "array" && items && Array.isArray(value)) {
		return {
			kind: "list",
			items: value.map((item) => valueDraft(itemType(items), item)),
		};
	}
	return textDraft(typeof value === "object" ? toJson(value) : String(value));
}

/** Lists in lists are entered as JSON */
export function itemType(items: PanelFieldType): PanelFieldType {
	return items.type === "array" ? { type: "json" } : items;
}

export function initialDraft(field: PanelField, row: Row | undefined): Draft {
	if (isToMany(field)) return NO_LINKS;
	if (!row) return UNSET;
	const value = row[field.name] ?? null;
	if (value === null) return NULL;
	if (field.sensitive && value === SENSITIVE_MASK) return { kind: "masked" };
	if (field.relation) return { kind: "record", row: value as Row };
	return valueDraft(field, value);
}

export function initialDrafts(
	fields: readonly PanelField[],
	row: Row | undefined,
): Drafts {
	return Object.fromEntries(
		fields.map((field) => [field.name, initialDraft(field, row)]),
	);
}

/** Draft of a new element of a list */
export function newItem(items: PanelFieldType): Draft {
	return items.type === "boolean"
		? { kind: "boolean", value: false }
		: textDraft("");
}

/**
 * Draft after typing. An emptied input goes back to where it started when there
 * was no value; otherwise it is an empty text, or null where text has no meaning.
 */
export function typedDraft(
	field: PanelFieldType,
	initial: Draft,
	text: string,
): Draft {
	if (text !== "" || field.type === "string") {
		return text === "" && isEmpty(initial) ? initial : textDraft(text);
	}
	return isEmpty(initial) ? initial : NULL;
}

function isEmpty(draft: Draft): boolean {
	return (
		draft.kind === "unset" || draft.kind === "null" || draft.kind === "masked"
	);
}

type Parsed =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly error: string; readonly item?: number };

const value = (result: unknown): Parsed => ({ ok: true, value: result });
const failure = (error: string): Parsed => ({ ok: false, error });

function parseNumber(text: string): Parsed {
	const trimmed = text.trim();
	const number = Number(trimmed);
	if (trimmed === "" || !Number.isFinite(number)) {
		return failure("Enter a number");
	}
	// 9007199254740993 would silently become ...992
	if (/^-?\d+$/.test(trimmed) && BigInt(trimmed) !== BigInt(number)) {
		return failure("This number has too many digits to be stored exactly");
	}
	return value(number);
}

function parseText(field: PanelFieldType, text: string): Parsed {
	switch (field.type) {
		case "number":
			return parseNumber(text);
		case "date": {
			const date = new Date(text);
			return Number.isNaN(date.getTime())
				? failure("Enter a date and a time")
				: value(date);
		}
		case "json":
			try {
				return value(JSON.parse(text));
			} catch (error) {
				return failure(
					`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		case "enum":
			return text === "" && !field.values?.includes("")
				? failure("Choose a value")
				: value(text);
		case "uuid":
			return text.trim() === "" ? failure("Enter a UUID") : value(text.trim());
		default:
			return value(text);
	}
}

const ids = (rows: readonly Row[]): RecordId[] =>
	rows.map(recordId).filter((id) => id !== undefined);

/** Value to send. Only text that is no value of the type is an error here. */
export function parseDraft(field: PanelFieldType, draft: Draft): Parsed {
	switch (draft.kind) {
		case "unset":
		case "masked":
			return value(undefined);
		case "null":
			return value(null);
		case "boolean":
			return value(draft.value);
		case "text":
			return parseText(field, draft.text);
		case "record":
			return value(recordId(draft.row));
		case "links":
			return value({
				...(draft.connect.length > 0 && { connect: ids(draft.connect) }),
				...(draft.disconnect.length > 0 && {
					disconnect: ids(draft.disconnect),
				}),
			});
		case "list": {
			const type = itemType(field.items ?? { type: "json" });
			const values: unknown[] = [];
			for (const [item, entry] of draft.items.entries()) {
				const parsed = parseDraft(type, entry);
				if (!parsed.ok) return { ok: false, error: parsed.error, item };
				values.push(parsed.value);
			}
			return value(values);
		}
	}
}

/** Whether both drafts stand for the same value: "5" and "5.0" do */
export function sameDraft(field: PanelFieldType, a: Draft, b: Draft): boolean {
	if (a === b) return true;
	const keeps = (draft: Draft) =>
		draft.kind === "unset" || draft.kind === "masked";
	if (keeps(a) || keeps(b)) return a.kind === b.kind;
	const first = parseDraft(field, a);
	const second = parseDraft(field, b);
	return first.ok && second.ok
		? encode(first.value) === encode(second.value)
		: encode(a) === encode(b);
}

export function changedFields(
	fields: readonly PanelField[],
	initial: Drafts,
	drafts: Drafts,
): readonly PanelField[] {
	return fields.filter((field) => {
		const before = initial[field.name];
		const after = drafts[field.name];
		return before && after && !sameDraft(field, before, after);
	});
}

/** Name of an element of a list in errors, as the server writes it */
export const itemName = (name: string, index: number) => `${name}[${index}]`;

/** Data of the changed fields, or what has to be corrected first */
export function formData(
	fields: readonly PanelField[],
	initial: Drafts,
	drafts: Drafts,
):
	| { readonly ok: true; readonly data: Record<string, unknown> }
	| { readonly ok: false; readonly errors: FieldErrors } {
	const data: Record<string, unknown> = {};
	const errors: Record<string, readonly string[]> = {};
	for (const field of changedFields(fields, initial, drafts)) {
		const parsed = parseDraft(field, drafts[field.name] as Draft);
		if (parsed.ok) {
			if (parsed.value !== undefined) data[field.name] = parsed.value;
		} else {
			const name =
				parsed.item === undefined
					? field.name
					: itemName(field.name, parsed.item);
			errors[name] = [parsed.error];
		}
	}
	return Object.keys(errors).length > 0
		? { ok: false, errors }
		: { ok: true, data };
}

const range = (
	min: number | string | undefined,
	max: number | string | undefined,
	unit = "",
): string | undefined => {
	if (min === undefined && max === undefined) return undefined;
	if (min === max) return `exactly ${min}${unit}`;
	if (max === undefined) return `at least ${min}${unit}`;
	if (min === undefined) return `at most ${max}${unit}`;
	return `${min} to ${max}${unit}`;
};

const limit = (bound: number | Date | undefined) =>
	bound instanceof Date ? formatDate(bound) : bound;

/** Rules of a field in words, shown below its input */
export function describeRules(field: PanelField | PanelFieldType): string {
	const { items, relation } = field;
	const unique = "unique" in field && field.unique;
	return [
		field.integer && "whole number",
		range(limit(field.min), limit(field.max)),
		range(field.minLength, field.maxLength, " characters"),
		range(field.minItems, field.maxItems, " items"),
		field.pattern && `matches ${field.pattern}`,
		items && describeRules(itemType(items)) && "each item: ",
		unique && (field.type === "array" ? "no item twice" : "unique"),
		relation?.file?.allowedTypes?.join(", "),
	]
		.filter(Boolean)
		.map((rule) =>
			rule === "each item: " && items
				? `each item ${describeRules(itemType(items))}`
				: rule,
		)
		.join(" · ");
}

/**
 * Which rule of the schema a value breaks. Only a hint: hooks can still change
 * the value before it is checked, so the server decides.
 */
export function findProblem(
	field: PanelField | PanelFieldType,
	draft: Draft,
): string | undefined {
	if (draft.kind === "null") {
		return "required" in field && field.required
			? "A value is required"
			: undefined;
	}
	if (draft.kind === "unset") {
		return "required" in field && field.required && !field.hasDefault
			? "A value is required"
			: undefined;
	}
	const parsed = parseDraft(field, draft);
	if (!parsed.ok) return parsed.item === undefined ? parsed.error : undefined;

	const entry = parsed.value;
	const outside = (
		size: number | Date,
		min: number | Date | undefined,
		max: number | Date | undefined,
	) => (min !== undefined && size < min) || (max !== undefined && size > max);
	const allowed = (min: typeof field.min, max: typeof field.max, unit = "") =>
		`Allowed: ${range(limit(min), limit(max), unit)}`;

	if (typeof entry === "string" && field.type === "string") {
		if (outside(entry.length, field.minLength, field.maxLength)) {
			return `${allowed(field.minLength, field.maxLength, " characters")}, now ${entry.length}`;
		}
		// A copy, because `g` and `y` patterns remember where they stopped
		if (field.pattern && !new RegExp(field.pattern).test(entry)) {
			return field.errorMessage ?? `Has to match ${field.pattern}`;
		}
	}
	if (typeof entry === "number") {
		if (field.integer && !Number.isInteger(entry)) return "No whole number";
		if (outside(entry, field.min, field.max)) {
			return allowed(field.min, field.max);
		}
	}
	if (entry instanceof Date && outside(entry, field.min, field.max)) {
		return allowed(field.min, field.max);
	}
	if (field.type === "enum" && !field.values?.includes(String(entry))) {
		return "Not one of the values of this field";
	}
	if (
		draft.kind === "list" &&
		outside(draft.items.length, field.minItems, field.maxItems)
	) {
		return `${allowed(field.minItems, field.maxItems, " items")}, now ${draft.items.length}`;
	}
	return undefined;
}
