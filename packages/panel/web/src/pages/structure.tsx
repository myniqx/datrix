import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import { PendingNotice } from "../components/mismatch";
import { SchemaHeader } from "../components/schema-header";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../components/ui/table";
import { schemasQuery } from "../lib/queries";
import { findSchema, typeLabel } from "../lib/schema";
import { SchemaNotFound } from "./not-found";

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

/** Fields of a schema */
export function StructurePage({ model }: { model: string }) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const schema = findSchema(schemas, model);
	if (!schema) return <SchemaNotFound model={model} />;
	return (
		<>
			<SchemaHeader schema={schema} />
			<div className="grid grid-cols-[minmax(0,1fr)] gap-4">
				<PendingNotice schema={schema} />
				<FieldTable schema={schema} />
			</div>
		</>
	);
}
