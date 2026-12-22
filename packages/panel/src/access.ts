/**
 * What the panel may do with a schema: which ones are read-only and which
 * fields are secret.
 */

import type {
	Datrix,
	FieldDefinition,
	RelationField,
	SchemaDefinition,
} from "@datrix/core";
import { PanelError } from "./errors";
import type { SchemaSource } from "./shared/protocol";

function isSensitiveField(field: FieldDefinition): boolean {
	return (
		field.sensitive === true ||
		(field.type === "array" && isSensitiveField(field.items))
	);
}

/** Names of the secret fields, including the foreign keys of secret relations */
function findSensitiveFields(schema: SchemaDefinition): ReadonlySet<string> {
	const names = new Set<string>();
	for (const [name, field] of Object.entries(schema.fields)) {
		if (!isSensitiveField(field)) continue;
		names.add(name);
		if (field.type === "relation" && field.kind === "belongsTo") {
			names.add(field.foreignKey ?? `${name}Id`);
		}
	}
	return names;
}

export class SchemaAccess {
	private readonly userSchemas: ReadonlySet<string>;
	private readonly sensitive = new Map<string, ReadonlySet<string>>();

	constructor(private readonly datrix: Datrix) {
		this.userSchemas = new Set(datrix.getConfig().schemas.map((s) => s.name));
	}

	find(name: string): SchemaDefinition | undefined {
		return this.datrix.getSchema(name);
	}

	get(name: unknown): SchemaDefinition {
		const schema = typeof name === "string" ? this.find(name) : undefined;
		if (!schema) {
			throw new PanelError(
				`Schema not found: ${String(name)}`,
				"PANEL_SCHEMA_NOT_FOUND",
			);
		}
		return schema;
	}

	source(schema: SchemaDefinition): SchemaSource {
		if (schema._isInternal) return "internal";
		if (schema._isJunctionTable) return "junction";
		return this.userSchemas.has(schema.name) ? "user" : "plugin";
	}

	/** System tables: everything that is not defined in the config's schemas */
	isReadOnly(schema: SchemaDefinition): boolean {
		return this.source(schema) !== "user";
	}

	sensitiveFields(schema: SchemaDefinition): ReadonlySet<string> {
		let names = this.sensitive.get(schema.name);
		if (!names) {
			names = findSensitiveFields(schema);
			this.sensitive.set(schema.name, names);
		}
		return names;
	}

	/**
	 * A hasOne/hasMany relation stores its links in a column of the target. For
	 * a read-only target this is allowed only when the column exists because of
	 * this relation (a `file` field with `multiple`), not when it belongs to the
	 * system table itself (the user of an authentication record).
	 */
	mayLink(relation: RelationField, target: SchemaDefinition): boolean {
		if (relation.kind === "belongsTo" || relation.kind === "manyToMany") {
			return true;
		}
		if (!this.isReadOnly(target)) return true;

		const { foreignKey } = relation;
		const column =
			foreignKey === undefined ? undefined : target.fields[foreignKey];
		if (column?.hidden !== true) return false;
		return !Object.values(target.fields).some(
			(field) =>
				field.type === "relation" &&
				field.kind === "belongsTo" &&
				field.foreignKey === foreignKey,
		);
	}
}
