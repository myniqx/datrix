import type { DoctorCheck } from "./types";

/**
 * Text has to be compared the same way in all tables.
 *
 * Versions up to 0.3.2 created tables on MySQL / MariaDB that take "Ann",
 * "ann" and "\u00c4nn" for equal, in filters and for `unique`.
 */
export const textComparisonCheck: DoctorCheck = {
	id: "text-comparison",
	title: "Text comparison",

	async detect({ inspector }) {
		const outdated = (await inspector?.textComparison?.findOutdated()) ?? [];
		return outdated.map(({ tables, from, to, blockedBy }) => {
			const table = tables[0]!;
			const base = {
				check: "text-comparison",
				table,
				message: `filters and unique fields ignore case and accents (${from})`,
			};
			const linked =
				tables.length > 1
					? [`Linked by foreign keys: ${tables.join(", ")}`]
					: [];
			if (blockedBy.length > 0) {
				return {
					...base,
					details: [
						...linked,
						`Datrix does not manage ${blockedBy.join(", ")}. Convert these tables to ${to} manually, all at once.`,
					],
				};
			}
			return {
				...base,
				details: [
					...linked,
					"Large tables take time, and writing to them has to wait. Stop the application and make a backup before.",
				],
				fixDescription: `convert ${tables.length > 1 ? `these ${tables.length} tables` : "the table"} to ${to}`,
				fix: () => inspector!.textComparison!.convert(table),
			};
		});
	},
};
