/**
 * Filters of the table: which ones a field offers, and the `where` clause they
 * make. A filter is kept in the URL as `[field, operator, value]`.
 */

import type { WhereClause } from "@datrix/core";
import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import { findField, findSchema, isToMany, parseId } from "./schema";

export const OPERATORS = {
	contains: "contains",
	is: "is",
	not: "is not",
	starts: "starts with",
	ends: "ends with",
	gt: "greater than",
	gte: "at least",
	lt: "less than",
	lte: "at most",
	on: "on",
	from: "from",
	before: "before",
	null: "is null",
	notNull: "is not null",
} as const;

export type Operator = keyof typeof OPERATORS;

export interface Filter {
	readonly field: string;
	readonly operator: Operator;
	/** Text as it was entered; absent for operators without a value */
	readonly value?: string;
}

/** What the value of a filter is entered with */
export type FilterInput =
	"none" | "text" | "number" | "day" | "datetime" | "choice";

export function needsValue(operator: Operator): boolean {
	return operator !== "null" && operator !== "notNull";
}

/** The first operator is the preselected one. Empty: cannot be filtered. */
export function operatorsFor(
	field: PanelField,
	schemas: readonly PanelSchema[],
): readonly Operator[] {
	if (field.sensitive) return [];
	switch (field.type) {
		case "string":
			return ["contains", "is", "not", "starts", "ends", "null", "notNull"];
		case "number":
			return ["is", "not", "gt", "gte", "lt", "lte", "null", "notNull"];
		case "date":
			return ["on", "from", "before", "null", "notNull"];
		case "boolean":
			return ["is", "null", "notNull"];
		case "enum":
		case "uuid":
			return ["is", "not", "null", "notNull"];
		case "json":
		case "array":
			return ["null", "notNull"];
		case "relation": {
			const target =
				field.relation && findSchema(schemas, field.relation.model);
			if (!target) return [];
			const label = findField(target, target.labelField)?.type;
			return [
				...(label === "string" || label === "enum"
					? (["contains"] as const)
					: []),
				"is",
				// Only these have a column of their own that can be null
				...(field.relation?.kind === "belongsTo"
					? (["null", "notNull"] as const)
					: []),
			];
		}
		default:
			return [];
	}
}

export function filterInput(
	field: PanelField,
	operator: Operator,
): FilterInput {
	if (!needsValue(operator)) return "none";
	switch (field.type) {
		case "number":
			return "number";
		case "date":
			return operator === "on" ? "day" : "datetime";
		case "boolean":
		case "enum":
			return "choice";
		default:
			return "text";
	}
}

export function filterChoices(field: PanelField): readonly string[] {
	return field.type === "boolean" ? ["true", "false"] : (field.values ?? []);
}

/** Entered text as a value of the field, undefined when it is not one */
function parseValue(field: PanelField, text: string): unknown {
	switch (field.type) {
		case "number": {
			const value = Number(text);
			return text.trim() === "" || !Number.isFinite(value) ? undefined : value;
		}
		case "date": {
			const value = new Date(text);
			return Number.isNaN(value.getTime()) ? undefined : value;
		}
		case "boolean":
			return text === "true" ? true : text === "false" ? false : undefined;
		case "enum":
			return field.values?.includes(text) ? text : undefined;
		case "uuid":
			return /^[0-9a-f-]{36}$/i.test(text.trim()) ? text.trim() : undefined;
		default:
			return text;
	}
}

function relationCondition(
	field: PanelField,
	operator: Operator,
	text: string,
	schemas: readonly PanelSchema[],
): unknown {
	const target = field.relation && findSchema(schemas, field.relation.model);
	if (!target) return undefined;
	if (operator === "contains") {
		return text === ""
			? undefined
			: { [target.labelField]: { $icontains: text } };
	}
	const id = parseId(target, text);
	if (id === undefined) return undefined;
	// The short form is the foreign key; the others need the related table
	return field.relation?.kind === "belongsTo" ? id : { id: { $eq: id } };
}

/** The day `text` in the time zone of the browser */
function dayCondition(text: string): unknown {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	if (!match) return undefined;
	const [year, month, day] = match.slice(1).map(Number) as [
		number,
		number,
		number,
	];
	const start = new Date(year, month - 1, day);
	// Not 24 hours on the days the clock changes
	const end = new Date(year, month - 1, day + 1);
	return Number.isNaN(start.getTime()) ? undefined : { $gte: start, $lt: end };
}

const COMPARISONS: Partial<Record<Operator, string>> = {
	contains: "$icontains",
	starts: "$startsWith",
	ends: "$endsWith",
	is: "$eq",
	gt: "$gt",
	gte: "$gte",
	lt: "$lt",
	lte: "$lte",
	from: "$gte",
	before: "$lt",
};

/** undefined when the filter does not fit the schema or its value is invalid */
export function toCondition(
	filter: Filter,
	schema: PanelSchema,
	schemas: readonly PanelSchema[],
): WhereClause | undefined {
	const field = findField(schema, filter.field);
	const { operator, value: text = "" } = filter;
	if (!field || !operatorsFor(field, schemas).includes(operator)) {
		return undefined;
	}
	const { name } = field;
	if (operator === "null") return { [name]: { $null: true } };
	if (operator === "notNull") return { [name]: { $notNull: true } };
	if (text === "" && filterInput(field, operator) !== "text") return undefined;

	if (field.type === "relation") {
		const condition = relationCondition(field, operator, text, schemas);
		return condition === undefined
			? undefined
			: ({ [name]: condition } as WhereClause);
	}
	if (operator === "on") {
		const condition = dayCondition(text);
		return condition === undefined
			? undefined
			: ({ [name]: condition } as WhereClause);
	}

	const value = parseValue(field, text);
	if (value === undefined) return undefined;
	if (operator === "not") {
		// SQL leaves out null here, MongoDB does not. A record without a value is
		// not equal to one either, so it is always included.
		return {
			$or: [{ [name]: { $ne: value } }, { [name]: { $null: true } }],
		} as WhereClause;
	}
	return { [name]: { [COMPARISONS[operator] as string]: value } };
}

/** All conditions have to match. undefined without any. */
export function toWhere(
	conditions: readonly WhereClause[],
): WhereClause | undefined {
	return conditions.length > 1 ? { $and: [...conditions] } : conditions[0];
}

export function isSortable(field: PanelField): boolean {
	return (
		!field.sensitive &&
		!isToMany(field) &&
		!["relation", "json", "array"].includes(field.type)
	);
}
