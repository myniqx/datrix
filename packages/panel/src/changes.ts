/** Turns the operations of a migration into sentences */

import {
	describeOperation,
	type FieldDefinition,
	type MigrationOperation,
	type MigrationSession,
	type OperationDescription,
} from "@datrix/core";
import type { PanelChange } from "./shared/protocol";

type Properties = ReadonlyMap<string, string>;

/** What a definition means for the column, by property */
function columnProperties(field: FieldDefinition): Properties {
	const properties = new Map<string, string>([
		["type", field.type === "array" ? `${field.items.type}[]` : field.type],
		["value", field.required ? "required" : "optional"],
	]);
	const add = (name: string, value: unknown): void => {
		if (value !== undefined && value !== false && value !== null) {
			properties.set(name, value === true ? name : `${name} ${String(value)}`);
		}
	};
	add("unique", "unique" in field && field.unique);
	if (field.type === "string") add("maxLength", field.maxLength);
	if (field.type === "enum") add("values", field.values.join(", "));
	const value = field.default;
	if (value !== undefined && value !== null && typeof value !== "function") {
		add("default", field.sensitive ? "***" : JSON.stringify(value));
	}
	const reference =
		field.type === "number" || field.type === "uuid"
			? field.references
			: undefined;
	if (reference) {
		add("references", `${reference.table}.${reference.column ?? "id"}`);
		add("onDelete", reference.onDelete);
		add("onUpdate", reference.onUpdate);
	}
	return properties;
}

function describeDifference(
	before: FieldDefinition,
	after: FieldDefinition,
): string[] {
	const old = columnProperties(before);
	const next = columnProperties(after);
	return [...new Set([...old.keys(), ...next.keys()])].flatMap((name) => {
		const from = old.get(name);
		const to = next.get(name);
		if (from === to) return [];
		if (from === undefined) return [`now ${to}`];
		if (to === undefined) return [`no longer ${from}`];
		return [`${from} → ${to}`];
	});
}

const quote = (names: readonly string[]): string => names.join(", ");

export type ChangeDescriber = (
	operation: MigrationOperation,
) => readonly PanelChange[];

/** Uses the differences of the session to tell what changes in a column */
export function createChangeDescriber(
	session: MigrationSession,
): ChangeDescriber {
	const previous = new Map<string, FieldDefinition>();
	for (const { tableName, changes } of session.tablesToAlter) {
		for (const change of changes) {
			if (change.type === "fieldModified") {
				previous.set(`${tableName}.${change.fieldName}`, change.oldDefinition);
			}
		}
	}

	function describeColumn(
		operation: MigrationOperation,
		type: "addColumn" | "modifyColumn",
		table: string,
		column: string,
	): Pick<PanelChange, "details" | "destructive"> {
		const found =
			operation.type === "alterTable"
				? operation.operations.find(
						(op) => op.type === type && op.column === column,
					)
				: undefined;
		const definition =
			found?.type === "addColumn"
				? found.definition
				: found?.type === "modifyColumn"
					? found.newDefinition
					: undefined;
		if (!definition) return { details: [], destructive: false };
		const before = previous.get(`${table}.${column}`);
		if (type === "addColumn" || !before) {
			return {
				details: [...columnProperties(definition).values()],
				destructive: false,
			};
		}
		return {
			details: describeDifference(before, definition),
			// Values that do not fit the new type are lost
			destructive: before.type !== definition.type,
		};
	}

	function describe(
		operation: MigrationOperation,
		entry: OperationDescription,
	): PanelChange {
		const { type } = entry;
		const change = (
			table: string | null,
			text: string,
			rest: Partial<PanelChange> = {},
		): PanelChange => ({
			type,
			table,
			text,
			details: [],
			destructive: false,
			...rest,
		});
		switch (entry.type) {
			case "createTable":
				return change(entry.table, `Create table ${entry.table}`, {
					details:
						operation.type === "createTable"
							? [
									`columns ${quote(
										Object.entries(operation.schema.fields)
											.filter(([, field]) => field.type !== "relation")
											.map(([name]) => name),
									)}`,
								]
							: [],
				});
			case "dropTable":
				return change(entry.table, `Delete table ${entry.table}`, {
					destructive: true,
				});
			case "renameTable":
				return change(entry.to, `Rename table ${entry.from} to ${entry.to}`);
			case "createIndex": {
				const unique =
					operation.type === "createIndex" && operation.index.unique === true;
				return change(
					entry.table,
					`Create ${unique ? "unique index" : "index"} on ${quote(entry.fields)}`,
				);
			}
			case "dropIndex":
				return change(entry.table, `Delete index ${entry.index}`);
			case "addColumn":
				return change(
					entry.table,
					`Add column ${entry.column}`,
					describeColumn(operation, entry.type, entry.table, entry.column),
				);
			case "modifyColumn":
				return change(
					entry.table,
					`Change column ${entry.column}`,
					describeColumn(operation, entry.type, entry.table, entry.column),
				);
			case "dropColumn":
				return change(entry.table, `Delete column ${entry.column}`, {
					details: ["all its values are deleted"],
					destructive: true,
				});
			case "renameColumn":
				return change(
					entry.table,
					`Rename column ${entry.from} to ${entry.to}`,
				);
			case "fillForeignKey":
				return change(
					entry.table,
					entry.value === null
						? `Set ${entry.column} to null where the record does not exist`
						: `Set ${entry.column} to ${entry.value} where it is missing`,
					{ destructive: true },
				);
			case "fillColumn":
				return change(
					entry.table,
					`Set ${entry.column} to ${JSON.stringify(entry.value)} where it has no value`,
				);
			case "dataTransfer":
				return change(null, entry.description);
			case "raw":
				return change(null, "Run a custom statement", { destructive: true });
		}
	}

	return (operation) =>
		describeOperation(operation).map((entry) => describe(operation, entry));
}
