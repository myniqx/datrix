import {
	ArrowRight,
	ArrowRightLeft,
	type LucideIcon,
	Minus,
	Pencil,
	Plus,
	TriangleAlert,
} from "lucide-react";
import type {
	MigrationOutcome,
	PanelChange,
} from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { dataEffect, groupChanges, STATUS_LABELS } from "../../lib/structure";
import { Badge } from "../ui/badge";

const ICONS: Readonly<
	Record<PanelChange["type"], readonly [LucideIcon, string]>
> = {
	createTable: [Plus, "text-success"],
	addColumn: [Plus, "text-success"],
	createIndex: [Plus, "text-success"],
	dropTable: [Minus, "text-destructive"],
	dropColumn: [Minus, "text-destructive"],
	dropIndex: [Minus, "text-muted-foreground"],
	modifyColumn: [Pencil, "text-primary"],
	fillForeignKey: [Pencil, "text-warning"],
	fillColumn: [Pencil, "text-primary"],
	raw: [Pencil, "text-warning"],
	renameTable: [ArrowRight, "text-highlight"],
	renameColumn: [ArrowRight, "text-highlight"],
	dataTransfer: [ArrowRightLeft, "text-highlight"],
};

type Change = PanelChange & Partial<MigrationOutcome["changes"][number]>;

function ChangeRow({ change }: { change: Change }) {
	const [Icon, color] = ICONS[change.type];
	const effect = dataEffect(change);
	const status = change.status && STATUS_LABELS[change.status];
	return (
		<li
			data-testid="change"
			data-status={change.status}
			className="flex items-start gap-3 px-5 py-2.5 text-sm"
		>
			<Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", color)} />
			<div className="grid min-w-0 flex-1 gap-0.5">
				<span className="break-words">{change.text}</span>
				{change.details.length > 0 && (
					<span className="break-words font-mono text-muted-foreground text-xs">
						{change.details.join(" · ")}
					</span>
				)}
				{change.error !== undefined && (
					<span className="whitespace-pre-wrap break-words text-destructive text-xs">
						{change.error}
					</span>
				)}
			</div>
			{status ? (
				<Badge variant={status.variant}>{status.label}</Badge>
			) : (
				effect && (
					<Badge variant="destructive" data-testid="destructive">
						<TriangleAlert />
						{effect}
					</Badge>
				)
			)}
		</li>
	);
}

/** Changes by table, with their result if there is one */
export function ChangeList({ changes }: { changes: readonly Change[] }) {
	return (
		<div className="divide-y border-t">
			{groupChanges(changes).map((group) => (
				<section
					key={group.table ?? ""}
					aria-label={group.table ?? "Data"}
					className="py-2"
				>
					<h3 className="px-5 pt-1.5 font-medium font-mono text-muted-foreground text-xs">
						{group.table ?? "data"}
					</h3>
					<ul>
						{group.changes.map((change, index) => (
							<ChangeRow key={`${change.text}-${index}`} change={change} />
						))}
					</ul>
				</section>
			))}
		</div>
	);
}
