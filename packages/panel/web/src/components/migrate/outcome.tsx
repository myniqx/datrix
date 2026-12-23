import { Link } from "@tanstack/react-router";
import { CircleCheck, TriangleAlert } from "lucide-react";
import type {
	IdConversion,
	MigrationOutcome,
} from "../../../../src/shared/protocol";
import { failureSummary, needsDoctor, plural } from "../../lib/structure";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Card, CardHeader, CardTitle } from "../ui/card";
import { ChangeList } from "./change-list";

function Conversion({ conversion }: { conversion: IdConversion }) {
	const { nulledReferences, droppedJunctionRows } = conversion;
	const facts = [
		["Backup", conversion.backupPath],
		["Old and new ids", conversion.mappingPath],
	] as const;
	return (
		<Card className="px-5 text-sm">
			<dl className="grid gap-3">
				{facts.map(([label, value]) => (
					<div key={label} className="grid gap-0.5">
						<dt className="text-muted-foreground">{label}</dt>
						<dd className="break-all font-mono text-[13px]">{value}</dd>
					</div>
				))}
				<div className="grid gap-0.5">
					<dt className="text-muted-foreground">Converted records</dt>
					<dd>
						{Object.entries(conversion.tables)
							.map(([table, count]) => `${table}: ${count}`)
							.join(", ") || "none"}
					</dd>
				</div>
			</dl>
			{nulledReferences + droppedJunctionRows > 0 && (
				<p>
					{plural(nulledReferences, "link")} to missing records{" "}
					{nulledReferences === 1 ? "was" : "were"} set to null,{" "}
					{plural(droppedJunctionRows, "junction row")}{" "}
					{droppedJunctionRows === 1 ? "was" : "were"} removed.
				</p>
			)}
			<p>
				Ids stored outside Datrix (JSON fields, other systems, links) still have
				the old values. Run{" "}
				<code className="font-mono text-[13px]">datrix generate types</code> so
				that the types match.
			</p>
		</Card>
	);
}

/** What a migration did, operation by operation */
export function Outcome({ outcome }: { outcome: MigrationOutcome }) {
	const { ok, conversion, changes } = outcome;
	return (
		<div
			data-testid="outcome"
			data-ok={ok}
			className="grid grid-cols-[minmax(0,1fr)] gap-6"
		>
			<Alert variant={ok ? "success" : "destructive"}>
				{ok ? <CircleCheck /> : <TriangleAlert />}
				<AlertTitle>
					{ok
						? conversion
							? `All ids were converted to ${conversion.to}`
							: "The database was migrated"
						: "The migration stopped"}
				</AlertTitle>
				{outcome.error !== null && (
					<AlertDescription className="whitespace-pre-wrap break-words">
						{outcome.error}
					</AlertDescription>
				)}
				<AlertDescription>
					{ok
						? `Finished in ${outcome.executionTime} ms.`
						: failureSummary(outcome)}
					{needsDoctor(outcome) && (
						<>
							{" "}
							The database may differ from what Datrix recorded.{" "}
							<Link to="/doctor" className="font-medium underline">
								Let the doctor check it
							</Link>{" "}
							before you migrate again.
						</>
					)}
				</AlertDescription>
			</Alert>
			{outcome.warnings.map((warning) => (
				<Alert key={warning} variant="warning">
					<TriangleAlert />
					<AlertDescription className="break-words">{warning}</AlertDescription>
				</Alert>
			))}
			{conversion && <Conversion conversion={conversion} />}
			{changes.length > 0 && (
				<Card className="gap-4 pb-0">
					<CardHeader>
						<CardTitle>Results</CardTitle>
					</CardHeader>
					<ChangeList changes={changes} />
				</Card>
			)}
		</div>
	);
}
