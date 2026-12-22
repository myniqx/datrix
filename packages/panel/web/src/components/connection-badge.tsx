import { Database } from "lucide-react";
import type { PanelInfo } from "../../../src/shared/protocol";
import { Badge } from "./ui/badge";
import { Tooltip } from "./ui/tooltip";

/** Adapter, host and database, always visible in the top bar */
export function ConnectionBadge({ info }: { info: PanelInfo }) {
	const target = [info.host, info.database].filter(Boolean).join(" / ");
	return (
		<Tooltip
			content={
				<span className="grid gap-0.5">
					<span>Adapter: {info.adapter}</span>
					{info.host && <span>Host: {info.host}</span>}
					<span className="break-all">
						{info.adapter === "json" ? "Directory" : "Database"}:{" "}
						{info.database ?? "unknown"}
					</span>
				</span>
			}
			className="max-w-md"
		>
			<Badge
				tabIndex={0}
				data-testid="connection"
				className="h-7 min-w-0 max-w-[60%] shrink gap-2 px-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
			>
				<Database className="shrink-0 text-highlight" />
				<span className="shrink-0 text-foreground">{info.adapter}</span>
				{target && (
					<span className="min-w-0 truncate font-mono text-[11px]">
						{target}
					</span>
				)}
			</Badge>
		</Tooltip>
	);
}
