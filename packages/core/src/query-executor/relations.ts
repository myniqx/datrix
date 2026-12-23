/**
 * Relation Processing for Query Executor
 *
 * Strategy: "Resolve-then-link"
 * 1. Execute create/update/delete first (recursive, via executor)
 * 2. Merge created IDs into connect/set arrays
 * 3. Process only ID-based operations (connect/disconnect/set)
 *
 * This prevents duplicate creation when updateMany targets multiple records.
 * create/update run ONCE, then each parent only does ID-based linking.
 */

import {
	QueryRelations,
	NormalizedRelationOperations,
	WhereClause,
} from "../types/core/query-builder";
import { validateData } from "./validation";
import { assignIds } from "../schema/id";
import { DatrixEntry, DatrixRecord, IdValue } from "../types/core/entry";
import { SchemaDefinition } from "../types";
import { QueryRunner } from "../types/adapter";
import { ISchemaRegistry } from "../types/core/schema";

/**
 * Resolved relation operations (mutable, after CUD resolution)
 *
 * After resolveCUD runs, create/update/delete are consumed and
 * their resulting IDs are merged into connect/set.
 * Only ID-based operations remain for per-parent linking.
 */
interface ResolvedRelationOps {
	connect: IdValue[];
	disconnect: IdValue[];
	set: IdValue[] | undefined;
	deleteIds: IdValue[];
}

/**
 * Process all relation operations for a single parent record
 *
 * Called per-parent from executor. By this point, CUD operations
 * should already be resolved via resolveRelationCUD.
 *
 * @param resolvedRelations - Pre-resolved relation ops (ID-based only)
 * @param parentId - Parent record ID
 * @param parentModel - Parent model name
 * @param schema - Parent schema definition
 * @param executor - Query executor
 * @param schemaRegistry - Schema registry
 */
export async function processRelations<T extends DatrixEntry>(
	resolvedRelations: Record<string, ResolvedRelationOps>,
	parentId: IdValue,
	parentModel: string,
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	for (const [fieldName, ops] of Object.entries(resolvedRelations)) {
		await processRelation<T>({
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
 * Executes create/update/delete ONCE, then merges resulting IDs
 * into connect arrays. Returns resolved ops ready for per-parent linking.
 *
 * This is called ONCE before the per-parent loop in executor,
 * preventing duplicate creation when updateMany targets N records.
 *
 * @param relations - Raw relation operations from QueryObject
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
export async function resolveRelationCUD<T extends DatrixEntry>(
	relations: QueryRelations<T>,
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
		};

		// --- Execute CREATE (once) and merge IDs ---
		if (relData.create) {
			// TODO: hasMany + updateMany guard
			// When parent query is updateMany (multiple parents), hasMany create
			// is semantically ambiguous: a child can only belong to one parent.
			// Guard implementation (commented out - enable when needed):
			//
			// if (field.kind === 'hasMany' && parentCount > 1) {
			//   const count = await executor.executeCount(countQuery, parentSchema, { noDispatcher: true });
			//   if (count > 1) {
			//     throw new Error(
			//       `Cannot use create in hasMany relation "${fieldName}" when updating multiple records. ` +
			//       `A hasMany child can only belong to one parent. Use connect instead, ` +
			//       `or narrow your where clause to target a single record.`
			//     );
			//   }
			// }

			// Separate items with nested relations from plain ones
			const plainItems = relData.create.filter((item) => !item.relations);
			const nestedItems = relData.create.filter((item) => item.relations);

			// Bulk insert plain items (no nested relations)
			if (plainItems.length > 0) {
				const validatedBulkData = plainItems.map((item) =>
					validateData<DatrixEntry, false>(
						item.data,
						item.relations,
						relSchema,
						{
							partial: false,
							isCreate: true,
							isRawMode,
						},
					),
				);
				const bulkResult = await runner.executeQuery<DatrixEntry>({
					type: "insert",
					table: relSchema.tableName!,
					data: validatedBulkData,
				});

				for (const created of bulkResult.rows) {
					if (ops.set !== undefined) {
						ops.set.push(created.id);
					} else {
						ops.connect.push(created.id);
					}
				}
			}

			// Items with nested relations must be inserted individually
			for (const createItem of nestedItems) {
				const validatedData = validateData<DatrixEntry, false>(
					createItem.data,
					createItem.relations,
					relSchema,
					{
						partial: false,
						isCreate: true,
						isRawMode,
					},
				);
				const createResult = await runner.executeQuery<DatrixEntry>({
					type: "insert",
					table: relSchema.tableName!,
					data: [validatedData],
				});
				const createdId = createResult.rows[0]!.id;

				// Recursively resolve nested relations
				if (createItem.relations) {
					const nestedResolved = await resolveRelationCUD(
						createItem.relations,
						relSchema,
						runner,
						schemaRegistry,
						isRawMode,
					);
					await processRelations(
						nestedResolved,
						createdId,
						relSchema.name,
						relSchema,
						runner,
						schemaRegistry,
					);
				}

				if (ops.set !== undefined) {
					ops.set.push(createdId);
				} else {
					ops.connect.push(createdId);
				}
			}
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
					const nestedResolved = await resolveRelationCUD(
						nestedRelations,
						relSchema,
						runner,
						schemaRegistry,
						isRawMode,
					);
					for (const updated of updateResult.rows) {
						await processRelations(
							nestedResolved,
							updated.id,
							relSchema.name,
							relSchema,
							runner,
							schemaRegistry,
						);
					}
				}
			}
		}

		// --- Execute DELETE (once) ---
		if (ops.deleteIds.length > 0) {
			await runner.executeQuery<DatrixEntry>({
				type: "delete",
				table: relSchema.tableName!,
				where: { id: { $in: ops.deleteIds } },
			});
		}

		resolved[fieldName] = ops;
	}

	return resolved;
}

/**
 * Process a single relation field (ID-based operations only)
 *
 * At this point, create/update/delete are already resolved.
 * Only connect/disconnect/set remain as ID arrays.
 */
async function processRelation<T extends DatrixEntry>({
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
		const updateData: Partial<DatrixRecord> = {};

		if (ops.connect.length > 0) {
			updateData[foreignKey] = ops.connect[0];
		}
		if (ops.disconnect.length > 0) {
			updateData[foreignKey] = null;
		}
		if (ops.set !== undefined) {
			updateData[foreignKey] = ops.set.length > 0 ? ops.set[0] : null;
		}

		if (Object.keys(updateData).length > 0) {
			await runner.executeQuery({
				table: schema.tableName!,
				type: "update",
				where: { id: parentId },
				data: updateData,
			});
		}
	}

	// hasOne → Update TARGET record's foreign key (FK is on target, singular)
	if (relation.kind === "hasOne") {
		const reverseForeignKey = relation.foreignKey ?? `${parentModel}Id`;
		const relationSchema = schemaRegistry.get(relation.model)!;

		// For hasOne, we need to ensure only one target is linked
		if (ops.connect.length > 0) {
			// First, disconnect any other existing target
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: null },
				where: {
					[reverseForeignKey]: parentId,
					id: { $ne: ops.connect[0] },
				},
			});

			// Then connect the new target (only first one for hasOne)
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: parentId },
				where: { id: ops.connect[0] },
			});
		}

		if (ops.disconnect.length > 0) {
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: null },
				// Records that belong to another parent by now stay with it
				where: {
					id: { $in: ops.disconnect },
					[reverseForeignKey]: parentId,
				},
			});
		}

		if (ops.set !== undefined) {
			// 1. Disconnect current, unless it stays (its FK may be required)
			await runner.executeQuery<T>({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: null } as Partial<T>,
				where: {
					[reverseForeignKey]: parentId,
					...(ops.set.length > 0 && { id: { $ne: ops.set[0] } }),
				} as WhereClause<T>,
			});

			// 2. Connect new one (if any)
			if (ops.set.length > 0) {
				await runner.executeQuery<T>({
					table: relationSchema.tableName!,
					type: "update",
					data: { [reverseForeignKey]: parentId } as Partial<T>,
					where: { id: ops.set[0] } as WhereClause<T>,
				});
			}
		}
	}

	// hasMany → Update TARGET records' foreign key (FK is on target, plural)
	if (relation.kind === "hasMany") {
		const reverseForeignKey = relation.foreignKey ?? `${parentModel}Id`;
		const relationSchema = schemaRegistry.get(relation.model)!;

		if (ops.connect.length > 0) {
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: parentId },
				where: { id: { $in: ops.connect } },
			});
		}

		if (ops.disconnect.length > 0) {
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: null },
				// Records that belong to another parent by now stay with it
				where: {
					id: { $in: ops.disconnect },
					[reverseForeignKey]: parentId,
				},
			});
		}

		if (ops.set !== undefined) {
			// 1. Disconnect current ones that do not stay (their FK may be required)
			await runner.executeQuery({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: null },
				where: {
					[reverseForeignKey]: parentId,
					...(ops.set.length > 0 && { id: { $nin: ops.set } }),
				},
			});

			// 2. Connect new ones
			if (ops.set.length > 0) {
				await runner.executeQuery({
					table: relationSchema.tableName!,
					type: "update",
					data: {
						[reverseForeignKey]: parentId,
					},
					where: {
						id: { $in: ops.set },
					},
				});
			}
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
