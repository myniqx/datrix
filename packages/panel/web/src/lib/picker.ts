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
import { findField, linkFields, parseId, type Row } from "./schema";
import { toWhere } from "./filters";

export const PICKER_SIZE = 20;
const MAX_SEARCH_FIELDS = 4;

/** Text fields that are searched, the label first */
export function searchFields(target: PanelSchema): readonly PanelField[] {
	const rank = (field: PanelField) =>
		field.name === (target.media ? "originalName" : target.labelField) ? 0 : 1;
	return target.fields
		.filter(
			(field) =>
				!field.hidden &&
				!field.sensitive &&
				(field.type === "string" ||
					(field.type === "enum" && field.name === target.labelField)),
		)
		.sort((a, b) => rank(a) - rank(b))
		.slice(0, MAX_SEARCH_FIELDS);
}

/** Second field of a result, which tells records with the same label apart */
export function detailField(target: PanelSchema): string | undefined {
	return target.media
		? undefined
		: searchFields(target).find((field) => field.name !== target.labelField)
				?.name;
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
		const matches = [
			...(id === undefined ? [] : [{ id: { $eq: id } }]),
			...searchFields(target).map((field) => ({
				[field.name]: { $icontains: text },
			})),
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
	return queryOptions({
		queryKey: [...recordsKey(target.name), "picker", where ?? null],
		queryFn: async (): Promise<Row[]> => [
			...(await datrix.findMany<DatrixRecord>(target.name, {
				select: [
					...new Set([...linkFields(target), ...(detail ? [detail] : [])]),
				],
				...(where && { where }),
				orderBy: [{ field: "id", direction: "desc" }],
				limit: PICKER_SIZE + 1,
			})),
		],
		placeholderData: keepPreviousData,
	});
}
