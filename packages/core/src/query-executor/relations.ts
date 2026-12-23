/**
 * Relation Processing for Query Executor
 *
 * Strategy: "Resolve-then-link"
 * 1. Execute create/update first (recursive, via executor)
 * 2. Merge created IDs into connect/set arrays
 * 3. Process only ID-based operations (connect/disconnect/set)
 * Related records are deleted first, except on belongsTo, see writeRelations
 *
 * This prevents duplicate creation when updateMany targets multiple records.
 * create/update run ONCE, then each parent only does ID-based linking.
 */

import {
	QueryRelations,
	NormalizedNestedData,
	NormalizedRelationOperations,
	WhereClause,
} from "../types/core/query-builder";
import { validateData } from "./validation";
import { assignIds } from "../schema/id";
import { throwValidationRequired } from "../validator/errors";
import { DatrixEntry, DatrixRecord, IdValue } from "../types/core/entry";
import { SchemaDefinition } from "../types";
import { QueryRunner } from "../types/adapter";
import { ISchemaRegistry, RelationField } from "../types/core/schema";

/**
 * Resolved relation operations (mutable, after CUD resolution)
 *
 * After resolveCUD runs, create/update are consumed and
 * their resulting IDs are merged into connect/set.
 * Only ID-based operations remain for per-parent linking.
 */
interface ResolvedRelationOps {
	connect: IdValue[];
	disconnect: IdValue[];
	set: IdValue[] | undefined;
	deleteIds: IdValue[];
	deleteLinked: boolean;
}

/**
 * Write the relations of records that were inserted or updated
 *
 * create/update run once, then every parent is linked. belongsTo deletes last:
 * a parent that gets another record in place of a deleted one must not be
 * affected by the `onDelete` rule of its old link.
 */
export async function writeRelations<T extends DatrixEntry>(
	relations: QueryRelations<T>,
	parentIds: readonly IdValue[],
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
): Promise<void> {
	if (parentIds.length === 0) return;

	const resolved = await resolveRelationCUD(
		relations,
		parentIds,
		schema,
		runner,
		schemaRegistry,
		isRawMode,
	);
	for (const parentId of parentIds) {
		await processRelations(
			resolved,
			parentId,
			schema.name,
			schema,
			runner,
			schemaRegistry,
		);
	}
	for (const [fieldName, { deleteIds }] of Object.entries(resolved)) {
		const field = schema.fields[fieldName] as RelationField;
		if (field.kind === "belongsTo") {
			await deleteRecords(deleteIds, schemaRegistry.get(field.model)!, runner);
		}
	}
}

async function deleteRecords(
	ids: readonly IdValue[],
	schema: SchemaDefinition,
	runner: QueryRunner,
): Promise<void> {
	if (ids.length === 0) return;
	await runner.executeQuery<DatrixEntry>({
		type: "delete",
		table: schema.tableName!,
		where: { id: { $in: [...ids] } },
	});
}

/**
 * Create the records new rows belong to, before the rows are inserted: their
 * foreign key can be required.
 *
 * @param keepLinks - Rows can exist already (upsert). Only required relations
 *   are created up front then, and they stay in the relations to write.
 * @returns Foreign keys for the new rows, and the relations left to write
 */
export async function createParents<T extends DatrixEntry>(
	relations: QueryRelations<T> | undefined,
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
	keepLinks = false,
): Promise<{
	foreignKeys: Partial<T>;
	relations: QueryRelations<T> | undefined;
}> {
	const foreignKeys: Record<string, IdValue> = {};
	const left: Record<string, NormalizedRelationOperations<DatrixEntry>> = {};

	for (const [fieldName, value] of Object.entries(relations ?? {})) {
		const relData = value as NormalizedRelationOperations<DatrixEntry>;
		const field = schema.fields[fieldName] as RelationField;
		if (
			field.kind !== "belongsTo" ||
			(!relData.create && !relData.deleteLinked) ||
			(keepLinks && !field.required)
		) {
			left[fieldName] = relData;
			continue;
		}

		const { create, connect, set, disconnect, deleteLinked, ...others } =
			relData;
		const created = await createRelated(
			create ?? [],
			schemaRegistry.get(field.model)!,
			runner,
			schemaRegistry,
			isRawMode,
		);
		const id = created[0] ?? connect?.[0] ?? set?.[0];
		if (id !== undefined) foreignKeys[field.foreignKey!] = id;

		if (keepLinks) {
			left[fieldName] = {
				...others,
				...(deleteLinked && { deleteLinked }),
				...(id !== undefined
					? { connect: [id] }
					: disconnect && { disconnect }),
			};
		} else if (Object.keys(others).length > 0) {
			left[fieldName] = others;
		}
	}

	return {
		foreignKeys: foreignKeys as Partial<T>,
		relations:
			Object.keys(left).length > 0
				? (left as unknown as QueryRelations<T>)
				: undefined,
	};
}

/**
 * Insert related records with their own relations
 *
 * @param foreignKeys - Values every record gets
 * @returns Ids of the new records
 */
async function createRelated(
	items: readonly NormalizedNestedData<DatrixEntry>[],
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
	foreignKeys: Partial<DatrixRecord> = {},
): Promise<IdValue[]> {
	const validate = (item: NormalizedNestedData<DatrixEntry>) =>
		validateData<DatrixEntry, false>(
			{ ...item.data, ...foreignKeys },
			item.relations,
			schema,
			{ partial: false, isCreate: true, isRawMode },
		);
	const insert = async (data: DatrixEntry[]) =>
		(
			await runner.executeQuery<DatrixEntry>({
				type: "insert",
				table: schema.tableName!,
				data,
			})
		).rows.map((row) => row.id as IdValue);

	const plainItems = items.filter((item) => !item.relations);
	const nestedItems = items.filter((item) => item.relations);

	const ids =
		plainItems.length > 0 ? await insert(plainItems.map(validate)) : [];

	// Items with nested relations must be inserted individually
	for (const item of nestedItems) {
		const validated = validate(item);
		const parents = await createParents(
			item.relations,
			schema,
			runner,
			schemaRegistry,
			isRawMode,
		);
		const created = await insert([{ ...validated, ...parents.foreignKeys }]);
		if (parents.relations) {
			await writeRelations(
				parents.relations,
				created,
				schema,
				runner,
				schemaRegistry,
				isRawMode,
			);
		}
		ids.push(...created);
	}
	return ids;
}

/**
 * Clear the foreign key of the records that match
 *
 * A required one cannot be cleared: refused here, because the databases have
 * different errors for it, or none.
 */
async function unlink(
	schema: SchemaDefinition,
	foreignKey: string,
	where: WhereClause<DatrixRecord>,
	runner: QueryRunner,
): Promise<void> {
	const table = schema.tableName!;
	if (!schema.fields[foreignKey]?.required) {
		await runner.executeQuery<DatrixRecord>({
			table,
			type: "update",
			data: { [foreignKey]: null },
			where,
		});
		return;
	}

	const linked = await runner.executeQuery<DatrixRecord>({
		table,
		type: "select",
		select: ["id"],
		where,
		limit: 1,
	});
	if (linked.rows.length > 0) {
		const relation = Object.entries(schema.fields).find(
			([, field]) =>
				field.type === "relation" &&
				field.kind === "belongsTo" &&
				field.foreignKey === foreignKey,
		);
		throwValidationRequired(schema.name, relation?.[0] ?? foreignKey);
	}
}

/**
 * Process all relation operations for a single parent record
 *
 * Called per-parent. By this point, create and update operations
 * should already be resolved via resolveRelationCUD.
 *
 * @param resolvedRelations - Pre-resolved relation ops (ID-based only)
 * @param parentId - Parent record ID
 * @param parentModel - Parent model name
 * @param schema - Parent schema definition
 * @param executor - Query executor
 * @param schemaRegistry - Schema registry
 */
async function processRelations(
	resolvedRelations: Record<string, ResolvedRelationOps>,
	parentId: IdValue,
	parentModel: string,
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	for (const [fieldName, ops] of Object.entries(resolvedRelations)) {
		await processRelation({
			parentId,
			parentModel,
			fieldName,
			ops,
			schema,
			runner,
			schemaRegistry,
		});
	}
}

/**
 * Resolve CUD operations from relation data
 *
 * Executes create/update ONCE, then merges resulting IDs
 * into connect arrays. Returns resolved ops ready for per-parent linking.
 *
 * This is called ONCE before the per-parent loop in executor,
 * preventing duplicate creation when updateMany targets N records.
 *
 * @param relations - Raw relation operations from QueryObject
 * @param parentIds - Records the relations are written for
 * @param schema - Parent schema definition
 * @param executor - Query executor
 * @param schemaRegistry - Schema registry
 * @returns Resolved relation ops per field (ID-based only)
 *
 * @example
 * ```ts
 * // Input:  { tags: { create: [{ data: { name: 'New' } }], connect: [1] } }
 * // Output: { tags: { connect: [1, 42], disconnect: [], set: undefined, deleteIds: [] } }
 * //                          ↑ 42 = newly created tag ID
 * ```
 */
async function resolveRelationCUD<T extends DatrixEntry>(
	relations: QueryRelations<T>,
	parentIds: readonly IdValue[],
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
): Promise<Record<string, ResolvedRelationOps>> {
	const resolved: Record<string, ResolvedRelationOps> = {};

	for (const [fieldName, relationData] of Object.entries(relations)) {
		const relData = relationData as NormalizedRelationOperations<DatrixEntry>;
		const field = schema.fields[fieldName];
		if (!field || field.type !== "relation") {
			continue;
		}

		const relatedModel = field.model;
		const relSchema = schemaRegistry.get(relatedModel)!;

		// Start with existing ID-based ops (copy from readonly)
		const ops: ResolvedRelationOps = {
			connect: relData.connect ? [...relData.connect] : [],
			disconnect: relData.disconnect ? [...relData.disconnect] : [],
			set: relData.set ? [...relData.set] : undefined,
			deleteIds: relData.delete ? [...relData.delete] : [],
			deleteLinked: relData.deleteLinked ?? false,
		};

		// belongsTo deletes after linking, see writeRelations
		if (field.kind !== "belongsTo") {
			await deleteRecords(ops.deleteIds, relSchema, runner);
		}

		// --- Execute CREATE (once) and merge IDs ---
		// With several parents, a hasOne / hasMany child ends up with the last one
		if (relData.create) {
			const foreignKeys: Partial<DatrixRecord> = {};
			if (
				(field.kind === "hasOne" || field.kind === "hasMany") &&
				relSchema.fields[field.foreignKey!]?.required
			) {
				const parentId = parentIds.at(-1)!;
				foreignKeys[field.foreignKey!] = parentId;
				if (field.kind === "hasOne") {
					// The unique foreign key has to be free before the insert
					const current = { [field.foreignKey!]: parentId };
					if (ops.deleteLinked) {
						await runner.executeQuery<DatrixRecord>({
							type: "delete",
							table: relSchema.tableName!,
							where: current,
						});
					} else {
						await unlink(relSchema, field.foreignKey!, current, runner);
					}
				}
			}
			const created = await createRelated(
				relData.create,
				relSchema,
				runner,
				schemaRegistry,
				isRawMode,
				foreignKeys,
			);
			(ops.set ?? ops.connect).push(...created);
		}

		// --- Execute UPDATE (once) ---
		if (relData.update) {
			for (const updateItem of relData.update) {
				const { where, data, relations: nestedRelations } = updateItem;

				const validatedData = validateData<DatrixEntry, true>(
					data,
					nestedRelations,
					relSchema,
					{
						partial: true,
						isCreate: false,
						isRawMode,
					},
				);
				const updateResult = await runner.executeQuery<DatrixEntry>({
					type: "update",
					table: relSchema.tableName!,
					data: validatedData,
					where: where as WhereClause<DatrixEntry>,
				});

				// Resolve nested relations ONCE, then link per updated row.
				// Same contract as bulk insert: one shared nested-relation set is
				// applied to every matched row — no N-query create loops in core.
				if (nestedRelations) {
					await writeRelations(
						nestedRelations,
						updateResult.rows.map((row) => row.id),
						relSchema,
						runner,
						schemaRegistry,
						isRawMode,
					);
				}
			}
		}

		resolved[fieldName] = ops;
	}

	return resolved;
}

/**
 * Process a single relation field (ID-based operations only)
 *
 * At this point, create/update are already resolved.
 * Only connect/disconnect/set remain as ID arrays.
 */
async function processRelation({
	parentId,
	parentModel,
	fieldName,
	ops,
	schema,
	runner,
	schemaRegistry,
}: {
	parentId: IdValue;
	parentModel: string;
	fieldName: string;
	ops: ResolvedRelationOps;
	schema: SchemaDefinition;
	runner: QueryRunner;
	schemaRegistry: ISchemaRegistry;
}): Promise<void> {
	const field = schema.fields[fieldName];
	if (!field || field.type !== "relation") {
		return;
	}

	const relation = field;
	const foreignKey = relation.foreignKey ?? `${fieldName}Id`;

	// belongsTo → Update THIS record's foreign key (FK is on owner)
	if (relation.kind === "belongsTo") {
		let linkedId: IdValue | null | undefined;
		if (ops.deleteLinked) {
			const owner = await runner.executeQuery<DatrixRecord>({
				table: schema.tableName!,
				type: "select",
				select: [foreignKey],
				where: { id: parentId },
			});
			linkedId = owner.rows[0]?.[foreignKey] as IdValue | null | undefined;
		}

		// A new link replaces the old one, so there is nothing left to disconnect
		const newId = ops.connect[0] ?? ops.set?.[0];
		const clears = ops.set !== undefined || ops.disconnect.length > 0;

		if (newId !== undefined || clears) {
			await runner.executeQuery({
				table: schema.tableName!,
				type: "update",
				where: { id: parentId },
				data: { [foreignKey]: newId ?? null },
			});
		}

		if (linkedId != null && linkedId !== newId) {
			await runner.executeQuery<DatrixEntry>({
				table: schemaRegistry.get(relation.model)!.tableName!,
				type: "delete",
				where: { id: linkedId },
			});
		}
	}

	// hasOne / hasMany → Update TARGET records' foreign key (FK is on target)
	if (relation.kind === "hasOne" || relation.kind === "hasMany") {
		const reverseForeignKey = relation.foreignKey ?? `${parentModel}Id`;
		const relationSchema = schemaRegistry.get(relation.model)!;
		const newIds =
			ops.set ?? ops.connect.filter((id) => !ops.disconnect.includes(id));
		const linkedOthers = {
			[reverseForeignKey]: parentId,
			...(newIds.length > 0 && { id: { $nin: newIds } }),
		};

		if (ops.deleteLinked) {
			await runner.executeQuery<DatrixRecord>({
				table: relationSchema.tableName!,
				type: "delete",
				where: linkedOthers,
			});
		}

		// 1. Unlink the current ones, unless they stay (their FK may be required)
		if (
			ops.set !== undefined ||
			(relation.kind === "hasOne" && newIds.length > 0)
		) {
			await unlink(relationSchema, reverseForeignKey, linkedOthers, runner);
		} else if (ops.disconnect.length > 0) {
			// Records that belong to another parent by now stay with it
			await unlink(
				relationSchema,
				reverseForeignKey,
				{ id: { $in: ops.disconnect }, [reverseForeignKey]: parentId },
				runner,
			);
		}

		// 2. Link the new ones
		if (newIds.length > 0) {
			await runner.executeQuery<DatrixRecord>({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: parentId },
				where: { id: { $in: newIds } },
			});
		}
	}

	// manyToMany → Junction table operations
	if (relation.kind === "manyToMany") {
		const junctionTable = relation.through!;
		const junctionSchema = schemaRegistry.get(junctionTable);
		const { sourceFK, targetFK } = resolveJunctionForeignKeys(
			junctionTable,
			parentModel,
			relation.model,
			schemaRegistry,
		);

		// Connect → INSERT INTO junction table (skip existing)
		if (ops.connect.length > 0) {
			const existing = await runner.executeQuery({
				table: junctionTable,
				type: "select",
				select: [targetFK],
				where: {
					[sourceFK]: parentId,
					[targetFK]: { $in: ops.connect },
				},
			});
			const existingIds = new Set(
				existing.rows.map((r) => r[targetFK as keyof DatrixEntry] as IdValue),
			);
			const newIds = ops.connect.filter((id) => !existingIds.has(id));

			if (newIds.length > 0) {
				const rows = newIds.map((targetId) => ({
					[sourceFK]: parentId,
					[targetFK]: targetId,
				}));
				await runner.executeQuery({
					table: junctionTable,
					type: "insert",
					data: junctionSchema ? assignIds(rows, junctionSchema) : rows,
				});
			}
		}

		// Disconnect → DELETE FROM junction table
		if (ops.disconnect.length > 0) {
			await runner.executeQuery<DatrixEntry>({
				table: junctionTable,
				type: "delete",
				where: {
					[sourceFK]: parentId,
					[targetFK]: { $in: ops.disconnect },
				},
			});
		}

		// Set → DELETE all + INSERT new
		if (ops.set !== undefined) {
			// 1. Delete all existing relations for this record
			await runner.executeQuery<DatrixEntry>({
				table: junctionTable,
				type: "delete",
				where: {
					[sourceFK]: parentId,
				},
			});

			// 2. Insert new relations (bulk)
			if (ops.set.length > 0) {
				const rows = ops.set.map((targetId) => ({
					[sourceFK]: parentId,
					[targetFK]: targetId,
				}));
				await runner.executeQuery<DatrixEntry>({
					table: junctionTable,
					type: "insert",
					data: junctionSchema ? assignIds(rows, junctionSchema) : rows,
				});
			}
		}
	}
}

/**
 * Resolve junction-table FK column names from the junction schema.
 *
 * Reads the belongsTo relation fields the registry created on the junction
 * schema instead of recomputing `${model}Id` string templates. This is what
 * makes self-referential manyToMany work: its junction FKs are
 * `source${Model}Id` / `target${Model}Id` and cannot be derived from the
 * model name alone. For self-relations the source field is always registered
 * first, so insertion order disambiguates the two.
 *
 * Falls back to the `${model}Id` convention for custom `through` tables
 * that have no registered schema.
 */
function resolveJunctionForeignKeys(
	junctionTable: string,
	parentModel: string,
	targetModel: string,
	schemaRegistry: ISchemaRegistry,
): { sourceFK: string; targetFK: string } {
	const junctionSchema = schemaRegistry.get(junctionTable);
	if (junctionSchema) {
		const belongsToFields: {
			model: string;
			foreignKey?: string | undefined;
		}[] = [];
		for (const field of Object.values(junctionSchema.fields)) {
			if (field.type === "relation" && field.kind === "belongsTo") {
				belongsToFields.push(field);
			}
		}

		const source =
			parentModel === targetModel
				? belongsToFields[0]
				: belongsToFields.find((f) => f.model === parentModel);
		const target =
			parentModel === targetModel
				? belongsToFields[1]
				: belongsToFields.find((f) => f.model === targetModel);

		if (source?.foreignKey && target?.foreignKey) {
			return { sourceFK: source.foreignKey, targetFK: target.foreignKey };
		}
	}

	return { sourceFK: `${parentModel}Id`, targetFK: `${targetModel}Id` };
}
