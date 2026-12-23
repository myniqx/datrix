import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { DatabaseZap, TriangleAlert } from "lucide-react";
import type { PanelSchema } from "../../../src/shared/protocol";
import {
	explainsErrors,
	isDatabaseError,
	MISMATCH_TEXT,
	MISMATCH_TITLE,
	statusQuery,
} from "../lib/structure";
import { ErrorState } from "./error-state";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import { Spinner } from "./ui/spinner";

export function MigrateButton() {
	return (
		<Button size="sm" asChild>
			<Link to="/migrate">Open Migrate</Link>
		</Button>
	);
}

function MismatchState() {
	return (
		<EmptyState
			data-testid="mismatch"
			icon={<DatabaseZap />}
			title={MISMATCH_TITLE}
			description="Tables or columns this page needs are missing. Migrate the database to create them."
			action={<MigrateButton />}
		/>
	);
}

/** Whether a pending migration explains the error; undefined while unknown */
function useMismatch(error: unknown): boolean | undefined {
	const relevant = isDatabaseError(error);
	const status = useQuery({
		...statusQuery,
		enabled: relevant,
		refetchOnMount: "always",
	});
	if (!relevant) return false;
	if (status.isFetching) return undefined;
	return explainsErrors(status.data, status.error);
}

/** An error of a data page. Refers to the migration if that is the reason. */
export function DataError({
	error,
	onRetry,
}: {
	error: unknown;
	onRetry: () => void;
}) {
	const mismatch = useMismatch(error);
	if (mismatch === undefined) {
		return (
			<div className="grid place-items-center py-16">
				<Spinner className="size-5 text-muted-foreground" />
			</div>
		);
	}
	return mismatch ? (
		<MismatchState />
	) : (
		<ErrorState error={error} onRetry={onRetry} />
	);
}

/** The same in one line */
export function DataErrorText({ error }: { error: Error }) {
	const mismatch = useMismatch(error);
	return mismatch === undefined
		? null
		: mismatch
			? MISMATCH_TEXT
			: error.message;
}

/** Shows `children` only when all columns of the table exist */
export function RequireStructure({
	schema,
	children,
}: {
	schema: PanelSchema;
	children: React.ReactNode;
}) {
	const { data } = useQuery(statusQuery);
	return data?.outdated.includes(schema.name) ? <MismatchState /> : children;
}

/** Notice above data that can be shown although something is missing */
export function PendingNotice({ schema }: { schema: PanelSchema }) {
	const { data } = useQuery(statusQuery);
	if (!data?.outdated.includes(schema.name)) return null;
	return (
		<Alert variant="warning">
			<TriangleAlert />
			<AlertTitle>{MISMATCH_TITLE}</AlertTitle>
			<AlertDescription>
				Parts of this table are missing.{" "}
				<Link to="/migrate" className="font-medium underline">
					Open Migrate
				</Link>
			</AlertDescription>
		</Alert>
	);
}
