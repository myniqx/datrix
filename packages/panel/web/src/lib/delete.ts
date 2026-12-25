/** What deleting records does to the records that refer to them */

import type { DatrixId } from "@datrix/core";
import { queryOptions } from "@tanstack/react-query";
import type { PanelReference, PanelSchema } from "../../../src/shared/protocol";
import { callAction } from "./client";
import { formatCount } from "./format";
import { recordsKey } from "./records";
import { findField, findSchema, type RecordId } from "./schema";

export interface DeleteEffect extends PanelReference {
	/** Rows of a junction table: only the link goes away */
	readonly links: boolean;
	/** false: filtering by the column is refused */
	readonly countable: boolean;
}

const SEVERITY = [null, "restrict", "cascade", "setNull"] as const;

/** Worst first */
export function deleteEffects(
	schema: PanelSchema,
	schemas: readonly PanelSchema[],
): readonly DeleteEffect[] {
	return schema.referencedBy
		.map((reference) => {
			const source = findSchema(schemas, reference.schema);
			return {
				...reference,
				links: source?.source === "junction",
				countable:
					(source && findField(source, reference.column)?.sensitive) === false,
			};
		})
		.sort(
			(a, b) =>
				Number(a.links) - Number(b.links) ||
				SEVERITY.indexOf(a.onDelete) - SEVERITY.indexOf(b.onDelete),
		);
}

/** Records that refer to one of `ids` */
export function effectCountQuery(
	effect: DeleteEffect,
	ids: readonly RecordId[],
) {
	const { schema, column } = effect;
	return queryOptions({
		queryKey: [...recordsKey(schema), "references", column, ids],
		queryFn: () =>
			callAction("records.countReferences", schema, column, [
				...ids,
			] as DatrixId[]),
		enabled: effect.countable,
	});
}

/** `count` is undefined while it is unknown */
export function describeEffect(
	effect: DeleteEffect,
	count: number | undefined,
): string {
	const { schema, column, onDelete } = effect;
	const one = count === 1;
	const amount =
		count === undefined
			? `Every ${schema} record that refers`
			: `${formatCount(count)} ${schema} ${one ? "record that refers" : "records that refer"}`;
	if (effect.links) {
		return count === undefined
			? `Links in ${schema} are removed`
			: `${formatCount(count)} ${one ? "link" : "links"} in ${schema} ${one ? "is" : "are"} removed`;
	}
	const single = one || count === undefined;
	switch (onDelete) {
		case "cascade":
			return `${amount} to this through ${column} ${single ? "is" : "are"} deleted too, with everything that depends on ${single ? "it" : "them"}`;
		case "setNull":
			return `${amount} to this through ${column} ${single ? "stays and loses its link" : "stay and lose their link"}`;
		case "restrict":
			return `${amount} to this through ${column} ${single ? "prevents" : "prevent"} the deletion`;
		case null:
			return `${amount} to this through ${column} may prevent the deletion, the database decides`;
	}
}
