import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus, Table2, TriangleAlert } from "lucide-react";
import type { PanelSchema } from "../../../src/shared/protocol";
import { PageHeader } from "../components/page-header";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "../components/ui/card";
import { EmptyState } from "../components/ui/empty-state";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../components/ui/table";
import { projectQuery } from "../lib/project";
import { groupSchemas, infoQuery, schemasQuery } from "../lib/queries";
import { statusQuery } from "../lib/structure";

function SchemaTable({ schemas }: { schemas: readonly PanelSchema[] }) {
	return (
		<Table>
			<TableHeader>
				<TableRow className="hover:bg-transparent">
					<TableHead className="pl-5">Schema</TableHead>
					<TableHead>Table</TableHead>
					<TableHead className="pr-5 text-right">Fields</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{schemas.map((schema) => (
					<TableRow key={schema.name}>
						<TableCell className="pl-5 font-medium">
							<Link
								to="/data/$model"
								params={{ model: schema.name }}
								className="rounded-sm outline-none hover:text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
							>
								{schema.name}
							</Link>
						</TableCell>
						<TableCell className="font-mono text-muted-foreground text-xs">
							{schema.tableName}
						</TableCell>
						<TableCell className="pr-5 text-right tabular-nums">
							{schema.fields.filter((field) => !field.hidden).length}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

export function OverviewPage() {
	const { data: info } = useSuspenseQuery(infoQuery);
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const status = useQuery(statusQuery);
	const { data: project } = useQuery(projectQuery);
	const canCreate = project !== undefined && project.config !== null;
	const groups = groupSchemas(schemas);
	const connection = [
		["Adapter", info.adapter],
		["Host", info.host],
		[info.adapter === "json" ? "Directory" : "Database", info.database],
	].filter(([, value]) => value !== null);

	return (
		<>
			<PageHeader title="Overview" />
			<div className="grid gap-6">
				{status.data?.pending && (
					<Alert variant="warning">
						<TriangleAlert />
						<AlertTitle>The database does not match the config</AlertTitle>
						<AlertDescription>
							There are changes to apply.{" "}
							<Link to="/migrate" className="font-medium underline">
								Open Migrate
							</Link>
						</AlertDescription>
					</Alert>
				)}
				<Card>
					<CardHeader>
						<CardTitle>Connection</CardTitle>
						<CardDescription>
							Everything you do here happens in this database.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
							{connection.map(([label, value]) => (
								<div key={label} className="contents">
									<dt className="text-muted-foreground">{label}</dt>
									<dd className="break-all font-mono text-[13px]">{value}</dd>
								</div>
							))}
						</dl>
					</CardContent>
				</Card>
				<Card className="pb-0">
					<CardHeader>
						<CardTitle>Schemas</CardTitle>
						<CardDescription>
							Defined in the Datrix config of this project.
						</CardDescription>
						{canCreate && (
							<CardAction>
								<Button variant="outline" size="sm" asChild>
									<Link to="/new-schema">
										<Plus />
										New schema
									</Link>
								</Button>
							</CardAction>
						)}
					</CardHeader>
					{groups.user.length > 0 ? (
						<SchemaTable schemas={groups.user} />
					) : (
						<EmptyState
							icon={<Table2 />}
							title="No schemas yet"
							description={
								canCreate
									? "Create the first one here, or add it to the config and restart the panel."
									: "Add a schema to the config and restart the panel."
							}
						/>
					)}
				</Card>
				<Card className="pb-0">
					<CardHeader>
						<CardTitle>System</CardTitle>
						<CardDescription>
							Tables of plugins, relations and Datrix itself. Read-only.
						</CardDescription>
					</CardHeader>
					<SchemaTable schemas={groups.system} />
				</Card>
			</div>
		</>
	);
}
