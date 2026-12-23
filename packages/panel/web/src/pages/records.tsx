import {
	useIsFetching,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	Inbox,
	Plus,
	RefreshCw,
	SearchX,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../src/shared/protocol";
import { DeleteDialog } from "../components/records/delete-dialog";
import { ColumnMenu } from "../components/records/column-menu";
import { FilterBar } from "../components/records/filter-bar";
import { Pagination, type Total } from "../components/records/pagination";
import { RecordTable } from "../components/records/record-table";
import { DataError, PendingNotice } from "../components/mismatch";
import { SchemaHeader } from "../components/schema-header";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState } from "../components/ui/empty-state";
import { cn } from "../lib/cn";
import { rememberSearch } from "../lib/last-search";
import { schemasQuery } from "../lib/queries";
import { countQuery, listQuery, recordsKey } from "../lib/records";
import { findSchema, type RecordId, recordId } from "../lib/schema";
import { readStorage, removeStorage, writeStorage } from "../lib/storage";
import {
	listOptions,
	nextSort,
	PAGE_SIZES,
	resolveView,
	type TableSearch,
	toFilterParams,
	toSortParam,
} from "../lib/view";
import { SchemaNotFound } from "./not-found";

interface RecordsPageProps {
	model: string;
	search: TableSearch;
	onSearch: (search: TableSearch) => void;
}

export function RecordsPage({ model, search, onSearch }: RecordsPageProps) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = findSchema(schemas, model);
	if (!schema) return <SchemaNotFound model={model} />;
	return (
		<>
			<SchemaHeader schema={schema} />
			<Records
				schema={schema}
				schemas={schemas}
				search={search}
				onSearch={onSearch}
			/>
		</>
	);
}

function RefreshButton({ model }: { model: string }) {
	const client = useQueryClient();
	const queryKey = recordsKey(model);
	const fetching = useIsFetching({ queryKey }) > 0;
	return (
		<Button
			variant="outline"
			size="icon-sm"
			aria-label="Refresh"
			title="Refresh"
			onClick={() => void client.invalidateQueries({ queryKey })}
		>
			<RefreshCw className={cn(fetching && "animate-spin")} />
		</Button>
	);
}

function NewButton({ schema }: { schema: PanelSchema }) {
	return (
		<Button size="sm" asChild>
			<Link to="/data/$model/new" params={{ model: schema.name }}>
				<Plus />
				New record
			</Link>
		</Button>
	);
}

/** Shown while records are selected */
function SelectionBar({
	count,
	onClear,
	onDelete,
}: {
	count: number;
	onClear: () => void;
	onDelete: () => void;
}) {
	return (
		<div
			role="region"
			aria-label="Selected records"
			className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted px-3 py-2 text-sm"
		>
			<span role="status" className="mr-auto">
				{count} selected
			</span>
			<Button variant="ghost" size="sm" onClick={onClear}>
				Clear selection
			</Button>
			<Button variant="destructive" size="sm" onClick={onDelete}>
				<Trash2 />
				Delete
			</Button>
		</div>
	);
}

function Records({
	schema,
	schemas,
	search,
	onSearch,
}: Omit<RecordsPageProps, "model"> & {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
}) {
	const columnsKey = `columns.${schema.name}`;
	const view = React.useMemo(
		() => resolveView(schema, schemas, search, readStorage(columnsKey)),
		[schema, schemas, search, columnsKey],
	);
	React.useEffect(
		() => rememberSearch(schema.name, search),
		[schema.name, search],
	);

	const list = useQuery(listQuery(schema.name, listOptions(view, schemas)));
	const count = useQuery(countQuery(schema.name, view.where));
	const rows = list.data?.slice(0, view.size);

	const [selection, setSelection] = React.useState<ReadonlySet<RecordId>>(
		new Set(),
	);
	const [deleting, setDeleting] = React.useState(false);
	// Only what is visible can be selected: other pages and filters start empty
	const selected = (rows ?? []).filter((row) =>
		selection.has(recordId(row) as RecordId),
	);
	const total: Total = count.isError
		? { status: "error", onRetry: () => void count.refetch() }
		: count.data === undefined
			? { status: "loading" }
			: { status: "ready", count: count.data };

	/** Merges into the link; undefined removes a parameter */
	const update = (changes: {
		[K in keyof TableSearch]: TableSearch[K] | undefined;
	}) =>
		onSearch(
			Object.fromEntries(
				Object.entries({ ...search, ...changes }).filter(
					([, value]) => value !== undefined,
				),
			) as TableSearch,
		);
	const setPage = (page: number) =>
		update({ page: page > 1 ? page : undefined });

	let content: React.ReactNode;
	if (list.isError) {
		content = (
			<DataError error={list.error} onRetry={() => void list.refetch()} />
		);
	} else if (rows?.length === 0) {
		content =
			view.page > 1 ? (
				<EmptyState
					icon={<Inbox />}
					title="There is nothing on this page"
					action={
						<Button variant="outline" size="sm" onClick={() => setPage(1)}>
							Go to the first page
						</Button>
					}
				/>
			) : view.filters.length > 0 ? (
				<EmptyState
					icon={<SearchX />}
					title="No records match the filters"
					action={
						<Button
							variant="outline"
							size="sm"
							onClick={() => update({ filter: undefined, page: undefined })}
						>
							Clear filters
						</Button>
					}
				/>
			) : (
				<EmptyState
					icon={<Inbox />}
					title="This table has no records"
					action={!schema.readOnly && <NewButton schema={schema} />}
				/>
			);
	} else {
		content = (
			<RecordTable
				schema={schema}
				schemas={schemas}
				columns={view.columns}
				rows={rows}
				sort={view.sort}
				onSort={(field) =>
					update({
						sort: toSortParam(nextSort(view.sort, field)),
						page: undefined,
					})
				}
				selection={
					schema.readOnly
						? undefined
						: {
								ids: new Set(
									selected.map(recordId).filter((id) => id !== undefined),
								),
								onChange: setSelection,
							}
				}
			/>
		);
	}

	return (
		<div className="grid gap-4">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<FilterBar
					schema={schema}
					schemas={schemas}
					filters={view.filters}
					onChange={(filters) =>
						update({
							filter: filters.length > 0 ? toFilterParams(filters) : undefined,
							page: undefined,
						})
					}
				/>
				<div className="flex gap-2">
					<ColumnMenu
						schema={schema}
						columns={view.columns}
						onChange={(names) => {
							const columns = names?.join(",");
							if (columns === undefined) removeStorage(columnsKey);
							else writeStorage(columnsKey, columns);
							update({ columns });
						}}
					/>
					<RefreshButton model={schema.name} />
					{!schema.readOnly && <NewButton schema={schema} />}
				</div>
			</div>
			{selected.length > 0 && (
				<SelectionBar
					count={selected.length}
					onClear={() => setSelection(new Set())}
					onDelete={() => setDeleting(true)}
				/>
			)}
			<DeleteDialog
				schema={schema}
				schemas={schemas}
				rows={selected}
				open={deleting && selected.length > 0}
				onOpenChange={setDeleting}
				onDeleted={() => setSelection(new Set())}
			/>
			{!list.isError && <PendingNotice schema={schema} />}
			{view.ignoredFilters > 0 && (
				<Alert variant="warning">
					<TriangleAlert />
					<AlertDescription>
						{view.ignoredFilters === 1
							? "One filter of this link does not fit the schema and is not applied."
							: `${view.ignoredFilters} filters of this link do not fit the schema and are not applied.`}
					</AlertDescription>
				</Alert>
			)}
			<Card className="min-w-0 gap-0 overflow-hidden py-0">
				<div
					aria-busy={list.isFetching}
					className={cn(
						"transition-opacity",
						list.isPlaceholderData && "opacity-60",
					)}
				>
					{content}
				</div>
				{!list.isError && (
					<Pagination
						page={view.page}
						size={view.size}
						sizes={PAGE_SIZES}
						shown={rows?.length ?? 0}
						hasNext={
							!list.isPlaceholderData && (list.data?.length ?? 0) > view.size
						}
						total={total}
						onPage={setPage}
						onSize={(size) =>
							update({
								size: size === PAGE_SIZES[0] ? undefined : size,
								page: undefined,
							})
						}
					/>
				)}
			</Card>
		</div>
	);
}
