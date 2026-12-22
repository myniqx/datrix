/** Which field of a form an error of the server belongs to */

import type { PanelField, PanelSchema } from "../../../src/shared/protocol";
import type { RpcError } from "../../../src/shared/protocol";
import { ConnectionError, DatrixRpcError } from "./client";
import type { FieldErrors } from "./form";

export interface FormErrors {
	readonly fields: FieldErrors;
	/** Everything that belongs to no field, shown at the top */
	readonly form: readonly string[];
}

export const NO_ERRORS: FormErrors = { fields: {}, form: [] };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** The field itself, or the relation that is stored in the column `name` */
function findOwner(
	fields: readonly PanelField[],
	name: string,
): PanelField | undefined {
	return (
		fields.find(
			(field) =>
				field.relation?.kind === "belongsTo" &&
				field.relation.foreignKey === name,
		) ?? fields.find((field) => field.name === name)
	);
}

/**
 * Columns of a unique or foreign key violation. Every database tells them in its
 * own words; undefined when they are unknown or belong to another table, which
 * happens when a hook writes there.
 */
export function constraintColumns(
	error: RpcError,
	schema: PanelSchema,
): readonly string[] | undefined {
	const context = isObject(error["context"]) ? error["context"] : {};
	const { table, field, fields, foreignKey, sql, pgDetail } = context;
	const text = (value: unknown) => (typeof value === "string" ? value : "");
	const list = (value: string) =>
		value.split(",").map((name) => name.trim().replace(/^["'`]|["'`]$/g, ""));

	// json
	if (typeof table === "string") {
		if (table !== schema.tableName) return undefined;
		const names = text(field) || text(fields) || text(foreignKey);
		return names ? list(names) : undefined;
	}

	// PostgreSQL and MySQL: the statement names the table
	const statement = /^\s*(?:INSERT\s+INTO|UPDATE)\s+["`]([^"`]+)["`]/i.exec(
		text(sql),
	);
	if (statement) {
		if (statement[1] !== schema.tableName) return undefined;
		const key =
			/^Key \((.+?)\)=/.exec(text(pgDetail)) ??
			/FOREIGN KEY \(([^)]+)\)/.exec(error.message);
		if (key?.[1]) return list(key[1]);
		// Name of the index, which is the column when only that is unique
		const index = /for key '(?:[^'.]+\.)?([^']+)'$/.exec(error.message)?.[1];
		return index === undefined ? undefined : [index];
	}

	// MongoDB
	const duplicate = /collection: \S+?\.(\S+) index: \S+ dup key: \{ (.*)/.exec(
		error.message,
	);
	if (duplicate?.[1] !== schema.tableName) return undefined;
	const names = [...(duplicate[2] ?? "").matchAll(/(?:^|, )([\w$]+): /g)];
	return names.map((match) => match[1] as string);
}

function describe(details: RpcError): string {
	const cause = isObject(details["cause"]) ? details["cause"]["message"] : "";
	return typeof cause === "string" && !details.message.includes(cause)
		? `${details.message} ${cause}`
		: details.message;
}

export function toFormErrors(
	error: unknown,
	schema: PanelSchema,
	fields: readonly PanelField[],
): FormErrors {
	if (error instanceof ConnectionError) {
		return {
			fields: {},
			form: [`${error.message}. Nothing was lost here, try again.`],
		};
	}
	if (!(error instanceof DatrixRpcError)) {
		return {
			fields: {},
			form: [error instanceof Error ? error.message : String(error)],
		};
	}

	const { details } = error;
	const found: Record<string, string[]> = {};
	const form: string[] = [];
	const add = (name: string, message: string) => {
		const [, base = name, index = ""] = /^([^[]+)(\[\d+\])?/.exec(name) ?? [];
		const owner = findOwner(fields, base);
		if (owner) (found[`${owner.name}${index}`] ??= []).push(message);
		else form.push(message);
	};

	const { errors, model } = details;
	const context = isObject(details["context"]) ? details["context"] : {};
	if (
		Array.isArray(errors) &&
		errors.length > 0 &&
		// A hook may have failed to write another schema
		(model === undefined || model === schema.name)
	) {
		for (const item of errors) {
			if (!isObject(item)) continue;
			add(String(item["field"]), String(item["message"]));
		}
	} else if (
		details.code === "PANEL_SENSITIVE_FIELD" &&
		context["schema"] === schema.name
	) {
		add(String(context["field"]), details.message);
	} else if (
		details.code === "ADAPTER_UNIQUE_CONSTRAINT" ||
		details.code === "ADAPTER_FOREIGN_KEY_CONSTRAINT"
	) {
		const columns = constraintColumns(details, schema) ?? [];
		const known = columns.filter((name) => findOwner(fields, name));
		const message =
			details.code === "ADAPTER_FOREIGN_KEY_CONSTRAINT"
				? "The linked record does not exist any more"
				: columns.length > 1
					? `Another record already has this combination of ${columns.join(", ")}`
					: "Another record already has this value";
		for (const name of known) add(name, message);
		if (known.length === 0) form.push(describe(details));
	} else {
		form.push(describe(details));
	}
	return { fields: found, form };
}
