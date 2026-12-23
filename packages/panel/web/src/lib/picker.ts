/** Search for records that can be linked by a relation */

import type { DatrixRecord, WhereClause } from "@datrix/core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type {
	PanelField,
	PanelRelation,
	PanelSchema,
} from "../../../src/shared/protocol";
import { datrix } from "./client";
import { recordsKey } from "./records";
import { labelFields, linkOptions } from "./display";
import { textCondition, toWhere } from "./filters";
import { findField, parseId, type Row } from "./schema";

export const PICKER_SIZE = 20;
const MAX_SEARCH_FIELDS = 4;

/** Fields that are searched: those of the label, then other texts */
export function searchFields(target: PanelSchema): readonly PanelField[] {
	const label = labelFields(target);
	const inLabel = label
		.map((name) => findField(target, name))
		.filter((field) => field !== undefined)
		.filter(({ type }) => ["string", "enum", "number"].includes(type));
	const others = target.fields.filter(
		(field) =>
			field.type === "string" &&
			!field.hidden &&
			!field.sensitive &&
			!label.includes(field.name),
	);
	return [
		...inLabel,
		...others.slice(0, Math.max(0, MAX_SEARCH_FIELDS - inLabel.length)),
	];
}

/** Second field of a result, which tells records with the same label apart */
export function detailField(target: PanelSchema): string | undefined {
	const label = labelFields(target);
	return target.media
		? undefined
		: searchFields(target).find((field) => !label.includes(field.name))?.name;
}

/** Files the field accepts: `image/*`, `application/pdf` */
function fileCondition(
	relation: PanelRelation,
	target: PanelSchema,
): WhereClause[] {
	const { allowedTypes, maxSize } = relation.file ?? {};
	const conditions: WhereClause[] = [];
	if (allowedTypes?.length && findField(target, "mimeType")) {
		const types = allowedTypes.filter((type) => !/^\*(\/\*)?$/.test(type));
		if (types.length === allowedTypes.length) {
			conditions.push({
				$or: types.map((type) => ({
					mimeType: type.endsWith("/*")
						? { $startsWith: type.slice(0, -1) }
						: { $eq: type },
				})),
			} as WhereClause);
		}
	}
	if (maxSize !== undefined && findField(target, "size")) {
		conditions.push({ size: { $lte: maxSize } } as WhereClause);
	}
	return conditions;
}

export function pickerWhere(
	relation: PanelRelation,
	target: PanelSchema,
	search: string,
): WhereClause | undefined {
	const conditions = fileCondition(relation, target);
	const text = search.trim();
	if (text !== "") {
		const id = parseId(target, text.replace(/^#/, ""));
		const found = textCondition(target, searchFields(target), text);
		const matches = [
			...(id === undefined ? [] : [{ id: { $eq: id } }]),
			...(found && Array.isArray(found["$or"])
				? found["$or"]
				: found
					? [found]
					: []),
		];
		conditions.push(
			// Nothing to search in and no id either: no record matches
			(matches.length > 0
				? { $or: matches }
				: { id: { $null: true } }) as WhereClause,
		);
	}
	return toWhere(conditions);
}

/** Newest records first. One more than shown, to know that there are others. */
export function pickerQuery(
	relation: PanelRelation,
	target: PanelSchema,
	search: string,
) {
	const where = pickerWhere(relation, target, search);
	const detail = detailField(target);
	const link = linkOptions(target);
	return queryOptions({
		queryKey: [...recordsKey(target.name), "picker", where ?? null],
		queryFn: async (): Promise<Row[]> => [
			...(await datrix.findMany<DatrixRecord>(target.name, {
				...link,
				select: [...new Set([...link.select, ...(detail ? [detail] : [])])],
				...(where && { where }),
				orderBy: [{ field: "id", direction: "desc" }],
				limit: PICKER_SIZE + 1,
			})),
		],
		placeholderData: keepPreviousData,
	});
}
