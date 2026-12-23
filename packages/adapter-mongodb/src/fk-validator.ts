/**
 * MongoDB Foreign Key Validator
 *
 * MongoDB has no FK constraints, so we validate referential integrity
 * manually before insert/update operations.
 *
 * Checks that referenced IDs exist in the target collection.
 */

import type { IdValue } from "@datrix/core";
import type {
	SchemaDefinition,
	FieldDefinition,
	DatrixEntry,
	ISchemaRegistry,
} from "@datrix/core";
import type { MongoClient } from "./mongo-client";
import { throwForeignKeyConstraint } from "@datrix/core";

/**
 * Validate FK references in documents before insert.
 * Throws if any referenced ID does not exist.
 */
export async function validateFkReferences<T extends DatrixEntry>(
	collection: string,
	documents: readonly Record<string, unknown>[],
	client: MongoClient<T>,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	const modelName = schemaRegistry.findModelByTableName(collection);
	if (!modelName) return;
	const schema = schemaRegistry.get(modelName);
	if (!schema) return;

	const fkChecks = collectFkChecks(schema, documents);
	await runFkChecks(fkChecks, collection, client, schemaRegistry);
}

/**
 * Validate FK references in update data.
 * Only checks fields present in the update $set.
 */
export async function validateFkReferencesForUpdate<T extends DatrixEntry>(
	collection: string,
	updateData: Record<string, unknown>,
	client: MongoClient<T>,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	const modelName = schemaRegistry.findModelByTableName(collection);
	if (!modelName) return;
	const schema = schemaRegistry.get(modelName);
	if (!schema) return;

	const fkChecks = collectFkChecks(schema, [updateData]);
	await runFkChecks(fkChecks, collection, client, schemaRegistry);
}

/**
 * Collected FK check: targetTable + set of IDs to verify
 */
interface FkCheck {
	readonly targetTable: string;
	readonly fieldName: string;
	readonly ids: Set<IdValue>;
}

/**
 * Collect all FK fields and their referenced IDs from documents
 */
function collectFkChecks(
	schema: SchemaDefinition,
	documents: readonly Record<string, unknown>[],
): readonly FkCheck[] {
	const checksMap = new Map<string, FkCheck>();

	for (const [fieldName, fieldDef] of Object.entries(schema.fields)) {
		if (!hasReferences(fieldDef)) continue;

		const refs = fieldDef.references!;
		const targetTable = refs.table;
		const key = `${targetTable}:${fieldName}`;

		for (const doc of documents) {
			const value = doc[fieldName];
			if (
				value == null ||
				(typeof value !== "number" && typeof value !== "string")
			)
				continue;

			if (!checksMap.has(key)) {
				checksMap.set(key, { targetTable, fieldName, ids: new Set() });
			}
			checksMap.get(key)!.ids.add(value);
		}
	}

	return [...checksMap.values()];
}

/**
 * Run FK checks: verify all referenced IDs exist
 */
async function runFkChecks<T extends DatrixEntry>(
	checks: readonly FkCheck[],
	collection: string,
	client: MongoClient<T>,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	for (const check of checks) {
		if (check.ids.size === 0) continue;

		const idsArray = [...check.ids];
		const col = client.getCollection(check.targetTable);
		const sessionOpts = client.sessionOptions();

		const existingDocs = await client.execute(
			`fkCheck:${check.targetTable}`,
			() =>
				col
					.find(
						{ id: { $in: idsArray } },
						{ ...sessionOpts, projection: { _id: 0, id: 1 } },
					)
					.toArray(),
		);

		const existingIds = new Set(existingDocs.map((d) => d["id"] as IdValue));
		const missingIds = idsArray.filter((id) => !existingIds.has(id));

		if (missingIds.length > 0) {
			throwForeignKeyConstraint({
				adapter: "mongodb",
				foreignKey: check.fieldName,
				value: missingIds.join(", "),
				targetModel:
					schemaRegistry.findModelByTableName(check.targetTable) ??
					check.targetTable,
				table: collection,
			});
		}
	}
}

/**
 * Type guard for fields with references
 */
function hasReferences(field: FieldDefinition): field is FieldDefinition & {
	references: { table: string; column?: string };
} {
	return (
		"references" in field &&
		field.references != null &&
		typeof field.references === "object" &&
		"table" in field.references
	);
}
