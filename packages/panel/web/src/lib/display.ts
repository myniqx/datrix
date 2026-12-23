/**
 * Name and image of a record. The server sends which fields they are made of,
 * see `src/display.ts`.
 */

import type {
	DatrixRecord,
	DisplayTemplate,
	PopulateOptions,
} from "@datrix/core";
import type { PanelOwnImage, PanelSchema } from "../../../src/shared/protocol";
import { formatDate, truncate } from "./format";
import { isRow, type Row } from "./schema";

function templateFields(template: DisplayTemplate): string[] {
	return template.flatMap((part) =>
		typeof part === "string" ? [] : [part.field],
	);
}

/** Fields the name of a record is made of */
export function labelFields(schema: PanelSchema): readonly string[] {
	return [...new Set(templateFields(schema.label))];
}

function imageFields(image: PanelOwnImage): readonly string[] {
	switch (image.kind) {
		case "media":
			// The server derives the address from the key
			return ["mimeType", "key", "variants"];
		case "field":
			return [image.field];
		case "template":
			return templateFields(image.template);
	}
}

/**
 * What to load to show a link to a record. An image of another record comes with
 * the same query.
 */
export function linkOptions(schema: PanelSchema): {
	readonly select: string[];
	readonly populate?: Record<string, PopulateOptions<DatrixRecord>>;
} {
	const { image } = schema;
	const own = image && image.kind !== "relation" ? imageFields(image) : [];
	return {
		select: [...new Set(["id", ...labelFields(schema), ...own])],
		...(image?.kind === "relation" && {
			populate: {
				[image.field]: {
					select: [...new Set(["id", ...imageFields(image.image)])],
				},
			},
		}),
	};
}

/** Long enough for any label, and a limit for the work on a huge value */
const MAX_LABEL_INPUT = 1000;

function clean(text: string): string {
	return text.slice(0, MAX_LABEL_INPUT).replace(/\s+/g, " ").trim();
}

/**
 * Text of a json value: one of its translations (`{ en, nl }`), its first text,
 * or the items of a list. Empty when there is nothing readable.
 */
function jsonText(value: object, languages: readonly string[]): string {
	if (Array.isArray(value)) {
		return clean(
			value
				.slice(0, 10)
				.filter((item) => typeof item === "string" || typeof item === "number")
				.join(", "),
		);
	}
	const texts: [key: string, text: string][] = [];
	for (const [key, item] of Object.entries(value)) {
		const text = typeof item === "string" ? clean(item) : "";
		if (text !== "") texts.push([key.toLowerCase().replaceAll("_", "-"), text]);
	}
	for (const language of [...languages, "en"]) {
		const wanted = language.toLowerCase();
		const base = wanted.split("-")[0] ?? wanted;
		const match =
			texts.find(([key]) => key === wanted) ??
			texts.find(([key]) => key === base) ??
			texts.find(([key]) => key.startsWith(`${base}-`));
		if (match) return match[1];
	}
	return texts[0]?.[1] ?? "";
}

function valueText(value: unknown, languages: readonly string[]): string {
	if (value === null || value === undefined) return "";
	if (value instanceof Date) return formatDate(value);
	if (typeof value === "object") return jsonText(value, languages);
	return clean(String(value));
}

/**
 * Name of a record, or its id when the fields are empty. A field without a value
 * takes the text around it along: `"{kind} · {amount}"` never ends with a dot.
 */
export function recordLabel(
	schema: PanelSchema,
	row: Row,
	languages: readonly string[] = navigator.languages ?? [],
): string {
	let label = "";
	/** Fixed text since the last field */
	let between = "";
	let isFirst = true;
	let isLastShown = false;
	for (const part of schema.label) {
		if (typeof part === "string") {
			between = part;
			continue;
		}
		const text = valueText(row[part.field], languages);
		isLastShown = text !== "";
		if (isLastShown) {
			label += (isFirst || label !== "" ? between : "") + text;
		}
		isFirst = false;
		between = "";
	}
	if (label.trim() === "") return `#${String(row["id"])}`;
	return truncate((label + (isLastShown ? between : "")).trim());
}

export interface RecordImage {
	/** Address the browser may load */
	readonly url?: string;
	/** Origin the image is not loaded from */
	readonly refused?: string;
}

/** Address the browser can open; a relative one belongs to the user's app */
export function fileUrl(value: Row): string | undefined {
	const { url } = value;
	return typeof url === "string" && /^https?:\/\//i.test(url) ? url : undefined;
}

/** Smallest variant that is still sharp at `width`, otherwise the original */
function mediaImage(row: Row, width: number): RecordImage {
	if (!String(row["mimeType"]).startsWith("image/")) return {};
	const variants = isRow(row["variants"]) ? Object.values(row["variants"]) : [];
	const [variant] = variants
		.filter(isRow)
		.filter((item) => Number(item["width"]) >= width && fileUrl(item))
		.sort((a, b) => Number(a["width"]) - Number(b["width"]));
	const url = fileUrl(variant ?? row);
	return url === undefined ? {} : { url };
}

/** An address that was stored whole */
function storedImage(value: unknown, origins: readonly string[]): RecordImage {
	const text = typeof value === "string" ? value.trim() : "";
	if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) return {};
	const { href, origin, username, password } = new URL(text);
	if (username !== "" || password !== "") return {};
	return origins.includes(origin) ? { url: href } : { refused: origin };
}

/** The slashes of a storage key stay, everything else is encoded */
function encodePath(path: string): string | undefined {
	const segments = path.split("/");
	// The browser would resolve them and leave the directory of the template
	if (segments.some((segment) => segment === "." || segment === "..")) {
		return undefined;
	}
	return segments.map(encodeURIComponent).join("/");
}

function templateImage(
	image: Extract<PanelOwnImage, { kind: "template" }>,
	row: Row,
): RecordImage {
	const { template, origin } = image;
	const [start, only] = template;
	let url = "";
	for (const part of template) {
		if (typeof part === "string") {
			url += part;
			continue;
		}
		const value = row[part.field];
		const text =
			typeof value === "string" || typeof value === "number"
				? String(value).trim()
				: "";
		if (text === "") return {};
		// "https://cdn.example.com/{photo}" also names the host of whole addresses
		if (
			part === only &&
			template.length === 2 &&
			start === `${origin}/` &&
			/^https?:\/\//i.test(text)
		) {
			return storedImage(text, [origin]);
		}
		try {
			const encoded = /[?#]/.test(url)
				? encodeURIComponent(text)
				: encodePath(url.endsWith("/") ? text.replace(/^\/+/, "") : text);
			if (encoded === undefined || encoded === "") return {};
			url += encoded;
		} catch {
			// Half of a surrogate pair cannot be encoded
			return {};
		}
	}
	return { url };
}

/** Image of a record that is shown `width` pixels wide */
export function recordImage(
	schema: PanelSchema,
	row: Row,
	width: number,
): RecordImage {
	const { image } = schema;
	if (!image) return {};
	const source = image.kind === "relation" ? row[image.field] : row;
	const own = image.kind === "relation" ? image.image : image;
	if (!isRow(source)) return {};
	switch (own.kind) {
		case "media":
			return mediaImage(source, width);
		case "field":
			return storedImage(source[own.field], own.origins);
		case "template":
			return templateImage(own, source);
	}
}
