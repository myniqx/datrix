import { queryOptions } from "@tanstack/react-query";
import type { PanelSchema } from "../../../src/shared/protocol";
import { callMeta } from "./client";

/** The config is read once per run, so neither of these changes */
const forever = { staleTime: Infinity, gcTime: Infinity };

export const infoQuery = queryOptions({
	queryKey: ["meta", "info"],
	queryFn: () => callMeta("meta.info"),
	...forever,
});

export const schemasQuery = queryOptions({
	queryKey: ["meta", "schemas"],
	queryFn: () => callMeta("meta.schemas"),
	...forever,
});

export interface SchemaGroups {
	readonly user: readonly PanelSchema[];
	readonly system: readonly PanelSchema[];
}

/** User schemas and system tables, both by name */
export function groupSchemas(schemas: readonly PanelSchema[]): SchemaGroups {
	const sorted = [...schemas].sort((a, b) => a.name.localeCompare(b.name));
	return {
		user: sorted.filter((schema) => schema.source === "user"),
		system: sorted.filter((schema) => schema.source !== "user"),
	};
}
