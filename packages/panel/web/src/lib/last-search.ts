import type { TableSearch } from "./view";

/**
 * Last view of every table in this tab, for links back to it from a record.
 * The menu does not use it: it opens a table without filters.
 */
const searches = new Map<string, TableSearch>();

export function rememberSearch(model: string, search: TableSearch): void {
	searches.set(model, search);
}

export function lastSearch(model: string): TableSearch {
	return searches.get(model) ?? {};
}
