/** Queries and wording for the migrate and doctor pages */

import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
	FixOutcome,
	MigrationOutcome,
	MigrationPlanView,
	MigrationStatus,
	PanelChange,
	PanelIssue,
	PanelSchema,
} from "../../../src/shared/protocol";
import { callAction, ConnectionError, DatrixRpcError } from "./client";
import { formatCount } from "./format";
import { type FormErrors, toFormErrors } from "./form-errors";
import { refreshRecords } from "./records";

/** Loaded after the page: comparing the structure takes a while */
export const statusQuery = queryOptions({
	queryKey: ["structure", "status"],
	queryFn: () => callAction("migrate.status"),
	staleTime: 5_000,
});

/** Always new: the server accepts the latest plan only */
export const planQuery = queryOptions({
	queryKey: ["structure", "plan"],
	queryFn: () => callAction("migrate.plan"),
	staleTime: Infinity,
	gcTime: 0,
	refetchOnMount: "always",
});

export const diagnosisQuery = queryOptions({
	queryKey: ["structure", "diagnosis"],
	queryFn: () => callAction("doctor.diagnose"),
	staleTime: Infinity,
	gcTime: 0,
	refetchOnMount: "always",
});

/** After the structure of the database was changed */
export async function refreshStructure(client: QueryClient): Promise<void> {
	await Promise.all([
		refreshRecords(client),
		client.invalidateQueries({ queryKey: statusQuery.queryKey }),
	]);
}

export const MISMATCH_TITLE = "The database does not match the config yet";
export const MISMATCH_TEXT = `${MISMATCH_TITLE}: tables or columns are missing. Open Migrate in the menu to create them.`;

/** The database refused something. Refusals of the panel are clear already. */
export function isDatabaseError(error: unknown): boolean {
	return (
		error instanceof DatrixRpcError &&
		!error.code.startsWith("PANEL_") &&
		!Array.isArray(error.details["errors"])
	);
}

/** Tables or columns are missing, or cannot even be compared */
export function explainsErrors(
	status: MigrationStatus | undefined,
	error: unknown,
): boolean {
	return status ? status.outdated.length > 0 : error instanceof DatrixRpcError;
}

/** `toFormErrors`, unless a pending migration is the likely reason */
export async function explainWriteError(
	client: QueryClient,
	error: unknown,
	...rest: [PanelSchema, Parameters<typeof toFormErrors>[2]]
): Promise<FormErrors> {
	const errors = toFormErrors(error, ...rest);
	if (!isDatabaseError(error) || Object.keys(errors.fields).length > 0) {
		return errors;
	}
	const mismatch = await client
		.fetchQuery({ ...statusQuery, staleTime: 0 })
		.then(
			(status) => explainsErrors(status, null),
			(reason: unknown) => explainsErrors(undefined, reason),
		);
	return mismatch ? { fields: {}, form: [MISMATCH_TEXT] } : errors;
}

export function messageOf(error: unknown): string {
	if (error instanceof ConnectionError) {
		return `${error.message}. A change that was running may still go on, check again.`;
	}
	return error instanceof Error ? error.message : String(error);
}

export const isOutdatedPlan = (error: unknown): boolean =>
	error instanceof DatrixRpcError && error.code === "PANEL_OUTDATED";

export function plural(count: number, one: string, many = `${one}s`): string {
	return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** Changes by table in the order they first appear, general ones last */
export function groupChanges<T extends PanelChange>(
	changes: readonly T[],
): readonly {
	readonly table: string | null;
	readonly changes: readonly T[];
}[] {
	const groups = new Map<string | null, T[]>();
	for (const change of changes) {
		const group = groups.get(change.table);
		if (group) group.push(change);
		else groups.set(change.table, [change]);
	}
	return [...groups]
		.map(([table, items]) => ({ table, changes: items }))
		.sort((a, b) => Number(a.table === null) - Number(b.table === null));
}

/** What happens to existing data, undefined when nothing does */
export function dataEffect(change: PanelChange): string | undefined {
	if (!change.destructive) return undefined;
	switch (change.type) {
		case "dropTable":
			return change.records === undefined
				? "Deletes data"
				: `Deletes ${plural(change.records, "record")}`;
		case "dropColumn":
			return "Deletes data";
		case "modifyColumn":
			return "May lose data";
		default:
			return "Overwrites data";
	}
}

type Status = MigrationOutcome["changes"][number]["status"];

export const STATUS_LABELS: Readonly<
	Record<
		Status,
		{
			readonly label: string;
			readonly variant: "success" | "destructive" | "warning" | "neutral";
		}
	>
> = {
	completed: { label: "Done", variant: "success" },
	failed: { label: "Failed", variant: "destructive" },
	rolled_back: { label: "Undone", variant: "neutral" },
	uncertain: { label: "May remain", variant: "warning" },
	not_run: { label: "Not run", variant: "neutral" },
};

/** Sentence about the state of the database after a failure */
export function failureSummary({ changes }: MigrationOutcome): string {
	const count = (status: Status) =>
		changes.filter((change) => change.status === status).length;
	const parts = [];
	const done = count("completed");
	const unclear = count("uncertain");
	if (done > 0) {
		parts.push(`${plural(done, "change")} stayed in the database.`);
	}
	if (unclear > 0) {
		parts.push(
			`${plural(unclear, "change")} could not be undone completely and may remain.`,
		);
	}
	if (parts.length === 0) return "Nothing was changed.";
	return `${parts.join(" ")} Check again to see what is left to do.`;
}

/** Datrix's records and the database may differ now */
export const needsDoctor = ({ ok, mismatch, changes }: MigrationOutcome) =>
	!ok && (mismatch || changes.some((change) => change.status === "uncertain"));

/** The answers of a plan with one of them replaced */
export function withAnswer(
	plan: MigrationPlanView,
	questionId: string,
	answer: string,
): Record<string, string> {
	const given = plan.questions.flatMap(({ id, answer }) =>
		answer === null ? [] : [[id, answer] as const],
	);
	return { ...Object.fromEntries(given), [questionId]: answer };
}

/** Id of the record an `assign:<id>` answer names */
export function assignedId(answer: string | null): string | undefined {
	return answer?.startsWith("assign:") ? answer.slice(7) : undefined;
}

/** The value a `value:<value>` answer names */
export function givenValue(answer: string | null): string | undefined {
	return answer?.startsWith("value:") ? answer.slice(6) : undefined;
}

/** Answer for a parsed value: text as it is, everything else as JSON */
export function valueAnswer(value: unknown): string {
	return `value:${
		typeof value === "string"
			? value
			: value instanceof Date
				? value.toISOString()
				: JSON.stringify(value)
	}`;
}

/** Problems a repair would solve */
export function repairable(
	issues: readonly PanelIssue[],
	nullOrphans: boolean,
): readonly PanelIssue[] {
	return issues.filter(
		(issue) => issue.fix !== null && (nullOrphans || !issue.needsNullOrphans),
	);
}

export function fixSummary(outcomes: readonly FixOutcome[]): string {
	const fixed = outcomes.filter(({ status }) => status === "fixed").length;
	const rest = outcomes.length - fixed;
	return rest === 0
		? `${plural(fixed, "problem")} repaired`
		: `${plural(fixed, "problem")} repaired, ${rest} not`;
}
