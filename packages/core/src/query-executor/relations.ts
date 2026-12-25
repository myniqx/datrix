/**
 * Relation Processing for Query Executor
 *
 * Strategy: "Resolve-then-link"
 * 1. Execute create/update first (recursive, via executor)
 * 2. Merge created IDs into connect/set arrays
 * 3. Process only ID-based operations (connect/disconnect/set)
 * Related records are deleted first, except on belongsTo, see writeRelations
 *
 * update/delete only reach records of the parents, see RelationReach
 *
 * This prevents duplicate creation when updateMany targets multiple records.
 * create/update run ONCE, then the parents only do ID-based linking.
 */

import {
	QueryRelations,
	NormalizedNestedData,
	NormalizedRelationOperations,
	NormalizedRelationUpdate,
	QueryUpdateObject,
	WhereClause,
} from "../types/core/query-builder";
import { validateData } from "./validation";
import { assignIds } from "../schema/id";
import { throwValidationRequired } from "../validator/errors";
import {
	throwRelatedRecordNotLinked,
	throwRelationTargetNotFound,
} from "./error-helper";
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
	/** Records of `connect` / `set` that were inserted with their foreign key */
	keyed: { parentId: IdValue; ids: readonly IdValue[] } | undefined;
	reach: RelationReach;
}

interface ParentState {
	/** Parents this write inserted: no other record can be linked to them */
	inserted?: ReadonlySet<IdValue>;
	/** Foreign keys written with the parents, or only with the inserted ones */
	foreignKeys?: Readonly<Record<string, unknown>>;
	/** Parents with their foreign keys before the write */
	previous?: readonly DatrixRecord[];
}

/** What a belongsTo relation is linked to by a write, undefined for no change */
function newLinkOf({
	connect,
	set,
	disconnect,
}: {
	connect?: readonly IdValue[];
	set?: readonly IdValue[] | undefined;
	disconnect?: readonly IdValue[];
}): IdValue | null | undefined {
	// A new link replaces the old one, so there is nothing left to disconnect
	return (
		connect?.[0] ?? set?.[0] ?? (set || disconnect?.length ? null : undefined)
	);
}

/**
 * A belongsTo record is created after the update, which may match nothing.
 * The records are only read first if a link the update replaces is needed.
 */
export async function updateRecords<T extends DatrixEntry>(
	query: Pick<QueryUpdateObject<T>, "data" | "where" | "relations">,
	schema: SchemaDefinition,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
): Promise<readonly T[]> {
	const table = schema.tableName!;
	const relations = { ...query.relations } as Record<
		string,
		NormalizedRelationOperations<DatrixEntry>
	>;
	const parentFields = Object.keys(relations).flatMap((fieldName) => {
		const field = schema.fields[fieldName] as RelationField;
		return field.kind === "belongsTo" ? [{ fieldName, field }] : [];
	});

	let { where } = query;
	let previous: readonly DatrixRecord[] | undefined;
	if (
		parentFields.some(({ fieldName }) => losesOldLink(relations[fieldName]!))
	) {
		const { rows } = await runner.executeQuery<DatrixRecord>({
			type: "select",
			table,
			select: ["id", ...parentFields.map(({ field }) => field.foreignKey!)],
			...(where !== undefined && { where: where as WhereClause<DatrixRecord> }),
		});
		if (rows.length === 0) return [];
		previous = rows;
		where = {
			id: { $in: rows.map((row) => row.id) },
		} as unknown as WhereClause<T>;

		for (const { fieldName, field } of parentFields) {
			const { create, set, disconnect, ...others } = relations[fieldName]!;
			if (!create?.length) continue;
			const connect = await createRelated(
				create,
				schemaRegistry.get(field.model)!,
				runner,
				schemaRegistry,
				isRawMode,
			);
			relations[fieldName] = { ...others, connect };
		}
	}

	const foreignKeys: Record<string, IdValue | null> = {};
	for (const { fieldName, field } of parentFields) {
		const link = newLinkOf(relations[fieldName]!);
		if (link !== undefined && !relations[fieldName]!.create?.length) {
			foreignKeys[field.foreignKey!] = link;
		}
	}

	const { rows } = await runner.executeQuery<T>({
		type: "update",
		table,
		data: { ...query.data, ...foreignKeys },
		...(where !== undefined && { where }),
	});
	if (query.relations) {
		await writeRelations(
			relations as unknown as QueryRelations<T>,
			rows.map((row) => row.id),
			schema,
			runner,
			schemaRegistry,
			isRawMode,
			{ foreignKeys, ...(previous && { previous }) },
		);
	}
	return rows;
}

function losesOldLink(
	relData: NormalizedRelationOperations<DatrixEntry>,
): boolean {
	const link = newLinkOf(relData);
	if (link === undefined && !relData.create?.length) return false;
	return (
		relData.deleteLinked === true ||
		wantedIds(relData).some((id) => id === undefined || id !== link)
	);
}

/**
 * Write the relations of records that were inserted or updated
 *
 * create/update run once, then the parents are linked. belongsTo deletes last:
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
	state: ParentState = {},
): Promise<void> {
	if (parentIds.length === 0) return;

	const resolved = await resolveRelationCUD(
		relations,
		parentIds,
		schema,
		runner,
		schemaRegistry,
		isRawMode,
		state,
	);
	await linkParents(resolved, parentIds, schema, runner, state);
	for (const [index, parentId] of parentIds.entries()) {
		for (const [fieldName, ops] of Object.entries(resolved)) {
			const field = schema.fields[fieldName] as RelationField;
			if (field.kind !== "manyToMany") {
				await processRelation({
					parentId,
					parentModel: schema.name,
					fieldName,
					ops,
					schema,
					runner,
					schemaRegistry,
					isInserted: state.inserted?.has(parentId) ?? false,
				});
			} else if (index === parentIds.length - 1) {
				await linkManyToMany(
					field,
					ops,
					parentIds,
					state.inserted,
					schema.name,
					runner,
					schemaRegistry,
				);
			}
		}
	}
	for (const [fieldName, ops] of Object.entries(resolved)) {
		const field = schema.fields[fieldName] as RelationField;
		if (field.kind !== "belongsTo") continue;
		const { deleteIds, deleteLinked, reach } = ops;
		await deleteRelated(deleteIds, reach, runner);

		const newId = newLinkOf(ops);
		const replaced = reach.linked.filter((id) => id !== newId);
		if (deleteLinked && replaced.length > 0) {
			await runner.executeQuery<DatrixRecord>({
				type: "delete",
				table: reach.schema.tableName!,
				where: { id: { $in: [...new Set(replaced)] } },
			});
		}
	}
}

async function linkParents(
	resolved: Record<string, ResolvedRelationOps>,
	parentIds: readonly IdValue[],
	schema: SchemaDefinition,
	runner: QueryRunner,
	{ inserted, foreignKeys = {} }: ParentState,
): Promise<void> {
	const links: Record<string, IdValue | null> = {};
	for (const [fieldName, ops] of Object.entries(resolved)) {
		const field = schema.fields[fieldName] as RelationField;
		const link = field.kind === "belongsTo" ? newLinkOf(ops) : undefined;
		if (link !== undefined) links[field.foreignKey!] = link;
	}
	const columns = Object.keys(links);
	const isWritten = columns.every((column) => column in foreignKeys);
	const targets = isWritten
		? parentIds.filter((id) => inserted && !inserted.has(id))
		: parentIds;
	if (columns.length === 0 || targets.length === 0) return;

	await runner.executeQuery<DatrixRecord>({
		type: "update",
		table: schema.tableName!,
		data: links,
		where: { id: { $in: [...targets] } },
	});
}

/**
 * The related records nested `update` and `delete` may touch: those linked to
 * one of the parents before this write, and those this write links.
 *
 * hasOne / hasMany need no extra query, the foreign key is part of the
 * condition. For the other kinds the current links are read once, and only if
 * the write does not name all records as new links itself.
 */
class RelationReach {
	/** Records that were linked, unless none of them is needed */
	linked: readonly IdValue[] = [];

	private constructor(
		readonly parentModel: string,
		readonly fieldName: string,
		readonly schema: SchemaDefinition,
		private readonly ops: Pick<
			ResolvedRelationOps,
			"connect" | "disconnect" | "set"
		>,
		private readonly kind: RelationField["kind"],
		private readonly parentLink: WhereClause<DatrixRecord> | undefined,
	) {}

	static async create(
		fieldName: string,
		relData: NormalizedRelationOperations<DatrixEntry>,
		ops: Pick<ResolvedRelationOps, "connect" | "disconnect" | "set">,
		parentIds: readonly IdValue[],
		schema: SchemaDefinition,
		runner: QueryRunner,
		schemaRegistry: ISchemaRegistry,
		previous: readonly DatrixRecord[] | undefined,
	): Promise<RelationReach> {
		const field = schema.fields[fieldName] as RelationField;
		const parents = { $in: [...parentIds] };
		const isForeign = field.kind === "hasOne" || field.kind === "hasMany";
		const reach = new RelationReach(
			schema.name,
			fieldName,
			schemaRegistry.get(field.model)!,
			ops,
			field.kind,
			isForeign ? { [field.foreignKey!]: parents } : undefined,
		);
		if (isForeign) return reach;

		const idsIn = (rows: readonly DatrixRecord[], column: string) =>
			rows
				.map((row) => row[column] as IdValue | null)
				.filter((id) => id != null);
		if (field.kind === "belongsTo" && previous) {
			reach.linked = idsIn(previous, field.foreignKey!);
			return reach;
		}

		const wanted = wantedIds(relData);
		const added = reach.added;
		if (wanted.every((id) => id !== undefined && added.includes(id))) {
			return reach;
		}

		let table = schema.tableName!;
		let source = "id";
		let target = field.foreignKey!;
		if (field.kind === "manyToMany") {
			table = field.through!;
			({ sourceFK: source, targetFK: target } = resolveJunctionForeignKeys(
				table,
				schema.name,
				field.model,
				schemaRegistry,
			));
		}
		const links = await runner.executeQuery<DatrixRecord>({
			type: "select",
			table,
			select: [target],
			where: {
				[source]: parents,
				...(!wanted.includes(undefined) && {
					[target]: { $in: wanted as IdValue[] },
				}),
			},
		});
		reach.linked = idsIn(links.rows, target);
		return reach;
	}

	/** Records this write links, including created ones as soon as they exist */
	private get added(): readonly IdValue[] {
		const { connect, disconnect, set } = this.ops;
		if (set) return set;
		return this.kind === "belongsTo"
			? connect
			: connect.filter((id) => !disconnect.includes(id));
	}

	/** Adds the limit to a condition */
	limit(where: WhereClause<DatrixRecord>): WhereClause<DatrixRecord> {
		const named = {
			id: { $in: [...new Set([...this.linked, ...this.added])] },
		};
		const { parentLink } = this;
		if (!parentLink) return { $and: [where, named] };
		return {
			$and: [
				where,
				this.added.length > 0 ? { $or: [parentLink, named] } : parentLink,
			],
		};
	}
}

/** Ids nested `update` and `delete` are about, `undefined` for any linked one */
function wantedIds(
	relData: NormalizedRelationOperations<DatrixEntry>,
): readonly (IdValue | undefined)[] {
	return [
		...(relData.delete ?? []),
		...(relData.update ?? []).flatMap(({ where }) => idsOf(where)),
		...(relData.deleteLinked ? [undefined] : []),
	];
}

/** The ids a condition is about, `[undefined]` if it filters by something else */
function idsOf(
	where: WhereClause<DatrixEntry>,
): readonly (IdValue | undefined)[] {
	const id = (where as Record<string, unknown>)["id"];
	const { $eq, $in } = (
		typeof id === "object" && id !== null ? id : { $eq: id }
	) as { $eq?: IdValue | null; $in?: readonly (IdValue | null)[] };
	const ids = ($eq != null ? [$eq] : ($in ?? [])).filter((one) => one !== null);
	return ids.length > 0 ? [...new Set(ids)] : [undefined];
}

/** Deletes records, refused unless all of them are in reach */
async function deleteRelated(
	ids: readonly IdValue[],
	reach: RelationReach,
	runner: QueryRunner,
): Promise<void> {
	if (ids.length === 0) return;
	const { metadata } = await runner.executeQuery<DatrixRecord>({
		type: "delete",
		table: reach.schema.tableName!,
		where: reach.limit({ id: { $in: [...ids] } }),
	});
	if ((metadata.affectedRows ?? 0) < ids.length) {
		throwRelatedRecordNotLinked("delete", reach, ids);
	}
}

/**
 * Updates the records in reach that match, with their own relations. These are
 * shared by all updated records, as in a bulk insert. Refused if the condition names an id
 * that is not in reach; any other condition may match nothing.
 *
 * @param deletedIds - Records the same write has deleted already
 */
async function updateRelated(
	{ where, data, relations }: NormalizedRelationUpdate<DatrixEntry>,
	reach: RelationReach,
	deletedIds: readonly IdValue[],
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
	isRawMode: boolean,
): Promise<void> {
	const rows = await updateRecords<DatrixEntry>(
		{
			data: validateData<DatrixEntry, true>(data, relations, reach.schema, {
				partial: true,
				isCreate: false,
				isRawMode,
			}),
			where: reach.limit(
				where as WhereClause<DatrixRecord>,
			) as WhereClause<DatrixEntry>,
			...(relations && { relations }),
		},
		reach.schema,
		runner,
		schemaRegistry,
		isRawMode,
	);
	const updated = rows.map((row) => row.id as IdValue);

	const left = idsOf(where).filter(
		(id) =>
			id !== undefined && !updated.includes(id) && !deletedIds.includes(id),
	) as IdValue[];
	if (left.length === 0) return;

	// The rest of the condition can have left them out
	if (Object.keys(where).length > 1) {
		const linked = await runner.executeQuery<DatrixRecord>({
			type: "select",
			table: reach.schema.tableName!,
			select: ["id"],
			where: reach.limit({ id: { $in: left } }),
		});
		if (linked.rows.length === left.length) return;
	}
	throwRelatedRecordNotLinked("update", reach, left);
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
			!(
				relData.create ||
				relData.connect ||
				relData.set ||
				relData.deleteLinked
			) ||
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
		const created = await insert([
			{ ...validated, ...parents.foreignKeys, ...foreignKeys },
		]);
		if (parents.relations) {
			await writeRelations(
				parents.relations,
				created,
				schema,
				runner,
				schemaRegistry,
				isRawMode,
				{ inserted: new Set(created) },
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
	{ inserted, previous }: ParentState,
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
		const links = {
			connect: relData.connect ? [...relData.connect] : [],
			disconnect: relData.disconnect ? [...relData.disconnect] : [],
			set: relData.set ? [...relData.set] : undefined,
		};
		const reach = await RelationReach.create(
			fieldName,
			relData,
			links,
			parentIds,
			schema,
			runner,
			schemaRegistry,
			previous,
		);
		const ops: ResolvedRelationOps = {
			...links,
			deleteIds: relData.delete ? [...relData.delete] : [],
			deleteLinked: relData.deleteLinked ?? false,
			keyed: undefined,
			reach,
		};

		// belongsTo deletes after linking, see writeRelations
		if (field.kind !== "belongsTo") {
			await deleteRelated(ops.deleteIds, reach, runner);
		}

		// --- Execute CREATE (once) and merge IDs ---
		// With several parents, a hasOne / hasMany child ends up with the last one
		if (relData.create) {
			const foreignKeys: Partial<DatrixRecord> = {};
			const parentId = parentIds.at(-1)!;
			const isKeyed =
				(field.kind === "hasOne" || field.kind === "hasMany") &&
				relSchema.fields[field.foreignKey!]?.required === true;
			if (isKeyed) {
				foreignKeys[field.foreignKey!] = parentId;
				if (field.kind === "hasOne" && !inserted?.has(parentId)) {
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
			if (isKeyed) ops.keyed = { parentId, ids: created };
		}

		// --- Execute UPDATE (once) ---
		if (relData.update) {
			for (const updateItem of relData.update) {
				await updateRelated(
					updateItem,
					reach,
					field.kind === "belongsTo" ? [] : ops.deleteIds,
					runner,
					schemaRegistry,
					isRawMode,
				);
			}
		}

		resolved[fieldName] = ops;
	}

	return resolved;
}

/**
 * Process a single hasOne / hasMany field of one parent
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
	isInserted,
}: {
	parentId: IdValue;
	parentModel: string;
	fieldName: string;
	ops: ResolvedRelationOps;
	schema: SchemaDefinition;
	runner: QueryRunner;
	schemaRegistry: ISchemaRegistry;
	isInserted: boolean;
}): Promise<void> {
	const field = schema.fields[fieldName];
	if (!field || field.type !== "relation") {
		return;
	}

	const relation = field;

	// hasOne / hasMany → Update TARGET records' foreign key (FK is on target)
	if (relation.kind === "hasOne" || relation.kind === "hasMany") {
		const reverseForeignKey = relation.foreignKey ?? `${parentModel}Id`;
		const relationSchema = schemaRegistry.get(relation.model)!;
		const linkedIds =
			ops.set ?? ops.connect.filter((id) => !ops.disconnect.includes(id));
		const staying = linkedIds.filter((id) => !ops.deleteIds.includes(id));
		const newIds = staying.filter((id) => !ops.keyed?.ids.includes(id));
		const linkedOthers = {
			[reverseForeignKey]: parentId,
			...(staying.length > 0 && { id: { $nin: staying } }),
		};

		// 1. Unlink the current ones, unless they stay (their FK may be required).
		// For a keyed hasOne record this had to happen before its insert.
		const isFree =
			isInserted ||
			(relation.kind === "hasOne" && ops.keyed?.parentId === parentId);
		if (!isFree) {
			if (ops.deleteLinked) {
				await runner.executeQuery<DatrixRecord>({
					table: relationSchema.tableName!,
					type: "delete",
					where: linkedOthers,
				});
			} else if (
				ops.set !== undefined ||
				(relation.kind === "hasOne" && linkedIds.length > 0)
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
		}

		// 2. Link the new ones
		if (newIds.length > 0) {
			const { rows } = await runner.executeQuery<DatrixRecord>({
				table: relationSchema.tableName!,
				type: "update",
				data: { [reverseForeignKey]: parentId },
				where: { id: { $in: newIds } },
			});
			// Every adapter returns the rows that matched, changed or not
			if (rows.length < newIds.length) {
				const found = new Set(rows.map((row) => row.id as IdValue));
				throwRelationTargetNotFound(
					schema,
					fieldName,
					relation.model,
					newIds.filter((id) => !found.has(id)),
				);
			}
		}
	}
}

/** Rows or parents per query: databases limit the parameters of a statement */
const JUNCTION_CHUNK_SIZE = 10_000;

function chunksOf<T>(items: readonly T[]): T[][] {
	const chunks: T[][] = [];
	for (let start = 0; start < items.length; start += JUNCTION_CHUNK_SIZE) {
		chunks.push(items.slice(start, start + JUNCTION_CHUNK_SIZE));
	}
	return chunks;
}

/**
 * Write the junction rows of a manyToMany field for all parents at once
 *
 * @param inserted - Parents that had no links before this field was written
 */
async function linkManyToMany(
	relation: RelationField,
	{ connect, disconnect, set, deleteIds }: ResolvedRelationOps,
	parentIds: readonly IdValue[],
	inserted: ReadonlySet<IdValue> | undefined,
	parentModel: string,
	runner: QueryRunner,
	schemaRegistry: ISchemaRegistry,
): Promise<void> {
	const table = relation.through!;
	const junctionSchema = schemaRegistry.get(table);
	const { sourceFK, targetFK } = resolveJunctionForeignKeys(
		table,
		parentModel,
		relation.model,
		schemaRegistry,
	);

	// An upsert can match the same record more than once
	const parents = [...new Set(parentIds)];
	const existing = parents.filter((id) => !inserted?.has(id));

	const rowChunks = (targetIds: readonly IdValue[]) =>
		chunksOf(
			parents.flatMap((parentId) =>
				targetIds
					.filter((id) => !deleteIds.includes(id))
					.map((targetId) => ({ [sourceFK]: parentId, [targetFK]: targetId })),
			),
		).map((rows) => (junctionSchema ? assignIds(rows, junctionSchema) : rows));
	const unlinkFrom = async (
		sources: readonly IdValue[],
		targets?: readonly IdValue[],
	) => {
		for (const chunk of chunksOf(sources)) {
			await runner.executeQuery<DatrixRecord>({
				table,
				type: "delete",
				where: {
					[sourceFK]: { $in: chunk },
					...(targets && { [targetFK]: { $in: [...targets] } }),
				},
			});
		}
	};

	// Existing links stay
	for (const data of rowChunks(connect)) {
		await runner.executeQuery<DatrixRecord>({
			table,
			type: "upsert",
			data,
			conflictOn: [sourceFK, targetFK],
			update: [],
			noReturning: true,
		});
	}

	if (disconnect.length > 0) {
		const undoesConnect = disconnect.some((id) => connect.includes(id));
		await unlinkFrom(undoesConnect ? parents : existing, disconnect);
	}

	if (set) {
		await unlinkFrom(connect.length > 0 ? parents : existing);
		for (const data of rowChunks(set)) {
			await runner.executeQuery<DatrixRecord>({ table, type: "insert", data });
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
