import { ROW_SAMPLE_SIZE, describeRows } from "../migration/data-conflicts";
import { getFieldReference } from "../migration/structure";
import type { PhysicalForeignKey } from "../types/adapter";
import type { ForeignKeyReference } from "../types/core/schema";
import type { DoctorCheck, DoctorIssue } from "./types";

/**
 * RESTRICT and NO ACTION only differ for deferred constraints, and MySQL /
 * MariaDB report one for the other.
 */
function normalizeAction(action: string | undefined): string {
	return action === undefined ? "restrict" : action;
}

function satisfies(
	fk: PhysicalForeignKey,
	reference: ForeignKeyReference,
): boolean {
	return (
		fk.references.table === reference.table &&
		fk.references.column === (reference.column ?? "id") &&
		normalizeAction(fk.references.onDelete) ===
			normalizeAction(reference.onDelete) &&
		normalizeAction(fk.references.onUpdate) ===
			normalizeAction(reference.onUpdate)
	);
}

/**
 * Every reference recorded in `_datrix` must be backed by a FOREIGN KEY
 * constraint with the same target and actions. Where the database has no
 * constraints, only the rows can be wrong.
 *
 * Versions up to 0.3.1 did not create constraints for relations added to
 * existing tables, nor update them when `onDelete` / `onUpdate` changed.
 */
export const foreignKeysCheck: DoctorCheck = {
	id: "foreign-keys",
	title: "Foreign key constraints",

	async detect({ adapter, inspector, tables }) {
		const constraints = inspector?.foreignKeys;
		const issues: DoctorIssue[] = [];

		for (const { name: table, schema, stored, columns } of tables) {
			const physical = await constraints?.list(table);

			for (const [column, field] of Object.entries(stored.fields)) {
				const reference = getFieldReference(field);
				// columns gone from the config are about to be dropped by migrate
				if (!reference || !(column in schema.fields)) continue;
				// reported by the column check
				if (columns && !columns.has(column)) continue;

				const existing = physical?.filter((fk) => fk.column === column);
				if (existing?.length === 1 && satisfies(existing[0]!, reference)) {
					continue;
				}

				const target = `${reference.table}.${reference.column ?? "id"}`;
				const message = !existing
					? `'${column}' → ${target} links to records that do not exist`
					: existing.length === 0
						? `foreign key on '${column}' → ${target} is missing`
						: `foreign key on '${column}' does not match _datrix (${target}, onDelete: ${reference.onDelete ?? "default"})`;
				const base = { check: "foreign-keys", table, message };

				if (!(await adapter.tableExists(reference.table))) {
					issues.push({
						...base,
						details: [`Table '${reference.table}' does not exist.`],
					});
					continue;
				}

				const setForeignKey = () =>
					adapter.alterTable(table, [
						{ type: "setForeignKey", column, references: reference },
					]);
				const orphans = await adapter.findRows!(
					table,
					{ kind: "orphan", column, references: reference },
					ROW_SAMPLE_SIZE,
				);

				if (orphans.count === 0) {
					if (!constraints) continue;
					issues.push({
						...base,
						fixDescription: "create the constraint",
						fix: setForeignKey,
					});
					continue;
				}

				const details = [`${describeRows(orphans)} point at a missing record`];
				if (reference.onDelete === "setNull" && !field.required) {
					issues.push({
						...base,
						details,
						needsNullOrphans: true,
						fixDescription: `set '${column}' to NULL on these rows${constraints ? " and create the constraint" : ""}`,
						fix: () =>
							adapter.alterTable(table, [
								{
									type: "fillForeignKey",
									column,
									references: reference,
									value: null,
									includeEmpty: false,
								},
								{ type: "setForeignKey", column, references: reference },
							]),
					});
				} else {
					issues.push({
						...base,
						details: [
							...details,
							"Correct or delete these rows manually, then run doctor again.",
						],
					});
				}
			}
		}

		return issues;
	},
};
