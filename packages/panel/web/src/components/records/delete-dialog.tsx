import type { DatrixId, WhereClause } from "@datrix/core";
import {
	useQueries,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../../src/shared/protocol";
import { datrix } from "../../lib/client";
import {
	deleteEffects,
	describeEffect,
	effectCountQuery,
} from "../../lib/delete";
import { formatCount } from "../../lib/format";
import { infoQuery } from "../../lib/queries";
import { refreshRecords } from "../../lib/records";
import { recordId, recordLabel, type Row } from "../../lib/schema";
import { explainWriteError } from "../../lib/structure";
import { fileName } from "../fields/parts";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

const MAX_NAMES = 5;

function Effects({
	schema,
	schemas,
	rows,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	rows: readonly Row[];
}) {
	const ids = rows.map(recordId).filter((id) => id !== undefined);
	const effects = deleteEffects(schema, schemas);
	const counts = useQueries({
		queries: effects.map((effect) => ({
			...effectCountQuery(effect, ids),
			// Another table may have changed since
			staleTime: 0,
		})),
	});
	const shown = effects
		.map((effect, index) => ({ effect, count: counts[index]?.data }))
		.filter(({ count }) => count !== 0);
	if (shown.length === 0) return null;
	return (
		<div className="grid gap-2 text-sm">
			<p className="font-medium">Effects on other records</p>
			<ul
				data-testid="delete-effects"
				className="grid list-disc gap-1 pl-5 text-muted-foreground"
			>
				{shown.map(({ effect, count }) => (
					<li key={`${effect.schema}.${effect.column}`} className="break-words">
						{describeEffect(effect, count)}.
					</li>
				))}
			</ul>
		</div>
	);
}

function DeleteQuestion({
	schema,
	schemas,
	rows,
	onClose,
	onDeleted,
}: Omit<DeleteDialogProps, "open" | "onOpenChange"> & {
	onClose: () => void;
}) {
	const { data: info } = useSuspenseQuery(infoQuery);
	const client = useQueryClient();
	const [deleting, setDeleting] = React.useState(false);
	const [error, setError] = React.useState<string>();
	const one = rows.length === 1;
	const what = one
		? `${schema.name} record`
		: `${formatCount(rows.length)} ${schema.name} records`;

	const run = async () => {
		setDeleting(true);
		setError(undefined);
		const ids = rows
			.map(recordId)
			.filter((id) => id !== undefined) as DatrixId[];
		const [first] = ids;
		try {
			if (one && first !== undefined) await datrix.delete(schema.name, first);
			else {
				await datrix.deleteMany(schema.name, {
					id: { $in: ids },
				} as WhereClause);
			}
		} catch (reason) {
			const { form } = await explainWriteError(client, reason, schema, []);
			setError(form.join("\n"));
			setDeleting(false);
			return;
		}
		onClose();
		// First, because the record that is shown cannot be loaded again
		await onDeleted();
		await refreshRecords(client);
	};

	return (
		<AlertDialogContent
			onEscapeKeyDown={(event) => {
				if (deleting) event.preventDefault();
			}}
		>
			<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
				<AlertDialogTitle>Delete {what}?</AlertDialogTitle>
				<ul className="grid gap-0.5 rounded-md border bg-muted/50 px-3 py-2 text-sm">
					{rows.slice(0, MAX_NAMES).map((row) => (
						<li key={String(row["id"])} className="flex min-w-0 gap-2">
							<span className="truncate">
								{schema.media ? fileName(row) : recordLabel(schema, row)}
							</span>
							<span className="shrink-0 font-mono text-muted-foreground text-xs leading-5">
								{typeof row["id"] === "string"
									? `…${row["id"].slice(-8)}`
									: `#${String(row["id"])}`}
							</span>
						</li>
					))}
					{rows.length > MAX_NAMES && (
						<li className="text-muted-foreground">
							and {formatCount(rows.length - MAX_NAMES)} more
						</li>
					)}
				</ul>
				<AlertDialogDescription className="break-words text-sm">
					From{" "}
					<strong className="font-semibold" data-testid="delete-database">
						{info.database ?? "the connected database"}
					</strong>{" "}
					({[info.adapter, info.host].filter(Boolean).join(", ")}). This cannot
					be undone.
				</AlertDialogDescription>
				<Effects schema={schema} schemas={schemas} rows={rows} />
			</div>
			{error !== undefined && (
				<Alert variant="destructive">
					<TriangleAlert />
					<AlertTitle>Nothing was deleted</AlertTitle>
					<AlertDescription className="whitespace-pre-wrap break-words">
						{error}
					</AlertDescription>
				</Alert>
			)}
			<AlertDialogFooter>
				<AlertDialogCancel asChild>
					<Button variant="outline" disabled={deleting}>
						Cancel
					</Button>
				</AlertDialogCancel>
				<Button
					variant="destructive"
					loading={deleting}
					onClick={() => void run()}
				>
					Delete {what}
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	);
}

interface DeleteDialogProps {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	rows: readonly Row[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void | Promise<void>;
}

/** Asks before deleting: which records, from where, with what effects */
export function DeleteDialog({
	open,
	onOpenChange,
	...props
}: DeleteDialogProps) {
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			{open && (
				<DeleteQuestion {...props} onClose={() => onOpenChange(false)} />
			)}
		</AlertDialog>
	);
}
