/**
 * Doctor Command Implementation
 *
 * Compares the real database structure with what `_datrix` recorded.
 * Read-only unless --fix is given.
 */

import { diagnose, fixIssues } from "@datrix/core";
import type { Datrix } from "@datrix/core";
import type { DoctorCommandOptions } from "../types";
import { CLIError } from "../types";
import { logger, green, red, yellow } from "../utils/logger";

/**
 * Run the doctor command.
 *
 * @returns true when no unresolved issue is left
 */
export async function doctorCommand(
	datrix: Datrix,
	options: DoctorCommandOptions,
): Promise<boolean> {
	if (options.nullOrphans && !options.fix) {
		throw new CLIError(
			"--null-orphans only works together with --fix.",
			"MISSING_ARGUMENT",
		);
	}

	logger.log("");
	logger.info("Datrix Doctor");
	logger.log("");

	const results = await diagnose(datrix);
	for (const { title, issues } of results) {
		if (issues.length === 0) {
			logger.log(`${green("✔")} ${title}: no problems`);
			continue;
		}
		logger.log(`${red("✖")} ${title}: ${issues.length} problem(s)`);
		for (const issue of issues) {
			logger.log(`    ${issue.table}: ${issue.message}`);
			for (const detail of issue.details ?? []) {
				logger.log(`      ${detail}`);
			}
			if (issue.fixDescription) {
				logger.log(`      Fix: ${issue.fixDescription}`);
			}
		}
	}
	logger.log("");

	const issues = results.flatMap((r) => r.issues);
	if (issues.length === 0) {
		logger.success("Nothing to fix");
		logger.log("");
		return true;
	}

	if (!options.fix) {
		if (issues.some((i) => i.fix)) {
			logger.info("Run 'datrix doctor --fix' to repair");
		}
		if (issues.some((i) => i.needsNullOrphans)) {
			logger.info(
				"Rows pointing at missing records are only set to NULL with --fix --null-orphans",
			);
		}
		logger.log("");
		return false;
	}

	const outcomes = await fixIssues(issues, {
		nullOrphans: options.nullOrphans ?? false,
	});
	for (const { issue, status, reason } of outcomes) {
		const label = `${issue.table}: ${issue.message}`;
		if (status === "fixed") {
			logger.log(`${green("✔ Fixed")}   ${label}`);
		} else if (status === "skipped") {
			logger.log(`${yellow("- Skipped")} ${label} (${reason})`);
		} else {
			logger.log(`${red("✖ Failed")}  ${label} (${reason})`);
		}
	}
	logger.log("");

	if (
		outcomes.some((o) => o.status === "skipped" && o.issue.needsNullOrphans)
	) {
		logger.info(
			"Add --null-orphans to set the listed foreign keys to NULL, or correct the rows manually",
		);
		logger.log("");
	}

	return outcomes.every((o) => o.status === "fixed");
}
