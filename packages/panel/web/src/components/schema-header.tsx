import { Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import type { PanelSchema } from "../../../src/shared/protocol";
import { lastSearch } from "../lib/last-search";
import { PageHeader } from "./page-header";
import { Badge } from "./ui/badge";

const tabClass =
	"flex h-7 items-center rounded-md px-3 font-medium text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40 data-[status=active]:bg-background data-[status=active]:text-foreground data-[status=active]:shadow-xs dark:data-[status=active]:bg-accent";

/** Top of the pages of a schema */
export function SchemaHeader({ schema }: { schema: PanelSchema }) {
	const params = { model: schema.name };
	return (
		<PageHeader
			title={schema.name}
			description={
				<>
					Table{" "}
					<code className="font-mono text-[13px]">{schema.tableName}</code>
				</>
			}
			actions={
				<>
					{schema.readOnly && (
						<Badge>
							<Lock />
							System table, read-only
						</Badge>
					)}
					<nav
						aria-label="Views of this schema"
						className="flex rounded-lg border bg-muted p-0.5"
					>
						<Link
							to="/data/$model"
							params={params}
							search={lastSearch(schema.name)}
							activeOptions={{ exact: true, includeSearch: false }}
							className={tabClass}
						>
							Records
						</Link>
						<Link
							to="/data/$model/structure"
							params={params}
							className={tabClass}
						>
							Structure
						</Link>
					</nav>
				</>
			}
		/>
	);
}
