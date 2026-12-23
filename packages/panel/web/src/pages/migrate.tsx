import {
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, RefreshCw, TriangleAlert } from "lucide-react";
import * as React from "react";
import type {
	MigrationOutcome,
	MigrationPlanView,
} from "../../../src/shared/protocol";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ErrorState } from "../components/error-state";
import { ChangeList } from "../components/migrate/change-list";
import { Outcome } from "../components/migrate/outcome";
import { QuestionCard } from "../components/migrate/question-card";
import { PageHeader } from "../components/page-header";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "../components/ui/card";
import { EmptyState } from "../components/ui/empty-state";
import { Skeleton } from "../components/ui/skeleton";
import { callAction, DatrixRpcError } from "../lib/client";
import { cn } from "../lib/cn";
import { schemasQuery } from "../lib/queries";
import { findSchema } from "../lib/schema";
import {
	dataEffect,
	isOutdatedPlan,
	messageOf,
	planQuery,
	plural,
	refreshStructure,
	withAnswer,
} from "../lib/structure";

const command = (text: string) => (
	<code className="font-mono text-[13px] text-foreground">{text}</code>
);

function IdTypeChange({
	change,
	onConvert,
}: {
	change: NonNullable<MigrationPlanView["idTypeChange"]>;
	onConvert: () => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					The id type changes from {change.from} to {change.to}
				</CardTitle>
				<CardDescription>
					Every id and every link between records is rewritten.
				</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-4 text-sm">
				<ul className="grid list-disc gap-1.5 pl-5">
					<li>
						All tables of Datrix are deleted and created again from a backup.
						Nobody should use the database meanwhile.
					</li>
					<li>
						The backup and a file with the old and new ids are written to the
						directory the panel was started in.
					</li>
					<li>
						Ids stored outside Datrix (JSON fields, other systems, links) are
						not updated.
					</li>
				</ul>
				{change.convertible ? (
					<div>
						<Button variant="destructive" onClick={onConvert}>
							Convert all ids
						</Button>
					</div>
				) : (
					<p>
						This can only be done in the terminal: stop the panel and run{" "}
						{command("datrix migrate")}.
					</p>
				)}
			</CardContent>
		</Card>
	);
}

/** Nothing to migrate only means that the config matches Datrix's records */
function UnenforcedUnique({
	columns: found,
}: {
	columns: NonNullable<MigrationPlanView["unenforcedUnique"]>;
}) {
	if (found.length === 0) return null;
	const lists = [
		[
			"The database accepts duplicates in columns that have to be unique",
			found.filter(({ refusesEmpty }) => !refusesEmpty),
		],
		[
			"The database accepts only one row without a value in unique columns",
			found.filter(({ refusesEmpty }) => refusesEmpty),
		],
	] as const;
	return lists.map(
		([title, items]) =>
			items.length > 0 && (
				<DoctorAlert
					key={title}
					title={title}
					items={items.map(
						({ table, columns }) => `${table}: ${columns.join(" + ")}`,
					)}
					testId="unenforced-unique"
				/>
			),
	);
}

function OutdatedText({ tables }: { tables: readonly string[] }) {
	if (tables.length === 0) return null;
	return (
		<DoctorAlert
			title="Filters and unique fields ignore case and accents in tables from an older version"
			items={tables}
			testId="outdated-text"
		/>
	);
}

function OutdatedIndexes({
	indexes,
}: {
	indexes: NonNullable<MigrationPlanView["outdatedIndexes"]>;
}) {
	if (indexes.length === 0) return null;
	return (
		<DoctorAlert
			title="Indexes from an older version do not help with sorting"
			items={indexes.map(({ table, name }) => `${table}: ${name}`)}
			testId="outdated-indexes"
		/>
	);
}

function DoctorAlert({
	title,
	items,
	testId,
}: {
	title: string;
	items: readonly string[];
	testId: string;
}) {
	return (
		<Alert variant="warning" data-testid={testId}>
			<TriangleAlert />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription>
				<ul className="my-1.5 grid gap-0.5 font-mono text-[13px]">
					{items.map((item) => (
						<li key={item} className="break-words">
							{item}
						</li>
					))}
				</ul>
				<Link to="/doctor" className="font-medium underline">
					Open the doctor
				</Link>{" "}
				to check and repair this.
			</AlertDescription>
		</Alert>
	);
}

function Plan({
	plan,
	onPlan,
	onOutcome,
	onOutdated,
}: {
	plan: MigrationPlanView;
	onPlan: (plan: MigrationPlanView) => void;
	onOutcome: (outcome: MigrationOutcome) => void;
	/** The plan cannot be used any more, for this reason */
	onOutdated: (reason: string) => void;
}) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const client = useQueryClient();
	/** Shown as selected until the server has checked it */
	const [answering, setAnswering] = React.useState<{
		id: string;
		value: string;
	}>();
	const [answerError, setAnswerError] = React.useState<{
		id: string;
		text: string;
	}>();
	const [confirming, setConfirming] = React.useState(false);
	const [running, setRunning] = React.useState(false);
	const { questions, changes, idTypeChange } = plan;

	const answer = async (id: string, value: string) => {
		setAnswering({ id, value });
		setAnswerError(undefined);
		try {
			onPlan(
				await callAction(
					"migrate.resolve",
					plan.id,
					withAnswer(plan, id, value),
				),
			);
		} catch (error) {
			if (isOutdatedPlan(error)) onOutdated(messageOf(error));
			else setAnswerError({ id, text: messageOf(error) });
		} finally {
			setAnswering(undefined);
		}
	};

	const apply = async () => {
		setRunning(true);
		try {
			onOutcome(await callAction("migrate.apply", plan.id));
		} catch (error) {
			// Whatever happened, this plan is used up
			onOutdated(messageOf(error));
		} finally {
			setRunning(false);
			setConfirming(false);
			await refreshStructure(client);
		}
	};

	const open = questions.filter((question) => question.answer === null);
	const risky = (changes ?? []).filter((change) => change.destructive);
	const count = changes?.length ?? 0;
	return (
		<>
			{idTypeChange && (
				<IdTypeChange
					change={idTypeChange}
					onConvert={() => setConfirming(true)}
				/>
			)}
			{questions.length > 0 && (
				<section
					aria-label="Questions"
					className="grid grid-cols-[minmax(0,1fr)] gap-3"
				>
					<div className="grid gap-1">
						<h2 className="font-semibold text-[15px]">Questions</h2>
						<p className="text-muted-foreground text-sm">
							Datrix cannot decide these on its own.
						</p>
					</div>
					{questions.map((question) => (
						<QuestionCard
							key={question.id}
							question={question}
							schemas={schemas}
							outdated={plan.outdated}
							disabled={answering !== undefined}
							selected={
								answering?.id === question.id
									? answering.value
									: question.answer
							}
							error={
								answerError?.id === question.id ? answerError.text : undefined
							}
							onAnswer={(value) => void answer(question.id, value)}
						/>
					))}
				</section>
			)}
			{!idTypeChange && (
				<Card className="gap-4 pb-0">
					<CardHeader>
						<CardTitle>Changes</CardTitle>
						<CardDescription>
							{changes === null
								? "Answer the questions to see what will be done."
								: `${plural(count, "change")}, ${
										risky.length === 0
											? "none of them touches existing data."
											: `${risky.length} of them ${risky.length === 1 ? "deletes or changes" : "delete or change"} existing data.`
									}`}
						</CardDescription>
					</CardHeader>
					{changes && changes.length > 0 ? (
						<ChangeList changes={changes} />
					) : (
						<div />
					)}
				</Card>
			)}
			{!idTypeChange && (
				<div className="sticky bottom-0 z-20 -mx-4 flex items-center justify-end gap-3 border-t bg-background/90 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
					<span
						role="status"
						className="mr-auto min-w-0 text-muted-foreground text-xs"
					>
						{open.length > 0 && `${plural(open.length, "question")} open`}
					</span>
					<Button
						size="sm"
						variant={risky.length > 0 ? "destructive" : "primary"}
						disabled={!plan.ready || answering !== undefined}
						onClick={() => setConfirming(true)}
					>
						{changes === null
							? "Apply changes"
							: count === 0
								? "Record changes"
								: `Apply ${plural(count, "change")}`}
					</Button>
				</div>
			)}
			<ConfirmDialog
				open={confirming}
				title={
					idTypeChange
						? "Convert all ids?"
						: `Apply ${count === 0 ? "the changes" : plural(count, "change")}?`
				}
				note={
					idTypeChange || risky.length > 0
						? "This cannot be undone."
						: "Existing data is kept."
				}
				action={idTypeChange ? "Convert all ids" : "Apply"}
				destructive={idTypeChange !== null || risky.length > 0}
				running={running}
				onConfirm={() => void apply()}
				onClose={() => setConfirming(false)}
			>
				{risky.length > 0 && (
					<ul
						data-testid="confirm-destructive"
						className="grid gap-1 rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-sm"
					>
						{risky.map((change, index) => (
							<li key={index} className="break-words">
								{change.text}
								<span className="text-muted-foreground">
									{" "}
									{!change.text.includes(change.table ?? "") &&
										`in ${change.table} `}
									({dataEffect(change)?.toLowerCase()})
								</span>
							</li>
						))}
					</ul>
				)}
			</ConfirmDialog>
		</>
	);
}

export function MigratePage({
	created: createdName,
}: {
	/** Name of a schema that was just created */
	created: string | undefined;
}) {
	const client = useQueryClient();
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const created =
		createdName === undefined ? undefined : findSchema(schemas, createdName);
	const query = useQuery(planQuery);
	const [outcome, setOutcome] = React.useState<MigrationOutcome>();
	const [notice, setNotice] = React.useState<string>();
	/** Plan that was applied or refused, it is not shown again */
	const [usedPlan, setUsedPlan] = React.useState<string>();
	const plan =
		query.isFetchedAfterMount && query.data?.id !== usedPlan
			? query.data
			: undefined;

	const reload = () => {
		setOutcome(undefined);
		void query.refetch();
		void refreshStructure(client);
	};

	let content: React.ReactNode;
	if (outcome) {
		content = <Outcome outcome={outcome} />;
	} else if (query.isError) {
		content =
			query.error instanceof DatrixRpcError && query.error.status !== 401 ? (
				<Alert variant="destructive">
					<TriangleAlert />
					<AlertDescription className="whitespace-pre-wrap break-words">
						{query.error.message}
					</AlertDescription>
				</Alert>
			) : (
				<ErrorState error={query.error} onRetry={reload} />
			);
	} else if (!plan) {
		content = <Skeleton className="h-64 w-full" />;
	} else if (!plan.pending) {
		content = (
			<>
				<UnenforcedUnique columns={plan.unenforcedUnique ?? []} />
				<OutdatedText tables={plan.outdatedText ?? []} />
				<OutdatedIndexes indexes={plan.outdatedIndexes ?? []} />
				<Card>
					<EmptyState
						data-testid="up-to-date"
						icon={<CircleCheck />}
						title="Nothing to migrate"
						description="The config is read when the panel starts. After changing a schema, restart the panel to see it here."
					/>
				</Card>
			</>
		);
	} else {
		content = (
			<Plan
				plan={plan}
				onPlan={(next) => {
					setNotice(undefined);
					client.setQueryData(planQuery.queryKey, next);
				}}
				onOutcome={(result) => {
					setUsedPlan(plan.id);
					setNotice(undefined);
					setOutcome(result);
				}}
				onOutdated={(reason) => {
					setUsedPlan(plan.id);
					setNotice(reason);
					void query.refetch();
				}}
			/>
		);
	}

	return (
		<>
			<PageHeader
				title="Migrate"
				description="Brings the tables of the database in line with the schemas of the config."
				actions={
					<Button
						variant="outline"
						size="sm"
						disabled={query.isFetching}
						onClick={() => {
							setNotice(undefined);
							reload();
						}}
					>
						<RefreshCw className={cn(query.isFetching && "animate-spin")} />
						Check again
					</Button>
				}
			/>
			<div className="grid grid-cols-[minmax(0,1fr)] gap-6">
				{created && (
					<Alert variant="success" data-testid="created">
						<CircleCheck />
						<AlertTitle>The schema {created.name} is in your config</AlertTitle>
						<AlertDescription>
							{plan?.pending &&
								!outcome &&
								"Check and apply the changes below to create its table. "}
							If your application is running, restart it: it still uses the old
							config.
						</AlertDescription>
					</Alert>
				)}
				{notice !== undefined && (
					<Alert variant="warning" data-testid="notice">
						<TriangleAlert />
						<AlertDescription className="whitespace-pre-wrap break-words">
							{notice}
						</AlertDescription>
					</Alert>
				)}
				{content}
			</div>
		</>
	);
}
