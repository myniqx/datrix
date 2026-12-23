import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Lock, Pencil, Trash2 } from "lucide-react";
import * as React from "react";
import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import { FieldValue } from "../components/fields/field-value";
import { RecordTitle, Thumbnail } from "../components/fields/parts";
import { DataError, PendingNotice } from "../components/mismatch";
import { PageHeader } from "../components/page-header";
import { DeleteDialog } from "../components/records/delete-dialog";
import { RelatedRecords } from "../components/records/related-records";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Skeleton } from "../components/ui/skeleton";
import { fileUrl } from "../lib/display";
import { lastSearch } from "../lib/last-search";
import { schemasQuery } from "../lib/queries";
import { recordQuery } from "../lib/records";
import {
	findSchema,
	isToMany,
	parseId,
	type RecordId,
	type Row,
	typeLabel,
} from "../lib/schema";
import { NotFound, SchemaNotFound } from "./not-found";

export function BackLink({ schema }: { schema: PanelSchema }) {
	return (
		<Button variant="outline" size="sm" asChild>
			<Link
				to="/data/$model"
				params={{ model: schema.name }}
				search={lastSearch(schema.name)}
			>
				<ArrowLeft />
				All records
			</Link>
		</Button>
	);
}

function FieldList({
	fields,
	row,
	schemas,
}: {
	fields: readonly PanelField[];
	/** undefined while loading */
	row: Row | undefined;
	schemas: readonly PanelSchema[];
}) {
	return (
		<Card className="py-0">
			<dl className="divide-y">
				{fields.map((field) => (
					<div
						key={field.name}
						data-testid={`field-${field.name}`}
						className="grid gap-x-6 gap-y-1.5 px-5 py-3 md:grid-cols-[14rem_minmax(0,1fr)]"
					>
						<dt className="min-w-0">
							<span className="break-words font-medium">{field.name}</span>
							<span className="ml-2 font-mono text-[11px] text-muted-foreground md:ml-0 md:block">
								{typeLabel(field)}
							</span>
						</dt>
						<dd className="flex min-w-0 items-center">
							{row ? (
								<FieldValue
									field={field}
									value={row[field.name] ?? null}
									schemas={schemas}
								/>
							) : (
								<Skeleton className="h-5 w-40" />
							)}
						</dd>
					</div>
				))}
			</dl>
		</Card>
	);
}

function FilePreview({ schema, row }: { schema: PanelSchema; row: Row }) {
	const url = fileUrl(row);
	return (
		<Card className="flex-row items-center gap-4 px-5">
			<Thumbnail schema={schema} row={row} size={160} className="size-40" />
			{url && (
				<Button variant="outline" size="sm" asChild>
					<a href={url} target="_blank" rel="noreferrer">
						Open file
					</a>
				</Button>
			)}
		</Card>
	);
}

function RecordDetail({
	schema,
	schemas,
	id,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	id: RecordId;
}) {
	const query = useQuery(recordQuery(schema, id, schemas));
	const navigate = useNavigate();
	const [deleting, setDeleting] = React.useState(false);
	if (query.data === null) {
		return <RecordNotFound schema={schema} id={String(id)} />;
	}

	const row = query.data;
	const fields = schema.fields.filter((field) => !field.hidden);
	return (
		<>
			<PageHeader
				title={row ? <RecordTitle schema={schema} row={row} /> : `#${id}`}
				description={
					<span className="break-all">
						{schema.name} #{id}
					</span>
				}
				actions={
					<>
						{schema.readOnly && (
							<Badge>
								<Lock />
								System table, read-only
							</Badge>
						)}
						<BackLink schema={schema} />
						{!schema.readOnly && row && (
							<>
								<Button
									variant="outline"
									size="sm"
									className="text-destructive"
									onClick={() => setDeleting(true)}
								>
									<Trash2 />
									Delete
								</Button>
								<Button size="sm" asChild>
									<Link
										to="/data/$model/$id/edit"
										params={{ model: schema.name, id: String(id) }}
									>
										<Pencil />
										Edit
									</Link>
								</Button>
								<DeleteDialog
									schema={schema}
									schemas={schemas}
									rows={[row]}
									open={deleting}
									onOpenChange={setDeleting}
									onDeleted={() =>
										navigate({
											to: "/data/$model",
											params: { model: schema.name },
											search: lastSearch(schema.name),
											replace: true,
										})
									}
								/>
							</>
						)}
					</>
				}
			/>
			{query.isError ? (
				<DataError error={query.error} onRetry={() => void query.refetch()} />
			) : (
				<div className="grid grid-cols-[minmax(0,1fr)] gap-6">
					<PendingNotice schema={schema} />
					{schema.media && row && <FilePreview schema={schema} row={row} />}
					<FieldList
						fields={fields.filter((field) => !isToMany(field))}
						row={row}
						schemas={schemas}
					/>
					{fields.filter(isToMany).map((field) => {
						const target = findSchema(schemas, field.relation?.model ?? "");
						return (
							target && (
								<RelatedRecords
									key={field.name}
									schema={schema}
									schemas={schemas}
									id={id}
									field={field}
									target={target}
								/>
							)
						);
					})}
				</div>
			)}
		</>
	);
}

export function RecordNotFound({
	schema,
	id,
}: {
	schema: PanelSchema;
	id: string;
}) {
	return (
		<NotFound
			title={`There is no ${schema.name} with the id ${id}`}
			action={<BackLink schema={schema} />}
		/>
	);
}

/** One record with everything it is related to */
export function RecordPage({ model, id }: { model: string; id: string }) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = findSchema(schemas, model);
	if (!schema) return <SchemaNotFound model={model} />;
	const parsed = parseId(schema, id);
	if (parsed === undefined) return <RecordNotFound schema={schema} id={id} />;
	return <RecordDetail schema={schema} schemas={schemas} id={parsed} />;
}
