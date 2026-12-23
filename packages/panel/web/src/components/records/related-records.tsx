import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import * as React from "react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { relatedQuery } from "../../lib/records";
import type { RecordId } from "../../lib/schema";
import { defaultColumns } from "../../lib/view";
import { DataError } from "../mismatch";
import { MaskedValue, RecordLink } from "../fields/parts";
import { Card, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import { PageButton } from "./pagination";
import { RecordTable } from "./record-table";

const PAGE_SIZE = 10;
const MAX_COLUMNS = 5;

/** Records of a hasMany or manyToMany relation, loaded page by page */
export function RelatedRecords({
	schema,
	schemas,
	id,
	field,
	target,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	id: RecordId;
	field: PanelField;
	target: PanelSchema;
}) {
	const [page, setPage] = React.useState(1);
	const columns = React.useMemo(
		() =>
			defaultColumns(target)
				.filter((column) => !column.relation)
				.slice(0, MAX_COLUMNS),
		[target],
	);
	const offset = (page - 1) * PAGE_SIZE;
	const query = useQuery(
		relatedQuery(schema, id, field, target, columns, {
			limit: PAGE_SIZE,
			offset,
		}),
	);
	const rows = query.data?.slice(0, PAGE_SIZE);
	const hasNext = (query.data?.length ?? 0) > PAGE_SIZE;

	let content: React.ReactNode;
	if (query.isError) {
		content = (
			<DataError error={query.error} onRetry={() => void query.refetch()} />
		);
	} else if (field.sensitive) {
		content = (
			<div className="border-t px-5 py-4">
				<MaskedValue />
			</div>
		);
	} else if (rows?.length === 0) {
		content = (
			<p className="border-t px-5 py-4 text-muted-foreground text-sm">
				{page === 1 ? "No related records." : "No more records."}
			</p>
		);
	} else if (target.media) {
		content = (
			<div className="flex flex-wrap gap-x-6 gap-y-3 border-t px-5 py-4">
				{rows ? (
					rows.map((row) => (
						<RecordLink key={String(row["id"])} schema={target} row={row} />
					))
				) : (
					<Skeleton className="h-7 w-48" />
				)}
			</div>
		);
	} else {
		content = (
			<div className="border-t">
				<RecordTable
					schema={target}
					schemas={schemas}
					columns={columns}
					rows={rows}
					loadingRows={3}
					previews
				/>
			</div>
		);
	}

	return (
		<Card className="gap-0 py-0" data-testid={`related-${field.name}`}>
			<CardHeader className="py-4">
				<CardTitle>{field.name}</CardTitle>
				<CardDescription>
					{field.relation?.kind} → {target.name}
				</CardDescription>
			</CardHeader>
			<div
				className={cn(
					"transition-opacity",
					query.isPlaceholderData && "opacity-60",
				)}
			>
				{content}
			</div>
			{(page > 1 || hasNext) && (
				<div className="flex items-center justify-between gap-3 border-t px-5 py-3 text-muted-foreground text-xs">
					<span className="tabular-nums">
						{rows && rows.length > 0 && (
							<>
								{formatCount(offset + 1)}–{formatCount(offset + rows.length)}
							</>
						)}
					</span>
					<span className="flex gap-1">
						<PageButton
							label="Previous page"
							disabled={page === 1}
							onClick={() => setPage(page - 1)}
						>
							<ChevronLeft />
						</PageButton>
						<PageButton
							label="Next page"
							disabled={!hasNext || query.isPlaceholderData}
							onClick={() => setPage(page + 1)}
						>
							<ChevronRight />
						</PageButton>
					</span>
				</div>
			)}
		</Card>
	);
}
