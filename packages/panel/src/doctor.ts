/** The doctor of core, for the browser */

import { randomUUID } from "node:crypto";
import {
	type Datrix,
	diagnose,
	type DoctorIssue,
	fixIssues,
} from "@datrix/core";
import { PanelError, redact } from "./errors";
import type { Jobs } from "./jobs";
import { schemaOfTable } from "./schemas";
import type { Diagnosis, FixOutcome, PanelIssue } from "./shared/protocol";

const issueKey = (issue: DoctorIssue): string =>
	JSON.stringify([
		issue.check,
		issue.table,
		issue.message,
		issue.fixDescription ?? null,
	]);

const outdated = (): PanelError =>
	new PanelError(
		"The database has changed since these problems were listed. Nothing was repaired, check again.",
		"PANEL_OUTDATED",
	);

export class Doctor {
	private current: string | undefined;

	constructor(
		private readonly datrix: Datrix,
		private readonly jobs: Jobs,
		private readonly secrets: readonly string[],
	) {}

	diagnose(): Promise<Diagnosis> {
		return this.jobs.read(async () => {
			const results = await diagnose(this.datrix);
			this.current = randomUUID();
			return {
				id: this.current,
				checks: results.map(({ id, title, issues }) => ({
					id,
					title,
					issues: issues.map((issue) => this.describe(issue)),
				})),
			};
		});
	}

	async fix(
		id: unknown,
		keys: unknown,
		options: unknown,
	): Promise<readonly FixOutcome[]> {
		if (!Array.isArray(keys) || keys.length === 0) {
			throw new PanelError("No problems selected", "PANEL_INVALID_REQUEST");
		}
		const nullOrphans =
			(options as { nullOrphans?: unknown } | undefined)?.nullOrphans === true;
		if (id === undefined || id !== this.current) throw outdated();
		// From here on nobody else can repair the same problems
		this.current = undefined;

		return this.jobs.change(async () => {
			// The database may have been changed from outside
			const issues = new Map(
				(await diagnose(this.datrix))
					.flatMap((result) => result.issues)
					.map((issue) => [issueKey(issue), issue]),
			);
			const selected = [...new Set(keys)].map((key) => {
				const issue = issues.get(key as string);
				if (!issue) throw outdated();
				return issue;
			});
			const outcomes = await fixIssues(selected, { nullOrphans });
			return outcomes.map(({ issue, status, reason }) => ({
				key: issueKey(issue),
				status,
				reason: redact(reason ?? null, this.secrets) as string | null,
			}));
		});
	}

	private describe(issue: DoctorIssue): PanelIssue {
		return {
			key: issueKey(issue),
			table: issue.table,
			schema: schemaOfTable(this.datrix, issue.table)?.name ?? null,
			message: issue.message,
			details: issue.details ?? [],
			emptyField: issue.emptyField ?? null,
			fix: issue.fix ? (issue.fixDescription ?? "repair it") : null,
			needsNullOrphans: issue.needsNullOrphans ?? false,
		};
	}
}
