/**
 * Doctor — finds and repairs mismatches between the database and the
 * structure recorded in `_datrix`.
 *
 * `migrate` only compares the config with `_datrix`, so damage left by an
 * older version (or by manual DDL) is invisible to it.
 */

import { assertMigrationSupport } from "../migration/compatibility";
import type { IDatrix } from "../types/core";
import { DATRIX_META_MODEL } from "../types/core/constants";
import { columnRecordsCheck } from "./column-records";
import { enumValuesCheck } from "./enum-values";
import { foreignKeysCheck } from "./foreign-keys";
import { indexRecordsCheck } from "./index-records";
import { requiredFieldsCheck } from "./required-fields";
import { textComparisonCheck } from "./text-comparison";
import { uniqueFieldsCheck } from "./unique-fields";
import type {
	DoctorCheck,
	DoctorCheckResult,
	DoctorFixOptions,
	DoctorFixResult,
	DoctorIssue,
	DoctorTable,
} from "./types";

export type { UnenforcedUnique } from "./unenforced-unique";
export type {
	DoctorCheckResult,
	DoctorFixOptions,
	DoctorFixResult,
	DoctorIssue,
	OutdatedIndex,
} from "./types";

const DOCTOR_CHECKS: readonly DoctorCheck[] = [
	// First: foreign keys can only be repaired between converted tables
	textComparisonCheck,
	columnRecordsCheck,
	enumValuesCheck,
	indexRecordsCheck,
	uniqueFieldsCheck,
	foreignKeysCheck,
	requiredFieldsCheck,
];

/**
 * Run every check. Read-only.
 */
export async function diagnose(
	datrix: IDatrix,
): Promise<readonly DoctorCheckResult[]> {
	const adapter = datrix.getAdapter();
	assertMigrationSupport(adapter);
	const inspector = adapter.inspector;
	const tables: DoctorTable[] = [];

	if (await adapter.tableExists(DATRIX_META_MODEL)) {
		for (const schema of datrix.getSchemas().getAll()) {
			if (schema.name.startsWith("_datrix")) continue;
			const name = schema.tableName ?? schema.name;
			if (!(await adapter.tableExists(name))) continue;
			const stored = await adapter.getTableSchema(name);
			if (!stored) continue;
			const columns = await inspector?.getColumns?.(name);
			tables.push({
				name,
				schema,
				stored,
				...(columns && { columns: new Set(columns) }),
			});
		}
	}

	const results: DoctorCheckResult[] = [];
	for (const { id, title, detect } of DOCTOR_CHECKS) {
		const issues = await detect({ adapter, inspector, tables });
		results.push({ id, title, issues });
	}
	return results;
}

/**
 * Fix issues reported by `diagnose()`. One failing does not stop the
 * others.
 */
export async function fixIssues(
	issues: readonly DoctorIssue[],
	options: DoctorFixOptions = {},
): Promise<readonly DoctorFixResult[]> {
	const results: DoctorFixResult[] = [];
	for (const issue of issues) {
		if (!issue.fix) {
			results.push({ issue, status: "skipped", reason: "needs manual work" });
			continue;
		}
		if (issue.needsNullOrphans && !options.nullOrphans) {
			results.push({
				issue,
				status: "skipped",
				reason: "orphaned rows would have to be set to NULL",
			});
			continue;
		}
		try {
			await issue.fix();
			results.push({ issue, status: "fixed" });
		} catch (error) {
			results.push({
				issue,
				status: "failed",
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return results;
}
