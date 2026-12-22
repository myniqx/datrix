import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Lock, SearchX } from "lucide-react";
import type {
	PanelField,
	PanelFieldType,
	PanelSchema,
} from "../../../src/shared/protocol";
import { PageHeader } from "../components/page-header";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { EmptyState } from "../components/ui/empty-state";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../components/ui/table";
import { schemasQuery } from "../lib/queries";

function typeLabel(field: PanelFieldType): string {
	if (field.type === "array" && field.items) {
		return `${typeLabel(field.items)}[]`;
	}
	return field.relation?.kind ?? field.type;
}

function FieldFlags({ field }: { field: PanelField }) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{field.required && <Badge variant="outline">required</Badge>}
			{field.unique && <Badge variant="outline">unique</Badge>}
			{field.generated && <Badge>generated</Badge>}
			{field.sensitive && <Badge variant="warning">sensitive</Badge>}
		</div>
	);
}

function FieldTable({ schema }: { schema: PanelSchema }) {
	return (
		<Card className="gap-0 py-0">
			<Table>
				<TableHeader>
					<TableRow className="hover:bg-transparent">
						<TableHead className="pl-5">Field</TableHead>
						<TableHead>Type</TableHead>
						<TableHead className="pr-5">Properties</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{schema.fields
						.filter((field) => !field.hidden)
						.map((field) => (
							<TableRow key={field.name}>
								<TableCell className="pl-5 font-medium">{field.name}</TableCell>
								<TableCell className="font-mono text-muted-foreground text-xs">
									{typeLabel(field)}
									{field.relation && (
										<>
											{" → "}
											<Link
												to="/data/$model"
												params={{ model: field.relation.model }}
												className="rounded-sm text-highlight outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
											>
												{field.relation.model}
											</Link>
										</>
									)}
								</TableCell>
								<TableCell className="pr-5">
									<FieldFlags field={field} />
								</TableCell>
							</TableRow>
						))}
				</TableBody>
			</Table>
		</Card>
	);
}

/** Structure of a schema. The records will be shown here as well. */
export function SchemaPage({ model }: { model: string }) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = schemas.find((item) => item.name === model);
	if (!schema) {
		return (
			<>
				<PageHeader title="Not found" />
				<EmptyState
					icon={<SearchX />}
					title={`There is no schema named "${model}"`}
					description="Schemas are read when the panel starts. Restart it after changing the config."
				/>
			</>
		);
	}
	return (
		<>
			<PageHeader
				title={schema.name}
				description={
					<>
						Table{" "}
						<code className="font-mono text-[13px]">{schema.tableName}</code>
					</>
				}
				actions={
					schema.readOnly && (
						<Badge>
							<Lock />
							System table, read-only
						</Badge>
					)
				}
			/>
			<FieldTable schema={schema} />
		</>
	);
}
