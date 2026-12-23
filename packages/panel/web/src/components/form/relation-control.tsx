import { useQuery } from "@tanstack/react-query";
import {
	ChevronLeft,
	ChevronRight,
	ChevronsUpDown,
	Plus,
	Undo2,
	X,
} from "lucide-react";
import * as React from "react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { type Draft, NULL } from "../../lib/form";
import { relatedQuery } from "../../lib/records";
import { type RecordId, recordId, type Row } from "../../lib/schema";
import { DataErrorText } from "../mismatch";
import { PageButton } from "../records/pagination";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { RecordPicker, RecordSummary } from "./record-picker";

const PAGE_SIZE = 10;

/** hasOne and hasMany are stored in the other record, which has one owner */
function moveNote(field: PanelField): string | undefined {
	const kind = field.relation?.kind;
	return kind === "hasOne" || kind === "hasMany"
		? "A record that is linked elsewhere moves here."
		: undefined;
}

const has = (rows: readonly Row[], row: Row) =>
	rows.some((item) => item["id"] === row["id"]);
const without = (rows: readonly Row[], row: Row) =>
	rows.filter((item) => item["id"] !== row["id"]);

/** belongsTo and hasOne */
export function RecordControl({
	field,
	target,
	draft,
	initial,
	placeholder,
	onChange,
	...aria
}: {
	field: PanelField;
	target: PanelSchema;
	draft: Draft;
	initial: Draft;
	placeholder: string;
	onChange: (draft: Draft) => void;
	id: string;
	"aria-invalid"?: boolean | undefined;
	"aria-describedby"?: string | undefined;
	"aria-labelledby": string;
}) {
	const relation = field.relation;
	if (!relation) return null;
	const row = draft.kind === "record" ? draft.row : undefined;
	if (initial.kind === "record" && !relation.unlinkable) {
		return (
			<div className="grid gap-1.5">
				<div className="flex min-h-9 items-center rounded-md border bg-muted px-3 py-1">
					<RecordSummary target={target} row={initial.row} />
				</div>
				<p className="text-muted-foreground text-xs">
					This {target.name} cannot be without its link. Change it in the{" "}
					{target.name} record.
				</p>
			</div>
		);
	}
	return (
		<div className="flex min-w-0 items-center gap-1">
			<RecordPicker
				relation={relation}
				target={target}
				selected={(item) => item["id"] === row?.["id"]}
				note={moveNote(field)}
				onPick={(item) => onChange({ kind: "record", row: item })}
			>
				<Button
					{...aria}
					variant="outline"
					className={cn(
						"h-auto min-h-9 min-w-0 flex-1 justify-between px-3 py-1 text-left font-normal aria-invalid:border-destructive",
						!row && "text-muted-foreground",
					)}
				>
					{row ? <RecordSummary target={target} row={row} /> : placeholder}
					<ChevronsUpDown className="opacity-60" />
				</Button>
			</RecordPicker>
			{row && !field.required && (
				<Button
					variant="ghost"
					size="icon"
					aria-label={`Remove the link of ${field.name}`}
					title="Remove the link"
					onClick={() => onChange(NULL)}
				>
					<X />
				</Button>
			)}
		</div>
	);
}

function LinkRow({
	target,
	row,
	state,
	action,
}: {
	target: PanelSchema;
	row: Row;
	state?: "added" | "removed";
	action?: React.ReactNode;
}) {
	return (
		<li className="flex min-h-11 items-center gap-2 px-3 py-1.5">
			<span
				className={cn(
					"flex min-w-0 flex-1",
					state === "removed" && "line-through opacity-60",
				)}
			>
				<RecordSummary target={target} row={row} />
			</span>
			{state && (
				<span
					className={cn(
						"text-xs",
						state === "added" ? "text-success" : "text-destructive",
					)}
				>
					{state}
				</span>
			)}
			{action}
		</li>
	);
}

/** Links that exist, page by page */
function ExistingLinks({
	schema,
	id,
	field,
	target,
	disconnect,
	onChange,
}: {
	schema: PanelSchema;
	id: RecordId;
	field: PanelField;
	target: PanelSchema;
	disconnect: readonly Row[];
	onChange: (disconnect: readonly Row[]) => void;
}) {
	const [page, setPage] = React.useState(1);
	const offset = (page - 1) * PAGE_SIZE;
	const query = useQuery(
		relatedQuery(schema, id, field, target, [], { limit: PAGE_SIZE, offset }),
	);
	if (query.isError) {
		return (
			<p role="alert" className="px-3 py-2.5 text-destructive text-sm">
				<DataErrorText error={query.error} />
			</p>
		);
	}
	if (!query.data) return <Skeleton className="m-3 h-5 w-40" />;
	const rows = query.data.slice(0, PAGE_SIZE);
	const hasNext = query.data.length > PAGE_SIZE;
	return (
		<>
			{rows.length === 0 && (
				<p className="px-3 py-2.5 text-muted-foreground text-sm">
					{page === 1 ? "No links yet." : "No more links."}
				</p>
			)}
			{rows.length > 0 && (
				<ul className="divide-y">
					{rows.map((row) => {
						const removed = has(disconnect, row);
						const Icon = removed ? Undo2 : X;
						const label = removed ? "Keep the link" : "Remove the link";
						return (
							<LinkRow
								key={String(row["id"])}
								target={target}
								row={row}
								{...(removed && { state: "removed" as const })}
								action={
									field.relation?.unlinkable && (
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`${label} to #${String(row["id"])}`}
											title={label}
											onClick={() =>
												onChange(
													removed
														? without(disconnect, row)
														: [...disconnect, row],
												)
											}
										>
											<Icon />
										</Button>
									)
								}
							/>
						);
					})}
				</ul>
			)}
			{(page > 1 || hasNext) && (
				<div className="flex items-center justify-between border-t px-3 py-1.5 text-muted-foreground text-xs">
					<span className="tabular-nums">
						{rows.length > 0 &&
							`${formatCount(offset + 1)}–${formatCount(offset + rows.length)}`}
					</span>
					<span className="flex gap-1">
						<PageButton
							label={`Previous links of ${field.name}`}
							disabled={page === 1}
							onClick={() => setPage(page - 1)}
						>
							<ChevronLeft />
						</PageButton>
						<PageButton
							label={`Next links of ${field.name}`}
							disabled={!hasNext || query.isPlaceholderData}
							onClick={() => setPage(page + 1)}
						>
							<ChevronRight />
						</PageButton>
					</span>
				</div>
			)}
		</>
	);
}

/** hasMany and manyToMany: links are added and removed one by one */
export function LinksControl({
	schema,
	recordId: id,
	field,
	target,
	draft,
	onChange,
	...aria
}: {
	schema: PanelSchema;
	/** undefined for a new record */
	recordId: RecordId | undefined;
	field: PanelField;
	target: PanelSchema;
	draft: Draft;
	onChange: (draft: Draft) => void;
	id: string;
	"aria-invalid"?: boolean | undefined;
	"aria-describedby"?: string | undefined;
}) {
	const { relation } = field;
	if (!relation || draft.kind !== "links") return null;
	const { connect, disconnect } = draft;
	const change = (changes: Partial<typeof draft>) =>
		onChange({ ...draft, ...changes });
	const toggle = (row: Row) => {
		if (recordId(row) === undefined) return;
		if (has(connect, row)) change({ connect: without(connect, row) });
		else if (has(disconnect, row)) {
			change({ disconnect: without(disconnect, row) });
		} else change({ connect: [...connect, row] });
	};
	const stuck = id !== undefined && !relation.unlinkable;
	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-2">
			{(id !== undefined || connect.length > 0) && (
				<div className="divide-y rounded-md border">
					{field.sensitive ? (
						id !== undefined && (
							<p className="px-3 py-2.5 text-muted-foreground text-sm">
								The existing links are hidden and stay as they are.
							</p>
						)
					) : id !== undefined ? (
						<ExistingLinks
							schema={schema}
							id={id}
							field={field}
							target={target}
							disconnect={disconnect}
							onChange={(rows) => change({ disconnect: rows })}
						/>
					) : null}
					{connect.length > 0 && (
						<ul className="divide-y">
							{connect.map((row) => (
								<LinkRow
									key={String(row["id"])}
									target={target}
									row={row}
									state="added"
									action={
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Do not link #${String(row["id"])}`}
											title="Do not link"
											onClick={() => toggle(row)}
										>
											<X />
										</Button>
									}
								/>
							))}
						</ul>
					)}
				</div>
			)}
			{stuck && (
				<p className="text-muted-foreground text-xs">
					A {target.name} cannot be without its link. To remove one, change the{" "}
					{target.name} record.
				</p>
			)}
			<div>
				<RecordPicker
					relation={relation}
					target={target}
					multiple
					selected={(row) => has(connect, row)}
					note={moveNote(field)}
					onPick={toggle}
				>
					<Button
						{...aria}
						variant="outline"
						size="sm"
						className="aria-invalid:border-destructive"
					>
						<Plus />
						Add {target.media ? "files" : "links"}
					</Button>
				</RecordPicker>
			</div>
		</div>
	);
}
