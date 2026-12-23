import {
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	CircleCheck,
	CircleX,
	RefreshCw,
	TriangleAlert,
	Wrench,
} from "lucide-react";
import * as React from "react";
import type { Diagnosis, PanelIssue } from "../../../src/shared/protocol";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ErrorState } from "../components/error-state";
import { PageHeader } from "../components/page-header";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { callAction } from "../lib/client";
import { cn } from "../lib/cn";
import { canFilterEmpty } from "../lib/filters";
import { schemasQuery } from "../lib/queries";
import { findSchema } from "../lib/schema";
import {
	diagnosisQuery,
	fixSummary,
	messageOf,
	plural,
	refreshStructure,
	repairable,
} from "../lib/structure";

function IssueRow({
	issue,
	onRepair,
}: {
	issue: PanelIssue;
	onRepair: () => void;
}) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = findSchema(schemas, issue.schema ?? "");
	return (
		<li
			data-testid="issue"
			className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-3 text-sm"
		>
			<div className="grid min-w-0 flex-1 basis-64 gap-1">
				<span className="font-medium font-mono text-xs">
					{schema ? (
						<Link
							to="/data/$model"
							params={{ model: schema.name }}
							className="rounded-sm text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
						>
							{issue.table}
						</Link>
					) : (
						issue.table
					)}
				</span>
				<span className="break-words">{issue.message}</span>
				{issue.details.map((detail) => (
					<span key={detail} className="break-words text-muted-foreground">
						{detail}
					</span>
				))}
				{schema &&
					issue.emptyField !== null &&
					canFilterEmpty(schema, issue.emptyField, schemas) && (
						<Link
							to="/data/$model"
							params={{ model: schema.name }}
							search={{ filter: [[issue.emptyField, "null"]] }}
							className="justify-self-start rounded-sm text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
						>
							Show these records
						</Link>
					)}
				{issue.fix !== null && (
					<span className="break-words text-muted-foreground">
						Repair: {issue.fix}
					</span>
				)}
			</div>
			{issue.fix === null ? (
				<Badge variant="warning">Needs manual work</Badge>
			) : (
				<Button variant="outline" size="sm" onClick={onRepair}>
					Repair
				</Button>
			)}
		</li>
	);
}

function Checks({
	diagnosis,
	onRepair,
}: {
	diagnosis: Diagnosis;
	onRepair: (issues: readonly PanelIssue[]) => void;
}) {
	return (
		<Card className="gap-0 divide-y py-0">
			{diagnosis.checks.map(({ id, title, issues }) => (
				<section key={id} aria-label={title} data-testid={`check-${id}`}>
					<h2 className="flex items-center gap-2.5 px-5 py-3 text-sm">
						{issues.length === 0 ? (
							<CircleCheck className="size-4 shrink-0 text-success" />
						) : (
							<CircleX className="size-4 shrink-0 text-destructive" />
						)}
						<span className="font-medium">{title}</span>
						<span className="ml-auto text-muted-foreground text-xs">
							{issues.length === 0
								? "no problems"
								: plural(issues.length, "problem")}
						</span>
					</h2>
					{issues.length > 0 && (
						<ul className="divide-y border-t bg-muted/30">
							{issues.map((issue) => (
								<IssueRow
									key={issue.key}
									issue={issue}
									onRepair={() => onRepair([issue])}
								/>
							))}
						</ul>
					)}
				</section>
			))}
		</Card>
	);
}

function RepairDialog({
	issues,
	running,
	onConfirm,
	onClose,
}: {
	issues: readonly PanelIssue[];
	running: boolean;
	onConfirm: (issues: readonly PanelIssue[], nullOrphans: boolean) => void;
	onClose: () => void;
}) {
	const [nullOrphans, setNullOrphans] = React.useState(false);
	const id = React.useId();
	const orphans = issues.filter((issue) => issue.needsNullOrphans);
	const selected = repairable(issues, nullOrphans);
	return (
		<ConfirmDialog
			open
			title={`Repair ${plural(issues.length, "problem")}?`}
			note={
				nullOrphans && orphans.length > 0
					? "Removed links cannot be restored."
					: "Records are not changed."
			}
			action={
				selected.length === issues.length
					? "Repair"
					: `Repair ${selected.length}`
			}
			destructive={nullOrphans && orphans.length > 0}
			disabled={selected.length === 0}
			running={running}
			onConfirm={() => onConfirm(selected, nullOrphans)}
			onClose={onClose}
		>
			<ul className="grid max-h-60 gap-1 overflow-y-auto rounded-md border bg-muted/50 px-3 py-2 text-sm">
				{issues.map((issue) => (
					<li
						key={issue.key}
						className={cn(
							"break-words",
							!selected.includes(issue) && "text-muted-foreground line-through",
						)}
					>
						{issue.table}: {issue.fix}
					</li>
				))}
			</ul>
			{orphans.length > 0 && (
				<div className="flex items-start gap-2.5">
					<Checkbox
						id={id}
						className="mt-0.5"
						checked={nullOrphans}
						disabled={running}
						onCheckedChange={(checked) => setNullOrphans(checked === true)}
					/>
					<Label htmlFor={id} className="leading-snug">
						Remove links that point at missing records (set them to null)
					</Label>
				</div>
			)}
		</ConfirmDialog>
	);
}

interface Result {
	readonly ok: boolean;
	readonly title: string;
	readonly lines: readonly string[];
}

export function DoctorPage() {
	const client = useQueryClient();
	const query = useQuery(diagnosisQuery);
	const [selected, setSelected] = React.useState<readonly PanelIssue[]>();
	const [running, setRunning] = React.useState(false);
	const [result, setResult] = React.useState<Result>();
	const diagnosis = query.isFetchedAfterMount ? query.data : undefined;
	const fixable = repairable(
		diagnosis?.checks.flatMap((check) => check.issues) ?? [],
		true,
	);

	const repair = async (
		issues: readonly PanelIssue[],
		nullOrphans: boolean,
	) => {
		if (!diagnosis) return;
		setRunning(true);
		setResult(undefined);
		try {
			const outcomes = await callAction(
				"doctor.fix",
				diagnosis.id,
				issues.map((issue) => issue.key),
				{ nullOrphans },
			);
			setResult({
				ok: outcomes.every(({ status }) => status === "fixed"),
				title: fixSummary(outcomes),
				lines: outcomes.flatMap(({ key, status, reason }) => {
					const issue = issues.find((item) => item.key === key);
					return status === "fixed" || !issue
						? []
						: [`${issue.table}: ${issue.message} (${reason ?? status})`];
				}),
			});
		} catch (error) {
			setResult({
				ok: false,
				title: "The repair did not run",
				lines: [messageOf(error)],
			});
		} finally {
			setRunning(false);
			setSelected(undefined);
			void query.refetch();
			await refreshStructure(client);
		}
	};

	return (
		<>
			<PageHeader
				title="Doctor"
				description="Compares the real structure of the database with what Datrix recorded about it."
				actions={
					<>
						<Button
							variant="outline"
							size="sm"
							disabled={query.isFetching}
							onClick={() => {
								setResult(undefined);
								void query.refetch();
							}}
						>
							<RefreshCw className={cn(query.isFetching && "animate-spin")} />
							Check again
						</Button>
						{fixable.length > 0 && (
							<Button
								size="sm"
								disabled={query.isFetching}
								onClick={() => setSelected(fixable)}
							>
								<Wrench />
								Repair {plural(fixable.length, "problem")}
							</Button>
						)}
					</>
				}
			/>
			<div className="grid grid-cols-[minmax(0,1fr)] gap-6">
				{result && (
					<Alert
						data-testid="repair-result"
						variant={result.ok ? "success" : "destructive"}
					>
						{result.ok ? <CircleCheck /> : <TriangleAlert />}
						<AlertTitle>{result.title}</AlertTitle>
						{result.lines.map((line) => (
							<AlertDescription key={line} className="break-words">
								{line}
							</AlertDescription>
						))}
					</Alert>
				)}
				{query.isError ? (
					<ErrorState
						error={query.error}
						onRetry={() => void query.refetch()}
					/>
				) : diagnosis ? (
					<Checks diagnosis={diagnosis} onRepair={setSelected} />
				) : (
					<Skeleton className="h-48 w-full" />
				)}
			</div>
			{selected && (
				<RepairDialog
					issues={selected}
					running={running}
					onConfirm={(issues, nullOrphans) => void repair(issues, nullOrphans)}
					onClose={() => setSelected(undefined)}
				/>
			)}
		</>
	);
}
