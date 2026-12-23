/**
 * JSON values in colored parts. Everything here stops early, so that a value of
 * several megabytes costs no more than what is shown of it.
 */

export type JsonKind =
	"key" | "string" | "number" | "boolean" | "null" | "punctuation";

export interface JsonToken {
	readonly kind: JsonKind;
	readonly text: string;
}

/** Entries of an object or a list that are shown at once */
export const JSON_PAGE = 100;
/** Characters of a text that are shown before asking */
export const JSON_TEXT = 2000;
/** Lines that are open at the beginning */
const OPEN_LINES = 200;

export type JsonNode =
	| { readonly list: readonly unknown[] }
	| { readonly object: Readonly<Record<string, unknown>> }
	| { readonly kind: JsonKind; readonly value: unknown };

/** The value as JSON.stringify sees it, without looking at its content */
export function jsonNode(input: unknown): JsonNode {
	const value =
		typeof (input as { toJSON?: unknown } | null | undefined)?.toJSON ===
		"function"
			? (input as { toJSON(): unknown }).toJSON()
			: input;
	switch (typeof value) {
		case "string":
			return { kind: "string", value };
		case "number":
			return Number.isFinite(value)
				? { kind: "number", value }
				: { kind: "null", value: null };
		case "bigint":
			return { kind: "number", value: String(value) };
		case "boolean":
			return { kind: "boolean", value };
		case "object":
			if (value === null) break;
			return Array.isArray(value)
				? { list: value }
				: { object: value as Readonly<Record<string, unknown>> };
	}
	return { kind: "null", value: null };
}

/** Items of a list that fit into badges instead */
export function isSimpleItem(value: unknown): value is string | number {
	return typeof value === "string" || typeof value === "number";
}

/** Names of an object that JSON has as well */
export function jsonKeys(object: Readonly<Record<string, unknown>>): string[] {
	return Object.keys(object).filter((key) => object[key] !== undefined);
}

/** Text of a simple value, with at most `limit` characters of a string */
export function jsonText(value: unknown, limit = Infinity): string {
	if (typeof value !== "string") return String(value);
	return value.length > limit
		? `${JSON.stringify(value.slice(0, limit)).slice(0, -1)}…`
		: JSON.stringify(value);
}

/** The value in one line, cut after `limit` characters */
export function jsonLine(value: unknown, limit = 120): readonly JsonToken[] {
	const tokens: JsonToken[] = [];
	let left = limit;
	/** false when there is no room for more */
	const add = (kind: JsonKind, text: string): boolean => {
		if (text.length <= left) {
			tokens.push({ kind, text });
			left -= text.length;
			return true;
		}
		tokens.push({ kind, text: `${text.slice(0, left).replace(/…$/, "")}…` });
		left = -1;
		return false;
	};
	const visit = (item: unknown): boolean => {
		const node = jsonNode(item);
		if ("list" in node) {
			if (!add("punctuation", "[")) return false;
			for (let index = 0; index < node.list.length; index++) {
				if (index > 0 && !add("punctuation", ", ")) return false;
				if (!visit(node.list[index])) return false;
			}
			return add("punctuation", "]");
		}
		if ("object" in node) {
			if (!add("punctuation", "{")) return false;
			let isFirst = true;
			for (const key in node.object) {
				if (!Object.hasOwn(node.object, key)) continue;
				if (node.object[key] === undefined) continue;
				if (!isFirst && !add("punctuation", ", ")) return false;
				isFirst = false;
				if (!add("key", jsonText(key, limit))) return false;
				if (!add("punctuation", ": ")) return false;
				if (!visit(node.object[key])) return false;
			}
			return add("punctuation", "}");
		}
		return add(node.kind, jsonText(node.value, limit));
	};
	visit(value);
	return tokens;
}

/**
 * Objects and lists to open at the beginning: the outer ones first, as long as
 * the result stays short. The outermost is always open.
 */
export function initiallyOpen(value: unknown): ReadonlySet<unknown> {
	const open = new Set<unknown>();
	const queue: unknown[] = [value];
	let lines = 0;
	for (let index = 0; index < queue.length; index++) {
		const item = queue[index];
		const node = jsonNode(item);
		if (!("list" in node || "object" in node)) continue;
		const children =
			"list" in node
				? node.list.slice(0, JSON_PAGE)
				: jsonKeys(node.object)
						.slice(0, JSON_PAGE)
						.map((key) => node.object[key]);
		lines += children.length + 1;
		if (index > 0 && lines > OPEN_LINES) break;
		open.add(item);
		queue.push(...children);
	}
	return open;
}
