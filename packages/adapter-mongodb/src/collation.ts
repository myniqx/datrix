/**
 * Collation of the collections Datrix creates
 */

import type { CollationOptions } from "mongodb";
import { throwConnectionError } from "@datrix/core";

/**
 * A collation applies to every comparison, not only to sorting. The ones that
 * take different texts for equal would change `$eq` and `unique`.
 */
export function assertExactCollation(
	collation: CollationOptions | undefined,
): void {
	if (collation === undefined) return;
	const problem = findProblem(collation);
	if (problem) {
		throwConnectionError({
			adapter: "mongodb",
			message: `Invalid collation ${JSON.stringify(collation)}: ${problem}`,
		});
	}
}

function findProblem(collation: CollationOptions): string | undefined {
	if (typeof collation?.locale !== "string" || collation.locale === "") {
		return "'locale' is required, e.g. { locale: \"tr\" }";
	}
	if (collation.strength !== undefined && collation.strength < 3) {
		return "a 'strength' below 3 ignores case or accents, also in filters and unique fields";
	}
	if (collation.numericOrdering) {
		return '\'numericOrdering\' takes "1" and "01" for equal, also in filters and unique fields';
	}
	if (collation.alternate === "shifted") {
		return "'alternate: \"shifted\"' ignores spaces and punctuation, also in filters and unique fields";
	}
	return undefined;
}
