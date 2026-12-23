/**
 * How a record is shown: its name and its image, from the `display` option of
 * the schema. Core has validated the option.
 */

import {
	type Datrix,
	type DisplayTemplate,
	getTemplateOrigin,
	parseDisplayTemplate,
	type SchemaDefinition,
} from "@datrix/core";
import type { SchemaAccess } from "./access";
import type { MediaFiles } from "./media";
import type { PanelImage, PanelOwnImage } from "./shared/protocol";

const LABEL_FIELDS = [
	"name",
	"title",
	"email",
	"slug",
	"label",
	"key",
	"code",
] as const;
const LABEL_TYPES = ["string", "number", "enum", "json"];

/** The configured label, otherwise a field that usually names a record */
export function describeLabel(
	schema: SchemaDefinition,
	access: SchemaAccess,
	media: MediaFiles,
): DisplayTemplate {
	const label = schema.display?.label;
	if (label !== undefined) return parseDisplayTemplate(label) ?? [];

	const sensitive = access.sensitiveFields(schema);
	const usable = Object.entries(schema.fields).filter(
		([name, field]) => !field.hidden && !sensitive.has(name),
	);
	const names = media.isMedia(schema)
		? ["originalName", "filename"]
		: LABEL_FIELDS;
	const field =
		names.find((name) =>
			usable.some(
				([other, { type }]) => other === name && LABEL_TYPES.includes(type),
			),
		) ??
		usable.find(
			([, other]) => other.type === "string" && other.unique === true,
		)?.[0];
	return field === undefined ? [] : [{ field }];
}

/**
 * Origins the pages may load images from: the storage of uploaded files and the
 * hosts of the configured templates. Never one that is only found in the data,
 * because users of the project may be able to write there.
 */
export function imageOrigins(
	datrix: Datrix,
	media: MediaFiles,
): readonly string[] {
	const configured = datrix.getAllSchemas().map(({ display }) => {
		const template = display?.image && parseDisplayTemplate(display.image);
		return template ? getTemplateOrigin(template) : undefined;
	});
	return [...new Set([media.origin(), ...configured])].filter(
		(origin) => typeof origin === "string",
	);
}

function describeOwnImage(
	schema: SchemaDefinition,
	media: MediaFiles,
	origins: readonly string[],
): PanelOwnImage | null {
	if (media.isMedia(schema)) return { kind: "media" };
	const image = schema.display?.image;
	const template = image === undefined ? image : parseDisplayTemplate(image);
	if (image === undefined || !template) return null;
	const origin = getTemplateOrigin(template);
	return origin === undefined
		? { kind: "field", field: image, origins }
		: { kind: "template", template, origin };
}

export function describeImage(
	schema: SchemaDefinition,
	access: SchemaAccess,
	media: MediaFiles,
	origins: readonly string[],
): PanelImage | null {
	const name = schema.display?.image;
	const field = name === undefined ? undefined : schema.fields[name];
	if (name === undefined || field?.type !== "relation") {
		return describeOwnImage(schema, media, origins);
	}
	const target = access.find(field.model);
	const image = target ? describeOwnImage(target, media, origins) : null;
	return image && { kind: "relation", field: name, image };
}
