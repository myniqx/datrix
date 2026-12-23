import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { PanelSchema } from "../../../src/shared/protocol";
import { RecordForm } from "../components/form/record-form";
import { RecordTitle } from "../components/fields/parts";
import { DataError, RequireStructure } from "../components/mismatch";
import { PageHeader } from "../components/page-header";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { lastSearch } from "../lib/last-search";
import { schemasQuery } from "../lib/queries";
import { recordQuery } from "../lib/records";
import { findSchema, parseId, type RecordId } from "../lib/schema";
import { NotFound, SchemaNotFound } from "./not-found";
import { BackLink, RecordNotFound } from "./record";

function ReadOnly({ schema }: { schema: PanelSchema }) {
	return (
		<NotFound
			title={`${schema.name} is a system table and read-only`}
			action={<BackLink schema={schema} />}
		/>
	);
}

/** Opens the page of the saved record, or the table without an id */
function useOpenRecord(schema: string) {
	const navigate = useNavigate();
	return (id: RecordId | undefined) =>
		void (id === undefined
			? navigate({
					to: "/data/$model",
					params: { model: schema },
					replace: true,
				})
			: navigate({
					to: "/data/$model/$id",
					params: { model: schema, id: String(id) },
					replace: true,
				}));
}

export function NewRecordPage({ model }: { model: string }) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const openRecord = useOpenRecord(model);
	const schema = findSchema(schemas, model);
	if (!schema) return <SchemaNotFound model={model} />;
	if (schema.readOnly) return <ReadOnly schema={schema} />;
	return (
		<>
			<PageHeader title="New record" description={schema.name} />
			<RequireStructure schema={schema}>
				<RecordForm
					schema={schema}
					schemas={schemas}
					onSaved={openRecord}
					cancel={
						<Button variant="outline" size="sm" asChild>
							<Link
								to="/data/$model"
								params={{ model }}
								search={lastSearch(model)}
							>
								Cancel
							</Link>
						</Button>
					}
				/>
			</RequireStructure>
		</>
	);
}

function EditRecord({
	schema,
	schemas,
	id,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	id: RecordId;
}) {
	// The form must not start with values from the cache
	const query = useQuery({
		...recordQuery(schema, id, schemas),
		refetchOnMount: "always",
	});
	const openRecord = useOpenRecord(schema.name);
	if (query.isError) {
		return (
			<DataError error={query.error} onRetry={() => void query.refetch()} />
		);
	}
	const row = query.isFetchedAfterMount ? query.data : undefined;
	if (row === null) return <RecordNotFound schema={schema} id={String(id)} />;
	return (
		<>
			<PageHeader
				title={
					row ? (
						<RecordTitle schema={schema} row={row} prefix="Edit " />
					) : (
						`Edit #${id}`
					)
				}
				description={
					<span className="break-all">
						{schema.name} #{id}
					</span>
				}
			/>
			{row ? (
				<RecordForm
					schema={schema}
					schemas={schemas}
					row={row}
					onSaved={openRecord}
					cancel={
						<Button variant="outline" size="sm" asChild>
							<Link
								to="/data/$model/$id"
								params={{ model: schema.name, id: String(id) }}
							>
								Cancel
							</Link>
						</Button>
					}
				/>
			) : (
				<Skeleton className="h-64 w-full" />
			)}
		</>
	);
}

export function EditRecordPage({ model, id }: { model: string; id: string }) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = findSchema(schemas, model);
	if (!schema) return <SchemaNotFound model={model} />;
	if (schema.readOnly) return <ReadOnly schema={schema} />;
	const parsed = parseId(schema, id);
	if (parsed === undefined) return <RecordNotFound schema={schema} id={id} />;
	return <EditRecord schema={schema} schemas={schemas} id={parsed} />;
}
