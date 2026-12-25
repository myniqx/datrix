/**
 * Migration Session
 *
 * Provides a fluent API for managing database migrations.
 * Entry point: datrix.beginMigrate()
 *
 * Features:
 * - Compares current schemas with database state
 * - Detects ambiguous changes (rename vs drop+add)
 * - Interactive resolution for ambiguous cases
 * - Preview and apply migrations
 */

import {
	DatabaseAdapter,
	ExportWriter,
	ImportReader,
	QueryRunner,
	RowSummary,
	OutdatedTextComparison,
} from "../types/adapter";
import {
	SchemaDefinition,
	FieldDefinition,
	IndexDefinition,
	DatrixRecord,
} from "../types/core/schema";
import {
	Migration,
	MigrationOperation,
	DataTransferOperation,
	MigrationFailedError,
	MigrationSystemError,
	SchemaDiff,
	FieldAddedDiff,
	MigrationExecutionResult,
} from "../types/core/migration";
import { IDatrix } from "../types/core";
import { ForgeSchemaDiffer } from "./differ";
import { ForgeMigrationGenerator } from "./generator";
import { ForgeMigrationHistory } from "./history";
import { ForgeMigrationRunner } from "./runner";
import { assignIds, getSchemaIdKind, normalizeIdValue } from "../schema/id";
import type { IdValue } from "../types/core/entry";
import { findOutdatedIndexes } from "../doctor/index-records";
import type { DoctorTable, OutdatedIndex } from "../doctor/types";
import {
	findUnenforcedUnique,
	type UnenforcedUnique,
} from "../doctor/unenforced-unique";
import { assertMigrationSupport } from "./compatibility";
import {
	DataConflict,
	DataConflictAction,
	applyConflictResolutions,
	convertedConflict,
	findDataConflict,
	findDefaultConflict,
	findDuplicateConflict,
	findFilledConflict,
	missingValueConflict,
	unfitValueConflict,
	ROW_SAMPLE_SIZE,
} from "./data-conflicts";
import {
	applyFills,
	checkFieldValue,
	type ColumnFill,
	getRowDefault,
	needsValue,
	relaxDefinition,
	type UniqueColumn,
} from "./missing-values";
import {
	getColumnName,
	getFieldReference,
	getIndexName,
	getIndexSignature,
	isSameReference,
	isUniqueColumn,
	uniqueColumns,
} from "./structure";
import {
	applyTypeChanges,
	type CheckedConstraint,
	checkTypeChanges,
	isTypeChange,
	type TypeChange,
	typeChangeId,
} from "./type-changes";
import {
	findForeignKeyRenames,
	matchJunctionTables,
	renameStoredTables,
	type TableRename,
} from "./renames";
import {
	IdTypeChange,
	IdTypeMigrationResult,
	createIdTypeTransform,
	detectStoredIdType,
	isIdTypeOnlyDiff,
} from "./id-type";

/**
 * Ambiguous change types
 */
export type AmbiguousChangeType =
	| "column_rename_or_replace"
	| "table_rename_or_replace"
	| "fk_column_drop"
	| "junction_table_drop"
	| "junction_table_rename_or_replace"
	| "relation_upgrade_single_to_many"
	| "relation_downgrade_many_to_single"
	| "fk_model_change"
	| "relation_direction_flip";

/**
 * Ambiguous action types
 */
export type AmbiguousActionType =
	| "rename"
	| "drop_and_add"
	| "confirm_drop"
	| "migrate_to_junction"
	| "migrate_first"
	| "fresh_start"
	| "keep_column"
	| "drop_and_recreate";

/**
 * Ambiguous change that requires user input
 */
export interface AmbiguousChange {
	readonly id: string;
	readonly tableName: string;
	readonly type: AmbiguousChangeType;
	readonly removedName: string;
	readonly addedName: string;
	readonly removedDefinition?: FieldDefinition;
	readonly addedDefinition?: FieldDefinition;
	readonly possibleActions: readonly AmbiguousAction[];
	readonly warning?: string;
	readonly affectedRows?: number;
	/**
	 * Once these tables are renamed, the answer is certain and given
	 * automatically. Ask about them first; an answer given before is kept.
	 */
	readonly follows?: readonly TableRename[];
	resolved: boolean;
	resolvedAction?: AmbiguousAction;
}

/**
 * Possible action for ambiguous change
 */
export interface AmbiguousAction {
	readonly type: AmbiguousActionType;
	readonly description: string;
}

/**
 * Migration plan summary
 */
export interface MigrationPlan {
	readonly tablesToCreate: readonly SchemaDefinition[];
	readonly tablesToDrop: readonly string[];
	readonly tablesToAlter: readonly {
		readonly tableName: string;
		readonly changes: readonly SchemaDiff[];
	}[];
	readonly operations: readonly MigrationOperation[];
	readonly hasChanges: boolean;
}

/**
 * Migration Session class
 *
 * Created by datrix.beginMigrate()
 */
export class MigrationSession {
	private readonly datrix: IDatrix;
	private readonly adapter: DatabaseAdapter;
	private readonly differ: ForgeSchemaDiffer;
	private readonly generator: ForgeMigrationGenerator;
	private readonly history: ForgeMigrationHistory;

	private currentSchemas: Map<string, SchemaDefinition> = new Map();
	private databaseSchemas: Map<string, SchemaDefinition> = new Map();
	private differences: SchemaDiff[] = [];
	private _ambiguous: AmbiguousChange[] = [];
	private _idTypeChange: IdTypeChange | null = null;
	private renamedTablesCompared = false;
	private readonly columnRenames: {
		readonly tableName: string;
		readonly to: string;
		readonly oldDefinition: FieldDefinition;
		readonly newDefinition: FieldDefinition;
	}[] = [];
	private conflictResolutions: Map<string, IdValue | null> = new Map();
	/** Values for fields that become required, by `<table>.<column>` */
	private readonly fillValues = new Map<string, unknown>();
	/** Columns whose values that do not fit are cleared */
	private readonly clearedColumns = new Set<string>();
	/** What to write into which rows, as of the last look at the data */
	private fills = new Map<string, ColumnFill>();
	private initialized = false;

	constructor(datrix: IDatrix) {
		this.datrix = datrix;
		this.adapter = datrix.getAdapter();
		this.differ = new ForgeSchemaDiffer();
		this.generator = new ForgeMigrationGenerator();

		const migrationConfig = datrix.getMigrationConfig();
		this.history = new ForgeMigrationHistory(datrix, migrationConfig.modelName);
	}

	/**
	 * Initialize session - load current state from database
	 */
	async initialize(): Promise<void> {
		if (this.initialized) {
			return;
		}

		assertMigrationSupport(this.adapter);

		try {
			// Initialize history table
			await this.history.initialize();

			// Load current schemas from Datrix
			const registry = this.datrix.getSchemas();
			for (const schema of registry.getAll()) {
				// Skip internal migration schema
				if (schema.name.startsWith("_datrix")) {
					continue;
				}
				this.currentSchemas.set(schema.name, schema);
			}

			// Load existing schemas from database
			const tablesResult = await this.adapter.getTables();

			for (const tableName of tablesResult) {
				// Skip internal tables
				if (tableName.startsWith("_datrix")) {
					continue;
				}

				const schemaResult = await this.adapter.getTableSchema(tableName);
				this.databaseSchemas.set(tableName, schemaResult!);
			}

			// Compare schemas
			const oldSchemas: Record<string, SchemaDefinition> = {};
			for (const [name, schema] of this.databaseSchemas) {
				oldSchemas[name] = schema;
			}

			const newSchemas: Record<string, SchemaDefinition> = {};
			for (const [name, schema] of this.currentSchemas) {
				newSchemas[schema.tableName ?? name] = schema;
			}

			const comparison = this.differ.compare(oldSchemas, newSchemas);

			this.differences = [...comparison.differences];

			// idType switch (int ↔ uuid) is a full data rewrite, handled
			// separately from regular schema changes
			const storedIdType = detectStoredIdType(this.databaseSchemas);
			const configIdType = registry.getIdType();
			if (storedIdType !== null && storedIdType !== configIdType) {
				const others = this.differences.filter((d) => !isIdTypeOnlyDiff(d));
				if (others.length > 0) {
					throw new MigrationSystemError(
						`idType changed (${storedIdType} → ${configIdType}) together with ${others.length} other schema change(s). ` +
							`Apply the other schema changes with idType "${storedIdType}" first, then switch idType in a separate migration.`,
						"MIGRATION_ERROR",
					);
				}
				this._idTypeChange = { from: storedIdType, to: configIdType };
				this.differences = [];
				this.initialized = true;
				return;
			}

			// Detect ambiguous changes
			this.detectAmbiguousChanges();

			this.initialized = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new MigrationSystemError(
				`Failed to initialize migration session: ${message}`,
				"MIGRATION_ERROR",
				error,
			);
		}
	}

	/**
	 * Detect ambiguous changes (potential renames, relation changes, etc.)
	 */
	private detectAmbiguousChanges(): void {
		// Group diffs by type and table
		const removedFields = new Map<string, SchemaDiff[]>();
		const addedFields = new Map<string, SchemaDiff[]>();
		const removedTables: SchemaDiff[] = [];
		const addedTables: SchemaDiff[] = [];

		for (const diff of this.differences) {
			if (diff.type === "fieldRemoved") {
				const key = diff.tableName;
				if (!removedFields.has(key)) {
					removedFields.set(key, []);
				}
				removedFields.get(key)!.push(diff);
			} else if (diff.type === "fieldAdded") {
				const key = diff.tableName;
				if (!addedFields.has(key)) {
					addedFields.set(key, []);
				}
				addedFields.get(key)!.push(diff);
			} else if (diff.type === "tableRemoved") {
				removedTables.push(diff);
			} else if (diff.type === "tableAdded") {
				addedTables.push(diff);
			}
		}

		// Collect fieldModified diffs for relation-specific detection
		const modifiedFields = new Map<string, SchemaDiff[]>();
		for (const diff of this.differences) {
			if (diff.type === "fieldModified") {
				const key = diff.tableName;
				if (!modifiedFields.has(key)) {
					modifiedFields.set(key, []);
				}
				modifiedFields.get(key)!.push(diff);
			}
		}

		// Track which diffs are handled by relation detection
		const handledDiffs = new Set<string>();

		// 1. Detect relation type changes (belongsTo ↔ manyToMany)
		this.detectRelationTypeChanges(
			removedFields,
			addedFields,
			removedTables,
			addedTables,
			handledDiffs,
		);

		// 2. Detect junction table renames (through name change, or a model was
		// renamed) - must run before drops
		const possibleRenames = this.findPossibleTableRenames(
			removedTables,
			addedTables,
			handledDiffs,
		);
		this.detectJunctionsOfRenamedModels(
			removedTables,
			addedTables,
			possibleRenames,
			handledDiffs,
		);
		this.detectJunctionTableRenames(removedTables, addedTables, handledDiffs);

		// 3. Detect junction table drops (manyToMany removal)
		this.detectJunctionTableDrops(removedTables, possibleRenames, handledDiffs);

		// 4. Detect relation direction flips (FK moves from one table to another) - before FK drop detection
		this.detectRelationDirectionFlips(removedFields, addedFields, handledDiffs);

		// 5. Detect FK column changes (rename or drop)
		this.detectForeignKeyRenames(
			new Set(addedFields.keys()),
			possibleRenames,
			handledDiffs,
		);
		this.detectFkColumnChanges(removedFields, addedFields, handledDiffs);

		// 6. Detect column renames (generic, non-FK columns)
		this.detectColumnRenames(removedFields, addedFields, handledDiffs);

		// 7. Detect table renames
		this.detectTableRenames(removedTables, addedTables, handledDiffs);

		// 8. Detect FK model changes (belongsTo pointing to different model)
		this.detectFkModelChanges(modifiedFields, possibleRenames, handledDiffs);

		// Certain renames may already be all there is
		this.settle();
	}

	/** Tables that could be renames of each other, before anything is asked */
	private findPossibleTableRenames(
		removedTables: readonly SchemaDiff[],
		addedTables: readonly SchemaDiff[],
		handledDiffs: ReadonlySet<string>,
	): readonly TableRename[] {
		const renames: TableRename[] = [];
		for (const removed of removedTables) {
			if (removed.type !== "tableRemoved") continue;
			const from = removed.tableName;
			if (handledDiffs.has(`table:${from}`) || this.isJunctionTable(from)) {
				continue;
			}
			const added = addedTables.find((diff) => {
				if (diff.type !== "tableAdded" || diff.schema._isJunctionTable) {
					return false;
				}
				const to = diff.schema.tableName ?? diff.schema.name;
				return (
					!handledDiffs.has(`table:${to}`) &&
					!renames.some((rename) => rename.to === to) &&
					this.couldBeTableRename(from, diff.schema)
				);
			});
			if (added?.type !== "tableAdded") continue;
			renames.push({
				from,
				to: added.schema.tableName ?? added.schema.name,
			});
		}
		return renames;
	}

	private isJunctionTable(tableName: string): boolean {
		return this.databaseSchemas.get(tableName)?._isJunctionTable === true;
	}

	/**
	 * Junction tables are named after their models. Compared by what they link:
	 * if both models are renamed, the names have nothing in common.
	 */
	private detectJunctionsOfRenamedModels(
		removedTables: readonly SchemaDiff[],
		addedTables: readonly SchemaDiff[],
		possibleRenames: readonly TableRename[],
		handledDiffs: Set<string>,
	): void {
		for (const removed of removedTables) {
			if (removed.type !== "tableRemoved") continue;
			const from = removed.tableName;
			const oldSchema = this.databaseSchemas.get(from);
			if (!oldSchema?._isJunctionTable || handledDiffs.has(`table:${from}`)) {
				continue;
			}
			for (const added of addedTables) {
				if (added.type !== "tableAdded" || !added.schema._isJunctionTable) {
					continue;
				}
				const to = added.schema.tableName ?? added.schema.name;
				if (handledDiffs.has(`table:${to}`)) continue;
				const follows = matchJunctionTables(
					oldSchema,
					added.schema,
					possibleRenames,
				);
				if (!follows || follows.length === 0) continue;
				handledDiffs.add(`table:${from}`);
				handledDiffs.add(`table:${to}`);
				this.addJunctionRename(from, to, follows);
				break;
			}
		}
	}

	/**
	 * Columns that carry the name of a renamed model. Nothing is asked when it
	 * is certain, i.e. they point at the same table under its new name.
	 */
	private detectForeignKeyRenames(
		tables: ReadonlySet<string>,
		possibleRenames: readonly TableRename[],
		handledDiffs: Set<string>,
	): void {
		const newSchemas = [...this.currentSchemas.values()];
		for (const tableName of tables) {
			const oldSchema = this.databaseSchemas.get(tableName);
			const newSchema = this.findSchemaByTable(tableName);
			if (!oldSchema || !newSchema) continue;
			for (const { from, to, follows } of findForeignKeyRenames(
				oldSchema,
				newSchema,
				this.databaseSchemas,
				newSchemas,
				possibleRenames,
			)) {
				const keys = [`${tableName}.${from}`, `${tableName}.${to}`];
				if (keys.some((key) => handledDiffs.has(key))) continue;
				keys.forEach((key) => handledDiffs.add(key));
				if (follows) {
					this.addColumnRename(tableName, from, to, newSchema.fields[to]!, [
						follows,
					]);
				} else {
					this.applyColumnRename({
						tableName,
						removedName: from,
						addedName: to,
					});
				}
			}
		}
	}

	private addColumnRename(
		tableName: string,
		removedName: string,
		addedName: string,
		addedDefinition: FieldDefinition,
		follows?: readonly TableRename[],
	): void {
		this._ambiguous.push({
			id: `${tableName}.${removedName}->${addedName}`,
			tableName,
			type: "column_rename_or_replace",
			removedName,
			addedName,
			addedDefinition,
			possibleActions: [
				{
					type: "rename",
					description: `Rename column '${removedName}' to '${addedName}' (preserves data)`,
				},
				{
					type: "drop_and_add",
					description: `Drop '${removedName}' and add '${addedName}' (data loss)`,
				},
			],
			resolved: false,
			...(follows && { follows }),
		});
	}

	private addJunctionRename(
		oldName: string,
		newName: string,
		follows?: readonly TableRename[],
	): void {
		this._ambiguous.push({
			id: `junction_rename:${oldName}->${newName}`,
			tableName: oldName,
			type: "junction_table_rename_or_replace",
			removedName: oldName,
			addedName: newName,
			warning:
				"Renaming junction tables may cause issues if referenced elsewhere.",
			possibleActions: [
				{
					type: "rename",
					description: `Rename junction table '${oldName}' to '${newName}' (preserves data)`,
				},
				{
					type: "drop_and_recreate",
					description: `Drop '${oldName}' and create '${newName}' (data loss)`,
				},
			],
			resolved: false,
			...(follows && { follows }),
		});
	}

	/**
	 * Detect relation type changes (belongsTo ↔ manyToMany)
	 */
	private detectRelationTypeChanges(
		removedFields: Map<string, SchemaDiff[]>,
		addedFields: Map<string, SchemaDiff[]>,
		removedTables: SchemaDiff[],
		addedTables: SchemaDiff[],
		handledDiffs: Set<string>,
	): void {
		// belongsTo → manyToMany: FK column removed + junction table added
		for (const [tableName, removed] of removedFields) {
			for (const removedDiff of removed) {
				if (removedDiff.type !== "fieldRemoved") continue;

				// Check if this looks like a FK column (ends with 'Id')
				if (!removedDiff.fieldName.endsWith("Id")) continue;

				const relationName = removedDiff.fieldName.slice(0, -2); // remove 'Id'

				// Look for a new junction table that involves this table
				for (const addedTable of addedTables) {
					if (addedTable.type !== "tableAdded") continue;

					const junctionName =
						addedTable.schema.tableName ?? addedTable.schema.name;

					// Check if junction table name contains both table names
					if (this.isJunctionTableFor(junctionName, tableName, relationName)) {
						const diffKey = `${tableName}.${removedDiff.fieldName}`;
						handledDiffs.add(diffKey);
						handledDiffs.add(`table:${junctionName}`);

						this._ambiguous.push({
							id: `relation_upgrade:${tableName}.${relationName}`,
							tableName,
							type: "relation_upgrade_single_to_many",
							removedName: removedDiff.fieldName,
							addedName: junctionName,
							warning:
								"Existing single relations can be migrated to junction table.",
							possibleActions: [
								{
									type: "migrate_to_junction",
									description: `Migrate existing ${removedDiff.fieldName} values to junction table '${junctionName}' (preserves data)`,
								},
								{
									type: "fresh_start",
									description: `Drop '${removedDiff.fieldName}' and create empty junction table (data loss)`,
								},
							],
							resolved: false,
						});
					}
				}
			}
		}

		// manyToMany → belongsTo: junction table removed + FK column added
		for (const removedTable of removedTables) {
			if (removedTable.type !== "tableRemoved") continue;

			const junctionName = removedTable.tableName;

			// Check if this looks like a junction table
			if (!this.looksLikeJunctionTable(junctionName)) continue;
			if (handledDiffs.has(`table:${junctionName}`)) continue;

			// Look for a new FK column on one of the related tables
			for (const [tableName, added] of addedFields) {
				for (const addedDiff of added) {
					if (addedDiff.type !== "fieldAdded") continue;

					// Resolve relation name and FK column name
					let relationName: string;
					let fkColumnName: string;

					if (
						addedDiff.definition.type === "relation" &&
						addedDiff.definition.kind === "belongsTo"
					) {
						// Relation field: derive FK column from definition
						relationName = addedDiff.definition.model;
						fkColumnName =
							addedDiff.definition.foreignKey ??
							`${addedDiff.definition.model}Id`;
					} else if (addedDiff.fieldName.endsWith("Id")) {
						// Plain FK column (e.g. "tagId")
						relationName = addedDiff.fieldName.slice(0, -2);
						fkColumnName = addedDiff.fieldName;
					} else {
						continue;
					}

					// Check if junction table relates these
					if (this.isJunctionTableFor(junctionName, tableName, relationName)) {
						const diffKey = `table:${junctionName}`;
						if (handledDiffs.has(diffKey)) continue;
						handledDiffs.add(diffKey);
						handledDiffs.add(`${tableName}.${addedDiff.fieldName}`);

						// Mark removed manyToMany relation fields as handled (no DB column)
						const removedForTable = removedFields.get(tableName) ?? [];
						for (const removedDiff of removedForTable) {
							if (removedDiff.type !== "fieldRemoved") continue;
							handledDiffs.add(`${tableName}.${removedDiff.fieldName}`);
						}

						// Remove manyToMany field diffs from differences (no DB column to drop)
						this.differences = this.differences.filter(
							(d) =>
								!(
									d.type === "fieldRemoved" &&
									d.tableName === tableName &&
									!d.fieldName.endsWith("Id")
								),
						);

						this._ambiguous.push({
							id: `relation_downgrade:${tableName}.${relationName}`,
							tableName,
							type: "relation_downgrade_many_to_single",
							removedName: junctionName,
							addedName: fkColumnName,
							warning:
								"Records with multiple relations will lose data! Only first relation will be kept.",
							possibleActions: [
								{
									type: "migrate_first",
									description: `Migrate first relation from '${junctionName}' to '${fkColumnName}' (partial data loss)`,
								},
								{
									type: "fresh_start",
									description: `Drop junction table and create empty '${fkColumnName}' column (full data loss)`,
								},
							],
							resolved: false,
						});
					}
				}
			}
		}
	}

	/**
	 * Detect junction table drops (manyToMany relation removed)
	 */
	private detectJunctionTableDrops(
		removedTables: SchemaDiff[],
		possibleRenames: readonly TableRename[],
		handledDiffs: Set<string>,
	): void {
		for (const removedTable of removedTables) {
			if (removedTable.type !== "tableRemoved") continue;

			const tableName = removedTable.tableName;
			const diffKey = `table:${tableName}`;

			// Skip if already handled by relation type change detection
			if (handledDiffs.has(diffKey)) continue;
			if (possibleRenames.some(({ from }) => from === tableName)) continue;

			// Check if this looks like a junction table
			if (this.looksLikeJunctionTable(tableName)) {
				handledDiffs.add(diffKey);

				this._ambiguous.push({
					id: `junction_drop:${tableName}`,
					tableName,
					type: "junction_table_drop",
					removedName: tableName,
					addedName: "",
					warning: "All relations in this junction table will be lost.",
					possibleActions: [
						{
							type: "confirm_drop",
							description: `Confirm dropping junction table '${tableName}' (data loss)`,
						},
					],
					resolved: false,
				});
			}
		}
	}

	/**
	 * Detect junction table renames (through name change)
	 */
	private detectJunctionTableRenames(
		removedTables: SchemaDiff[],
		addedTables: SchemaDiff[],
		handledDiffs: Set<string>,
	): void {
		for (const removedTable of removedTables) {
			if (removedTable.type !== "tableRemoved") continue;

			const oldName = removedTable.tableName;
			const oldDiffKey = `table:${oldName}`;

			if (handledDiffs.has(oldDiffKey)) continue;
			if (!this.isJunctionTable(oldName)) continue;

			for (const addedTable of addedTables) {
				if (addedTable.type !== "tableAdded") continue;

				const newName = addedTable.schema.tableName ?? addedTable.schema.name;
				const newDiffKey = `table:${newName}`;

				if (handledDiffs.has(newDiffKey)) continue;
				if (!addedTable.schema._isJunctionTable) continue;

				// Check if they have similar structure (both junction tables for same models)
				if (this.couldBeJunctionRename(oldName, newName)) {
					handledDiffs.add(oldDiffKey);
					handledDiffs.add(newDiffKey);

					this.addJunctionRename(oldName, newName);
					break;
				}
			}
		}
	}

	/**
	 * Detect FK column changes (rename or drop)
	 *
	 * Handles:
	 * - FK rename: authorId removed + writerId added → column_rename_or_replace
	 * - FK drop: authorId removed + no new FK added → fk_column_drop
	 */
	private detectFkColumnChanges(
		removedFields: Map<string, SchemaDiff[]>,
		addedFields: Map<string, SchemaDiff[]>,
		handledDiffs: Set<string>,
	): void {
		for (const [tableName, removed] of removedFields) {
			const added = addedFields.get(tableName) ?? [];

			// Get all added FK columns in this table (not yet handled)
			const addedFkColumns = added.filter(
				(d): d is FieldAddedDiff =>
					d.type === "fieldAdded" &&
					d.fieldName.endsWith("Id") &&
					!handledDiffs.has(`${tableName}.${d.fieldName}`),
			);

			for (const removedDiff of removed) {
				if (removedDiff.type !== "fieldRemoved") continue;
				if (!removedDiff.fieldName.endsWith("Id")) continue;

				const removedKey = `${tableName}.${removedDiff.fieldName}`;
				if (handledDiffs.has(removedKey)) continue;

				// Check if there's a new FK column added - could be a rename
				if (addedFkColumns.length > 0) {
					// Find the first unhandled added FK column
					const addedDiff = addedFkColumns.find(
						(d) => !handledDiffs.has(`${tableName}.${d.fieldName}`),
					);

					if (addedDiff && addedDiff.type === "fieldAdded") {
						const addedKey = `${tableName}.${addedDiff.fieldName}`;

						handledDiffs.add(removedKey);
						handledDiffs.add(addedKey);

						this.addColumnRename(
							tableName,
							removedDiff.fieldName,
							addedDiff.fieldName,
							addedDiff.definition,
						);

						continue;
					}
				}

				// No matching added FK column - this is a pure FK drop
				handledDiffs.add(removedKey);

				this._ambiguous.push({
					id: `fk_drop:${tableName}.${removedDiff.fieldName}`,
					tableName,
					type: "fk_column_drop",
					removedName: removedDiff.fieldName,
					addedName: "",
					warning: "All foreign key references will be lost.",
					possibleActions: [
						{
							type: "confirm_drop",
							description: `Confirm dropping FK column '${removedDiff.fieldName}' from '${tableName}' (data loss)`,
						},
					],
					resolved: false,
				});
			}
		}
	}

	/**
	 * Detect potential column renames
	 */
	private detectColumnRenames(
		removedFields: Map<string, SchemaDiff[]>,
		addedFields: Map<string, SchemaDiff[]>,
		handledDiffs: Set<string>,
	): void {
		for (const [tableName, removed] of removedFields) {
			const added = addedFields.get(tableName);
			if (!added) continue;

			for (const removedDiff of removed) {
				if (removedDiff.type !== "fieldRemoved") continue;
				// Has no column that could be renamed, its links are elsewhere
				if (removedDiff.definition.type === "relation") continue;

				const removedKey = `${tableName}.${removedDiff.fieldName}`;
				if (handledDiffs.has(removedKey)) continue;

				for (const addedDiff of added) {
					if (addedDiff.type !== "fieldAdded") continue;

					const addedKey = `${tableName}.${addedDiff.fieldName}`;
					if (handledDiffs.has(addedKey)) continue;

					// Check if could be rename
					if (
						this.couldBeRename(removedDiff.definition, addedDiff.definition)
					) {
						handledDiffs.add(removedKey);
						handledDiffs.add(addedKey);

						this.addColumnRename(
							tableName,
							removedDiff.fieldName,
							addedDiff.fieldName,
							addedDiff.definition,
						);

						// Only match one pair per removed field
						break;
					}
				}
			}
		}
	}

	/**
	 * Detect potential table renames
	 */
	private detectTableRenames(
		removedTables: SchemaDiff[],
		addedTables: SchemaDiff[],
		handledDiffs: Set<string>,
	): void {
		for (const removedDiff of removedTables) {
			if (removedDiff.type !== "tableRemoved") continue;

			const removedKey = `table:${removedDiff.tableName}`;
			if (handledDiffs.has(removedKey)) continue;

			for (const addedDiff of addedTables) {
				if (addedDiff.type !== "tableAdded") continue;

				const addedKey = `table:${addedDiff.schema.tableName ?? addedDiff.schema.name}`;
				if (handledDiffs.has(addedKey)) continue;

				if (this.couldBeTableRename(removedDiff.tableName, addedDiff.schema)) {
					handledDiffs.add(removedKey);
					handledDiffs.add(addedKey);

					this._ambiguous.push({
						id: `table:${removedDiff.tableName}->${addedDiff.schema.name}`,
						tableName: removedDiff.tableName,
						type: "table_rename_or_replace",
						removedName: removedDiff.tableName,
						addedName: addedDiff.schema.name,
						possibleActions: [
							{
								type: "rename",
								description: `Rename table '${removedDiff.tableName}' to '${addedDiff.schema.name}' (preserves data)`,
							},
							{
								type: "drop_and_add",
								description: `Drop '${removedDiff.tableName}' and create '${addedDiff.schema.name}' (data loss)`,
							},
						],
						resolved: false,
					});

					break;
				}
			}
		}
	}

	/**
	 * Detect FK model changes (belongsTo pointing to a different model).
	 * The FK column name stays the same but the referenced model changes.
	 */
	private detectFkModelChanges(
		modifiedFields: Map<string, SchemaDiff[]>,
		possibleRenames: readonly TableRename[],
		handledDiffs: Set<string>,
	): void {
		for (const [tableName, modified] of modifiedFields) {
			const storedFields = this.databaseSchemas.get(tableName)?.fields;
			for (const diff of modified) {
				if (diff.type !== "fieldModified") continue;

				const oldDef = diff.oldDefinition;
				const newDef = diff.newDefinition;

				if (oldDef.type !== "relation" || newDef.type !== "relation") continue;
				if (oldDef.kind !== "belongsTo" || newDef.kind !== "belongsTo")
					continue;
				if (oldDef.model === newDef.model) continue;

				const diffKey = `${tableName}.${diff.fieldName}`;
				if (handledDiffs.has(diffKey)) continue;
				handledDiffs.add(diffKey);

				const fkColumn = newDef.foreignKey ?? `${newDef.model}Id`;

				// The model may just have a new name
				const oldTarget = getFieldReference(
					storedFields?.[oldDef.foreignKey ?? fkColumn],
				)?.table;
				const newTarget = getFieldReference(
					this.findSchemaByTable(tableName)?.fields[fkColumn],
				)?.table;
				if (oldTarget !== undefined && oldTarget === newTarget) continue;
				const rename = possibleRenames.find(
					({ from, to }) => from === oldTarget && to === newTarget,
				);

				this._ambiguous.push({
					id: `fk_model_change:${tableName}.${diff.fieldName}`,
					tableName,
					type: "fk_model_change",
					removedName: oldDef.model,
					addedName: newDef.model,
					warning: `Existing data in '${fkColumn}' will reference '${newDef.model}' instead of '${oldDef.model}'. Ensure data integrity before migrating.`,
					possibleActions: [
						{
							type: "keep_column",
							description: `Keep column '${fkColumn}' as-is and change the referenced model (data may be inconsistent)`,
						},
						{
							type: "drop_and_recreate",
							description: `Drop '${fkColumn}' and recreate it (data loss)`,
						},
					],
					resolved: false,
					...(rename && { follows: [rename] }),
				});
			}
		}
	}

	/**
	 * Detect relation direction flips.
	 * A hasOne/hasMany FK is removed from one table and an equivalent FK
	 * is added to another table — the relation ownership is flipping sides.
	 *
	 * Pattern: fieldRemoved (FK column on tableA) + fieldAdded (FK column on tableB)
	 * where both columns represent the same logical relation but point in
	 * opposite directions.
	 */
	private detectRelationDirectionFlips(
		removedFields: Map<string, SchemaDiff[]>,
		addedFields: Map<string, SchemaDiff[]>,
		handledDiffs: Set<string>,
	): void {
		for (const [removedTable, removed] of removedFields) {
			for (const removedDiff of removed) {
				if (removedDiff.type !== "fieldRemoved") continue;
				if (!removedDiff.fieldName.endsWith("Id")) continue;

				const removedKey = `${removedTable}.${removedDiff.fieldName}`;
				if (handledDiffs.has(removedKey)) continue;

				// Look for a new FK column on a different table
				for (const [addedTable, added] of addedFields) {
					if (addedTable === removedTable) continue;

					for (const addedDiff of added) {
						if (addedDiff.type !== "fieldAdded") continue;
						if (!addedDiff.fieldName.endsWith("Id")) continue;

						const addedKey = `${addedTable}.${addedDiff.fieldName}`;
						if (handledDiffs.has(addedKey)) continue;

						// Check if these two FK columns are related to the same models
						// removedTable has a FK pointing to some model (ends with Id)
						// addedTable has a new FK pointing to some model
						// They're a direction flip if one points to the other's table
						const removedModelHint = removedDiff.fieldName.slice(0, -2);
						const addedModelHint = addedDiff.fieldName.slice(0, -2);

						const removedTableBase = this.singularize(removedTable);
						const addedTableBase = this.singularize(addedTable);

						const isFlip =
							removedModelHint === addedTableBase ||
							addedModelHint === removedTableBase;

						if (isFlip) {
							handledDiffs.add(removedKey);
							handledDiffs.add(addedKey);

							this._ambiguous.push({
								id: `direction_flip:${removedTable}.${removedDiff.fieldName}->${addedTable}.${addedDiff.fieldName}`,
								tableName: removedTable,
								type: "relation_direction_flip",
								removedName: `${removedTable}.${removedDiff.fieldName}`,
								addedName: `${addedTable}.${addedDiff.fieldName}`,
								warning: `Relation direction is changing. '${removedDiff.fieldName}' on '${removedTable}' will be replaced by '${addedDiff.fieldName}' on '${addedTable}'. Existing relation data will be lost.`,
								possibleActions: [
									{
										type: "drop_and_recreate",
										description: `Drop '${removedDiff.fieldName}' from '${removedTable}' and add '${addedDiff.fieldName}' to '${addedTable}' (data loss)`,
									},
								],
								resolved: false,
							});

							break;
						}
					}
				}
			}
		}
	}

	/**
	 * Check if table name looks like a junction table
	 */
	private looksLikeJunctionTable(tableName: string): boolean {
		// Junction tables typically have underscore: post_tag, category_post, etc.
		return tableName.includes("_") && !tableName.startsWith("_");
	}

	/**
	 * Check if junction table is for given table and relation
	 */
	private isJunctionTableFor(
		junctionName: string,
		tableName: string,
		relationName: string,
	): boolean {
		const parts = junctionName.split("_");
		if (parts.length !== 2) return false;

		// Junction table should contain both model names (singular form)
		const singularTable = this.singularize(tableName);
		const singularRelation = relationName.toLowerCase();

		const containsTable = parts.some(
			(p) => p === singularTable || p === tableName.toLowerCase(),
		);
		const containsRelation = parts.some(
			(p) => p === singularRelation || p === this.pluralize(singularRelation),
		);

		return containsTable && containsRelation;
	}

	/**
	 * Check if two junction tables could be a rename
	 */
	private couldBeJunctionRename(oldName: string, newName: string): boolean {
		const oldParts = new Set(oldName.split("_"));
		const newParts = new Set(newName.split("_"));

		// At least one part should be common
		let commonParts = 0;
		for (const part of oldParts) {
			if (newParts.has(part)) commonParts++;
		}

		return commonParts >= 1;
	}

	/**
	 * Simple singularize helper
	 */
	private singularize(word: string): string {
		if (word.endsWith("ies")) {
			return word.slice(0, -3) + "y";
		}
		if (word.endsWith("es")) {
			return word.slice(0, -2);
		}
		if (word.endsWith("s") && !word.endsWith("ss")) {
			return word.slice(0, -1);
		}
		return word;
	}

	/**
	 * Simple pluralize helper
	 */
	private pluralize(word: string): string {
		if (word.endsWith("y")) {
			return word.slice(0, -1) + "ies";
		}
		if (
			word.endsWith("s") ||
			word.endsWith("x") ||
			word.endsWith("ch") ||
			word.endsWith("sh")
		) {
			return word + "es";
		}
		return word + "s";
	}

	/**
	 * Check if field change could be a rename
	 */
	private couldBeRename(
		oldDef: FieldDefinition | undefined,
		newDef: FieldDefinition,
	): boolean {
		// Only offer rename when type and nullability match — otherwise it is
		// a plain drop+add and must not block auto-migration with an ambiguity
		if (!oldDef) return false;
		if (oldDef.type !== newDef.type) return false;
		return (oldDef.required ?? false) === (newDef.required ?? false);
	}

	/**
	 * Check if table change could be a rename
	 *
	 * Excludes common system fields (id, createdAt, updatedAt) from comparison
	 * to focus on user-defined fields only.
	 */
	private couldBeTableRename(
		oldTableName: string,
		newSchema: SchemaDefinition,
	): boolean {
		const oldSchema = this.databaseSchemas.get(oldTableName);
		if (!oldSchema) return false;

		// Exclude system fields from comparison
		const systemFields = new Set(["id", "createdAt", "updatedAt"]);

		const oldFields = new Set(
			Object.keys(oldSchema.fields).filter((f) => !systemFields.has(f)),
		);
		const newFields = new Set(
			Object.keys(newSchema.fields).filter((f) => !systemFields.has(f)),
		);

		// Need at least 1 user-defined field to compare
		if (oldFields.size === 0 || newFields.size === 0) {
			return false;
		}

		// Count common fields
		let commonFields = 0;
		for (const field of oldFields) {
			if (newFields.has(field)) {
				commonFields++;
			}
		}

		// Need at least 70% of fields to match by name (stricter threshold)
		const totalUniqueFields = new Set([...oldFields, ...newFields]).size;
		const fieldNameSimilarity = commonFields / totalUniqueFields;

		if (fieldNameSimilarity < 0.7) {
			return false;
		}

		// Also check field count similarity
		const countSimilarity =
			Math.min(oldFields.size, newFields.size) /
			Math.max(oldFields.size, newFields.size);

		return countSimilarity > 0.7;
	}

	/**
	 * Get tables to create
	 */
	get tablesToCreate(): readonly SchemaDefinition[] {
		return this.differences
			.filter((d) => d.type === "tableAdded")
			.map(
				(d) => (d as { type: "tableAdded"; schema: SchemaDefinition }).schema,
			);
	}

	/**
	 * Get tables to drop
	 */
	get tablesToDrop(): readonly string[] {
		return this.differences
			.filter((d) => d.type === "tableRemoved")
			.map((d) => (d as { type: "tableRemoved"; tableName: string }).tableName);
	}

	/**
	 * Get tables to alter
	 */
	get tablesToAlter(): readonly {
		tableName: string;
		changes: readonly SchemaDiff[];
	}[] {
		const alterations = new Map<string, SchemaDiff[]>();

		for (const diff of this.differences) {
			if (
				diff.type === "fieldAdded" ||
				diff.type === "fieldRemoved" ||
				diff.type === "fieldModified" ||
				diff.type === "indexAdded" ||
				diff.type === "indexRemoved"
			) {
				const tableName = diff.tableName;
				if (!alterations.has(tableName)) {
					alterations.set(tableName, []);
				}
				alterations.get(tableName)!.push(diff);
			}
		}

		return Array.from(alterations.entries()).map(([tableName, changes]) => ({
			tableName,
			changes,
		}));
	}

	/**
	 * Get ambiguous changes that need resolution
	 */
	get ambiguous(): readonly AmbiguousChange[] {
		return this._ambiguous.filter((a) => !a.resolved);
	}

	/**
	 * Check if there are unresolved ambiguous changes
	 */
	hasUnresolvedAmbiguous(): boolean {
		return this._ambiguous.some((a) => !a.resolved);
	}

	/**
	 * Resolve an ambiguous change
	 */
	resolveAmbiguous(id: string, action: AmbiguousActionType): void {
		const ambiguous = this._ambiguous.find((a) => a.id === id);
		if (!ambiguous) {
			throw new MigrationSystemError(
				`Ambiguous change '${id}' not found`,
				"MIGRATION_ERROR",
			);
		}

		const selectedAction = ambiguous.possibleActions.find(
			(a) => a.type === action,
		);
		if (!selectedAction) {
			throw new MigrationSystemError(
				`Invalid action '${action}' for ambiguous change '${id}'`,
				"MIGRATION_ERROR",
			);
		}

		if (ambiguous.resolved) {
			if (ambiguous.resolvedAction?.type === action) return;
			throw new MigrationSystemError(
				`Ambiguous change '${id}' is already resolved as '${ambiguous.resolvedAction?.type}'`,
				"MIGRATION_ERROR",
			);
		}

		ambiguous.resolved = true;
		ambiguous.resolvedAction = selectedAction;

		// Update differences based on resolution
		this.applyResolution(ambiguous, action);
		this.settle();
	}

	/**
	 * Draw the conclusions from the answers so far: changes that follow from a
	 * renamed table, and, once everything is answered, what else is different in
	 * the renamed tables. The latter can raise new questions.
	 */
	private settle(): void {
		for (const change of this._ambiguous) {
			if (change.resolved || !change.follows) continue;
			const isCertain = change.follows.every(({ from, to }) =>
				this.differences.some(
					(d) => d.type === "tableRenamed" && d.from === from && d.to === to,
				),
			);
			if (!isCertain) continue;
			this.resolveAmbiguous(
				change.id,
				change.type === "fk_model_change" ? "keep_column" : "rename",
			);
			return;
		}
		if (this.hasUnresolvedAmbiguous()) return;
		this.compareRenamedTables();
		if (this.hasUnresolvedAmbiguous()) return;
		this.compareRenamedColumns();
	}

	/** Until now, renamed tables were only compared by name */
	private compareRenamedTables(): void {
		if (this.renamedTablesCompared) return;
		this.renamedTablesCompared = true;
		const renames = this.differences.filter((d) => d.type === "tableRenamed");
		if (renames.length === 0) return;

		const stored = renameStoredTables(this.databaseSchemas, renames);
		const { differences } = this.differ.compare(
			Object.fromEntries(stored),
			Object.fromEntries(
				[...this.currentSchemas.values()].map((schema) => [
					schema.tableName ?? schema.name,
					schema,
				]),
			),
		);
		const removed = new Map<string, SchemaDiff[]>();
		const added = new Map<string, SchemaDiff[]>();
		const modified = new Map<string, SchemaDiff[]>();
		const groups = {
			fieldRemoved: removed,
			fieldAdded: added,
			fieldModified: modified,
		};
		for (const { to } of renames) {
			this.databaseSchemas.set(to, stored.get(to)!);
			for (const diff of differences) {
				if (
					!("tableName" in diff) ||
					diff.type === "tableRemoved" ||
					diff.tableName !== to
				) {
					continue;
				}
				this.differences.push(diff);
				const group = groups[diff.type as keyof typeof groups];
				group?.set(to, [...(group.get(to) ?? []), diff]);
			}
		}

		const handledDiffs = new Set<string>();
		this.detectForeignKeyRenames(new Set(added.keys()), [], handledDiffs);
		this.detectFkColumnChanges(removed, added, handledDiffs);
		this.detectColumnRenames(removed, added, handledDiffs);
		this.detectFkModelChanges(modified, [], handledDiffs);
	}

	/**
	 * A foreign key that was renamed can point at another table than before.
	 * Other changes of a renamed column are left to the next migration.
	 */
	private compareRenamedColumns(): void {
		const renames = this.differences.filter((d) => d.type === "tableRenamed");
		for (const {
			tableName,
			to,
			oldDefinition,
			newDefinition,
		} of this.columnRenames.splice(0)) {
			const references = getFieldReference(oldDefinition);
			const target = renames.find((d) => d.from === references?.table)?.to;
			const current = (
				target === undefined
					? oldDefinition
					: { ...oldDefinition, references: { ...references, table: target } }
			) as FieldDefinition;
			if (
				isSameReference(
					getFieldReference(current),
					getFieldReference(newDefinition),
				)
			) {
				continue;
			}
			this.differences.push({
				type: "fieldModified",
				tableName,
				fieldName: to,
				oldDefinition: current,
				newDefinition,
			});
		}
	}

	/**
	 * Find schema changes the existing rows do not allow, e.g. a required
	 * field added to a table that already has rows, or a field that becomes
	 * unique while two rows have the same value. Read-only.
	 *
	 * An answer can raise another conflict, e.g. when the value for the empty
	 * rows is taken in a unique column, so call it again after resolving.
	 * `getPlan()` is complete only after this.
	 *
	 * Call it once ambiguous changes are resolved. Conflicts already resolved
	 * with `resolveDataConflict()` are left out; `apply()` refuses to start
	 * while any other remains.
	 */
	async findDataConflicts(): Promise<readonly DataConflict[]> {
		if (this.hasUnresolvedAmbiguous()) {
			throw new MigrationSystemError(
				"Cannot check existing data with unresolved ambiguous changes",
				"MIGRATION_ERROR",
			);
		}

		const conflicts: DataConflict[] = [...(await this.findMissingValues())];
		const unanswered = new Set(conflicts.map(({ id }) => id));
		const converted = await this.findTypeConflicts(unanswered);
		conflicts.push(...converted.conflicts);
		const filled = await this.findFilledConflicts(
			unanswered,
			converted.checked,
		);
		conflicts.push(...filled.conflicts);
		for (const diff of this.differences) {
			const found = [
				await this.findForeignKeyConflict(diff),
				await this.findUniqueConflict(diff, filled.checked),
			];
			for (const conflict of found) {
				// A renamed column can be modified as well
				if (conflict && !conflicts.some(({ id }) => id === conflict.id)) {
					conflicts.push(conflict);
				}
			}
		}
		return conflicts;
	}

	/**
	 * Rows without a value for a field that becomes required. A default is
	 * written into them without asking, as adapters do when they add a column.
	 */
	private async findMissingValues(): Promise<readonly DataConflict[]> {
		this.fills = new Map();
		const conflicts: DataConflict[] = [];
		const tableRows = new Map<string, RowSummary>();
		for (const diff of this.differences) {
			if (diff.type !== "fieldAdded" && diff.type !== "fieldModified") continue;
			const { tableName, fieldName } = diff;
			const isAdded = diff.type === "fieldAdded";
			const definition = isAdded ? diff.definition : diff.newDefinition;
			if (!needsValue(definition)) continue;
			if (!isAdded && diff.oldDefinition.required) continue;
			const rowDefault = getRowDefault(definition);
			if (isAdded && rowDefault !== undefined) continue;

			const table = this.currentTableName(tableName);
			const known = isAdded ? tableRows.get(table) : undefined;
			const emptyRows =
				known ??
				(await this.adapter.findRows!(
					table,
					isAdded
						? { kind: "all" }
						: {
								kind: "null",
								column:
									this.currentColumnName(tableName, fieldName) ?? fieldName,
							},
					ROW_SAMPLE_SIZE,
				));
			if (isAdded) tableRows.set(table, emptyRows);
			if (emptyRows.count === 0) continue;

			const id = `${tableName}.${fieldName}`;
			const conflict = missingValueConflict(
				tableName,
				fieldName,
				definition,
				this.findSchemaByTable(tableName),
				emptyRows,
			);
			const value =
				rowDefault ??
				(conflict.possibleActions.length > 0
					? this.fillValues.get(id)
					: undefined);
			if (value === undefined) {
				conflicts.push(conflict);
				continue;
			}
			this.fills.set(id, {
				value,
				all: isAdded,
				sensitive: definition.sensitive === true,
				relaxes:
					!isAdded &&
					this.differ.isFieldModified(
						diff.oldDefinition,
						relaxDefinition(definition),
					),
			});
		}
		return conflicts;
	}

	/**
	 * Unique fields and indexes with a column that gets values: rows can become
	 * equal, also if the constraint itself does not change.
	 *
	 * @param unanswered - Columns whose value is not known yet
	 * @returns ids of all constraints that were checked, besides the conflicts
	 */
	private async findFilledConflicts(
		unanswered: ReadonlySet<string>,
		converted: ReadonlySet<string>,
	): Promise<{
		readonly conflicts: readonly DataConflict[];
		readonly checked: ReadonlySet<string>;
	}> {
		const written = this.writtenValues();
		const conflicts: DataConflict[] = [];
		const checked = new Set(converted);
		if (written.size === 0) return { conflicts, checked };
		for (const schema of this.currentSchemas.values()) {
			const tableName = schema.tableName ?? schema.name;
			const currentTable = this.currentTableName(tableName);
			for (const { columns, removed } of this.uniqueConstraints(
				schema,
				written,
			)) {
				const id = `unique:${tableName}.${columns.map(({ name }) => name).join("+")}`;
				if (
					checked.has(id) ||
					!columns.some(({ fill }) => fill) ||
					columns.some(({ name }) => unanswered.has(`${tableName}.${name}`)) ||
					// One value for a new column: see findDefaultConflict
					(columns.length === 1 && columns[0]!.fill?.all)
				) {
					continue;
				}
				checked.add(id);
				const conflict = await findFilledConflict(this.adapter, {
					tableName,
					currentTable,
					columns,
					schema,
					removed,
				});
				if (conflict) conflicts.push(conflict);
			}
		}
		return { conflicts, checked };
	}

	/** Values this migration writes into rows, by `<table>.<column>` */
	private writtenValues(): ReadonlyMap<
		string,
		NonNullable<UniqueColumn["fill"]>
	> {
		const written = new Map<string, NonNullable<UniqueColumn["fill"]>>(
			this.fills,
		);
		for (const diff of this.differences) {
			if (diff.type !== "fieldAdded" || diff.definition.type === "relation") {
				continue;
			}
			const id = `${diff.tableName}.${diff.fieldName}`;
			const value =
				this.conflictResolutions.get(id) ?? getRowDefault(diff.definition);
			if (value !== undefined && !written.has(id)) {
				written.set(id, { value, all: true });
			}
		}
		return written;
	}

	/** Unique fields and indexes of a table, before and after the migration */
	private uniqueConstraints(
		schema: SchemaDefinition,
		written: ReadonlyMap<string, NonNullable<UniqueColumn["fill"]>>,
	): readonly {
		readonly columns: readonly (UniqueColumn & { readonly name: string })[];
		readonly removed: boolean;
	}[] {
		const tableName = schema.tableName ?? schema.name;
		const names = Object.keys(schema.fields);
		const columnOf = (name: string) => ({
			name,
			current: this.currentColumnName(tableName, name),
			fill: written.get(`${tableName}.${name}`),
		});
		const stored = this.databaseSchemas.get(this.currentTableName(tableName));
		return [
			...uniqueColumns(schema).map((columns) => ({
				columns: columns.map(columnOf),
				removed: false,
			})),
			// Still there while the values are written. MongoDB cannot drop an
			// index in between.
			...(stored ? uniqueColumns(stored) : []).map((columns) => ({
				columns: columns.map((current) =>
					columnOf(
						names.find(
							(name) => this.currentColumnName(tableName, name) === current,
						) ?? current,
					),
				),
				removed: true,
			})),
		];
	}

	/** Columns whose values may not fit, by `<table>.<column>` */
	private typeChanges(): ReadonlyMap<string, TypeChange> {
		const changes = new Map<string, TypeChange>();
		for (const diff of this.differences) {
			if (
				diff.type !== "fieldModified" ||
				!isTypeChange(diff.fieldName, diff.oldDefinition, diff.newDefinition)
			) {
				continue;
			}
			const { tableName, oldDefinition, newDefinition } = diff;
			const change = {
				tableName,
				column: diff.fieldName,
				oldDefinition,
				newDefinition,
			};
			changes.set(typeChangeId(change), change);
		}
		return changes;
	}

	/** SQL databases have a type for every column */
	private get hasFixedColumns(): boolean {
		return this.adapter.inspector?.getColumns !== undefined;
	}

	/**
	 * Values that do not fit the new type of their field, or are equal once they
	 * are converted although they have to be unique.
	 *
	 * @param unanswered - Columns whose empty rows have no value yet
	 * @returns also the ids of all unique constraints that were checked
	 */
	private async findTypeConflicts(unanswered: ReadonlySet<string>): Promise<{
		readonly conflicts: readonly DataConflict[];
		readonly checked: ReadonlySet<string>;
	}> {
		const conflicts: DataConflict[] = [];
		const checked = new Set<string>();
		const changes = this.typeChanges();
		if (changes.size === 0) return { conflicts, checked };
		const written = this.writtenValues();

		for (const tableName of new Set(
			[...changes.values()].map((change) => change.tableName),
		)) {
			const schema = this.findSchemaByTable(tableName);
			const columns = [...changes.values()]
				.filter((change) => change.tableName === tableName)
				.map((change) => ({
					name: change.column,
					current:
						this.currentColumnName(tableName, change.column) ?? change.column,
					change,
				}));

			const constraints: CheckedConstraint[] = [];
			for (const constraint of schema
				? this.uniqueConstraints(schema, written)
				: []) {
				const names = constraint.columns.map(({ name }) => name);
				const id = `unique:${tableName}.${names.join("+")}`;
				if (
					checked.has(id) ||
					!names.some((name) => changes.has(`${tableName}.${name}`))
				) {
					continue;
				}
				// The old constraint goes away together with the old column
				if (constraint.removed && this.hasFixedColumns) continue;
				checked.add(id);
				if (names.some((name) => unanswered.has(`${tableName}.${name}`))) {
					continue;
				}
				constraints.push({
					removed: constraint.removed,
					columns: constraint.columns.map((column) => ({
						...column,
						change: changes.get(`${tableName}.${column.name}`),
					})),
				});
			}

			const { unfit, duplicates } = await checkTypeChanges(
				this.adapter,
				this.currentTableName(tableName),
				columns,
				constraints,
				ROW_SAMPLE_SIZE,
			);
			for (const { name, change } of columns) {
				const found = unfit.get(name);
				if (!found || this.clearedColumns.has(typeChangeId(change))) continue;
				conflicts.push(unfitValueConflict(change, found.rows, found.values));
			}
			constraints.forEach((constraint, i) => {
				const found = duplicates[i]!;
				if (found.count === 0) return;
				conflicts.push(
					convertedConflict(
						tableName,
						constraint.columns.map(({ name }) => name),
						schema,
						constraint.removed,
						found,
					),
				);
			});
		}
		return { conflicts, checked };
	}

	private indexesOf({ tableName, column }: TypeChange): {
		readonly current: readonly string[];
		readonly kept: readonly IndexDefinition[];
	} {
		const withColumn = (schema: SchemaDefinition | undefined) =>
			(schema?.indexes ?? []).filter(({ fields }) => fields.includes(column));
		const stored = withColumn(this.databaseSchemas.get(tableName));
		const signatures = new Set(stored.map(getIndexSignature));
		return {
			current: stored.map((index) => getIndexName(tableName, index)),
			kept: withColumn(this.findSchemaByTable(tableName)).filter((index) =>
				signatures.has(getIndexSignature(index)),
			),
		};
	}

	/**
	 * Unique fields and indexes the database does not enforce, although nothing
	 * is left to migrate: versions up to 0.3.2 did not always create the index.
	 * `diagnose()` tells more and repairs them. Read-only, and looks at indexes
	 * only.
	 */
	async findUnenforcedUnique(): Promise<readonly UnenforcedUnique[]> {
		const { inspector } = this.adapter;
		return inspector
			? findUnenforcedUnique(inspector, this.recordedTables())
			: [];
	}

	/**
	 * Indexes of older versions that do not help with `orderBy`. `diagnose()`
	 * repairs them. Read-only, and looks at indexes only.
	 */
	async findOutdatedIndexes(): Promise<readonly OutdatedIndex[]> {
		const { inspector } = this.adapter;
		const tables = this.recordedTables().filter(
			({ stored }) => stored.indexes?.length,
		);
		if (!inspector?.getSortIndexes || tables.length === 0) return [];
		try {
			const physical = await inspector.getSortIndexes(
				tables.map(({ name }) => name),
			);
			return tables.flatMap(({ name: table, stored }) =>
				findOutdatedIndexes(stored, physical.get(table) ?? []).map(
					({ existing }) => ({ table, name: existing.name }),
				),
			);
		} catch {
			// Sorting is only slower, which must not stop a migration
			return [];
		}
	}

	private recordedTables(): readonly DoctorTable[] {
		return [...this.currentSchemas.values()].flatMap((schema) => {
			const name = schema.tableName ?? schema.name;
			const stored = this.databaseSchemas.get(name);
			return stored ? [{ name, schema, stored }] : [];
		});
	}

	/**
	 * Tables that still compare text the way older versions created them.
	 * `diagnose()` repairs them. Read-only, and never looks at the rows.
	 */
	async findOutdatedText(): Promise<readonly OutdatedTextComparison[]> {
		return (await this.adapter.inspector?.textComparison?.findOutdated()) ?? [];
	}

	private async findForeignKeyConflict(
		diff: SchemaDiff,
	): Promise<DataConflict | null> {
		if (diff.type !== "fieldAdded" && diff.type !== "fieldModified") {
			return null;
		}
		const newDefinition =
			diff.type === "fieldAdded" ? diff.definition : diff.newDefinition;
		const references = getFieldReference(newDefinition);
		if (
			!references ||
			this.conflictResolutions.has(`${diff.tableName}.${diff.fieldName}`)
		) {
			return null;
		}

		const target = this.currentTableName(references.table);
		return findDataConflict(this.adapter, {
			tableName: diff.tableName,
			column: diff.fieldName,
			currentTable: this.currentTableName(diff.tableName),
			currentColumn:
				this.currentColumnName(diff.tableName, diff.fieldName) ??
				diff.fieldName,
			...(diff.type === "fieldModified" && {
				oldDefinition: diff.oldDefinition,
			}),
			newDefinition,
			schema: this.findSchemaByTable(diff.tableName),
			currentTarget: (await this.adapter.tableExists(target)) ? target : null,
		});
	}

	private async findUniqueConflict(
		diff: SchemaDiff,
		checked: ReadonlySet<string>,
	): Promise<DataConflict | null> {
		if (diff.type === "fieldAdded") {
			return isUniqueColumn(diff.definition)
				? findDefaultConflict(
						this.adapter,
						diff.tableName,
						this.currentTableName(diff.tableName),
						diff.fieldName,
						diff.definition,
					)
				: null;
		}

		const schema =
			"tableName" in diff ? this.findSchemaByTable(diff.tableName) : undefined;
		let columns: readonly string[];
		if (diff.type === "fieldModified") {
			// Also if it was unique before: the database may not have enforced it
			// (see doctor's check for unique fields), but the change will
			if (!isUniqueColumn(diff.newDefinition)) return null;
			columns = [diff.fieldName];
		} else if (diff.type === "fieldRenamed") {
			const stored = this.databaseSchemas.get(diff.tableName);
			if (!isUniqueColumn(stored?.fields[diff.from])) return null;
			columns = [diff.to];
		} else if (diff.type === "indexAdded" && diff.index.unique) {
			columns = diff.index.fields.map((name) =>
				getColumnName(schema?.fields, name),
			);
		} else {
			return null;
		}

		if (
			"tableName" in diff &&
			checked.has(`unique:${diff.tableName}.${columns.join("+")}`)
		) {
			return null;
		}
		const currentColumns = columns.map((column) =>
			this.currentColumnName(diff.tableName, column),
		);
		// A column that is still to be added has no values yet
		if (currentColumns.includes(null)) return null;
		return findDuplicateConflict(this.adapter, {
			tableName: diff.tableName,
			currentTable: this.currentTableName(diff.tableName),
			columns,
			currentColumns: currentColumns as string[],
			schema,
		});
	}

	/**
	 * Decide what happens to the rows of a data conflict. The rows are changed
	 * by `apply()`, together with the column.
	 *
	 * @param recordId - For `assign`: id of an existing record in the
	 *   conflict's target table
	 * @param value - For `fill`: a value the field accepts
	 */
	async resolveDataConflict(
		conflict: DataConflict,
		action: "set_null",
	): Promise<void>;
	async resolveDataConflict(
		conflict: DataConflict,
		action: "assign",
		recordId: IdValue,
	): Promise<void>;
	async resolveDataConflict(
		conflict: DataConflict,
		action: "fill",
		value: unknown,
	): Promise<void>;
	async resolveDataConflict(
		conflict: DataConflict,
		action: DataConflictAction,
		value?: unknown,
	): Promise<void> {
		if (
			conflict.kind === "duplicate" ||
			!conflict.possibleActions.includes(action)
		) {
			throw new MigrationSystemError(
				`Invalid action '${action}' for data conflict '${conflict.id}'`,
				"MIGRATION_ERROR",
			);
		}
		if (conflict.kind === "unfit_value") {
			this.clearedColumns.add(typeChangeId(conflict));
			return;
		}
		if (conflict.kind === "missing_value") {
			const { id, definition, column } = conflict;
			checkFieldValue(value, definition, column);
			this.fillValues.set(id, value);
			return;
		}
		if (action === "set_null") {
			this.conflictResolutions.set(conflict.id, null);
			return;
		}

		const targetSchema = this.findSchemaByTable(conflict.targetTable);
		const id = targetSchema
			? normalizeIdValue(value, getSchemaIdKind(targetSchema))
			: undefined;
		const found =
			id !== undefined &&
			(await this.adapter.findRows!(
				this.currentTableName(conflict.targetTable),
				{ kind: "id", id },
				1,
			));
		if (id === undefined || !found || found.count === 0) {
			throw new MigrationSystemError(
				`'${conflict.targetTable}' has no record with id '${String(value)}'`,
				"VALIDATION_ERROR",
			);
		}
		this.conflictResolutions.set(conflict.id, id);
	}

	private findSchemaByTable(tableName: string): SchemaDefinition | undefined {
		return [...this.currentSchemas.values()].find(
			(schema) => (schema.tableName ?? schema.name) === tableName,
		);
	}

	/** Name a table has right now, before a pending rename */
	private currentTableName(tableName: string): string {
		for (const diff of this.differences) {
			if (diff.type === "tableRenamed" && diff.to === tableName) {
				return diff.from;
			}
		}
		return tableName;
	}

	/** Name a column has right now, or null if it is still to be added */
	private currentColumnName(tableName: string, column: string): string | null {
		for (const diff of this.differences) {
			if (!("tableName" in diff) || diff.tableName !== tableName) continue;
			if (diff.type === "fieldAdded" && diff.fieldName === column) return null;
			if (diff.type === "fieldRenamed" && diff.to === column) return diff.from;
		}
		return column;
	}

	/**
	 * Apply resolution - update differences based on chosen action
	 */
	private applyResolution(
		ambiguous: AmbiguousChange,
		action: AmbiguousActionType,
	): void {
		switch (ambiguous.type) {
			case "column_rename_or_replace":
				if (action === "rename") {
					this.applyColumnRename(ambiguous);
				}
				// drop_and_add: keep original diffs
				break;

			case "table_rename_or_replace":
				if (action === "rename") {
					this.applyTableRename(ambiguous);
				}
				// drop_and_add: keep original diffs
				break;

			case "junction_table_rename_or_replace":
				if (action === "rename") {
					this.applyTableRename(ambiguous);
				}
				// drop_and_recreate: keep original diffs
				break;

			case "fk_column_drop":
			case "junction_table_drop":
				// confirm_drop: keep original diffs (just confirming)
				break;

			case "relation_upgrade_single_to_many":
				if (action === "migrate_to_junction") {
					// TODO: Add data migration operation
					// For now, keep original diffs but mark for data migration
				}
				// fresh_start: keep original diffs (no data migration)
				break;

			case "relation_downgrade_many_to_single":
				// Diffs (addColumn FK + dropTable junction) are kept for operation generation.
				// Data transfer is injected by injectDataTransferOperations.
				break;

			case "fk_model_change":
				if (action === "drop_and_recreate") {
					this.applyFkColumnRecreate(ambiguous);
				}
				// keep_column: the FK column diff only re-points the constraint
				break;

			case "relation_direction_flip":
				// drop_both_and_recreate: keep original diffs
				break;
		}
	}

	/**
	 * Apply column rename - replace drop+add with rename
	 */
	private applyColumnRename(
		ambiguous: Pick<AmbiguousChange, "tableName" | "removedName" | "addedName">,
	): void {
		const { tableName, removedName: from, addedName: to } = ambiguous;
		const find = (type: "fieldRemoved" | "fieldAdded", fieldName: string) =>
			this.differences.find(
				(d): d is Extract<SchemaDiff, { definition: FieldDefinition }> =>
					d.type === type &&
					d.tableName === tableName &&
					d.fieldName === fieldName,
			)?.definition;
		const oldDefinition = find("fieldRemoved", from);
		const newDefinition = find("fieldAdded", to);
		if (oldDefinition && newDefinition) {
			this.columnRenames.push({ tableName, to, oldDefinition, newDefinition });
		}

		// Remove the fieldRemoved, fieldAdded, and related fieldModified diffs
		this.differences = this.differences.filter((d) => {
			if (
				d.type === "fieldRemoved" &&
				d.tableName === ambiguous.tableName &&
				d.fieldName === ambiguous.removedName
			) {
				return false;
			}
			if (
				d.type === "fieldAdded" &&
				d.tableName === ambiguous.tableName &&
				d.fieldName === ambiguous.addedName
			) {
				return false;
			}
			// Remove relation fieldModified that references the same FK rename
			if (
				d.type === "fieldModified" &&
				d.tableName === ambiguous.tableName &&
				d.oldDefinition.type === "relation" &&
				d.newDefinition.type === "relation"
			) {
				const oldFK =
					d.oldDefinition.foreignKey ?? `${d.oldDefinition.model}Id`;
				const newFK =
					d.newDefinition.foreignKey ?? `${d.newDefinition.model}Id`;
				if (oldFK === ambiguous.removedName && newFK === ambiguous.addedName) {
					return false;
				}
			}
			return true;
		});

		// Other changes, e.g. a new index, use the new name. The table may have to
		// be renamed first.
		const position = this.differences.filter(
			(d) => d.type === "tableRenamed",
		).length;
		this.differences.splice(position, 0, {
			type: "fieldRenamed",
			tableName,
			from,
			to,
		});
	}

	/**
	 * Replace the FK column of a re-targeted belongsTo with a drop + add,
	 * so values pointing at the old model don't survive.
	 */
	private applyFkColumnRecreate(ambiguous: AmbiguousChange): void {
		const { tableName } = ambiguous;
		const relationName = ambiguous.id.slice(
			`fk_model_change:${tableName}.`.length,
		);
		const relation = this.differences.find(
			(d) =>
				d.type === "fieldModified" &&
				d.tableName === tableName &&
				d.fieldName === relationName,
		);
		if (
			relation?.type !== "fieldModified" ||
			relation.newDefinition.type !== "relation"
		) {
			return;
		}
		const column = relation.newDefinition.foreignKey;

		// Dropping a column drops its indexes too — rebuild the ones that stay
		const removed = new Set(
			this.differences.flatMap((d) =>
				d.type === "indexRemoved" && d.tableName === tableName
					? [d.indexName]
					: [],
			),
		);
		const keptIndexes = (
			this.databaseSchemas.get(tableName)?.indexes ?? []
		).filter(
			(index) =>
				(index.fields.includes(relationName) ||
					(column !== undefined && index.fields.includes(column))) &&
				!removed.has(getIndexName(tableName, index)),
		);

		this.differences = this.differences.flatMap((d): SchemaDiff[] => {
			if (
				d.type !== "fieldModified" ||
				d.tableName !== tableName ||
				d.fieldName !== column
			) {
				return [d];
			}
			return [
				...keptIndexes.map((index): SchemaDiff => ({
					type: "indexRemoved",
					tableName,
					indexName: getIndexName(tableName, index),
				})),
				{
					type: "fieldRemoved",
					tableName,
					fieldName: d.fieldName,
					definition: d.oldDefinition,
				},
				{
					type: "fieldAdded",
					tableName,
					fieldName: d.fieldName,
					definition: d.newDefinition,
				},
				...keptIndexes.map((index): SchemaDiff => ({
					type: "indexAdded",
					tableName,
					index,
				})),
			];
		});
	}

	/**
	 * Whether a modified FK column would be unchanged if its old reference
	 * already pointed at the new table name.
	 */
	private isReferenceRenameOnly(
		diff: Extract<SchemaDiff, { type: "fieldModified" }>,
		oldTable: string,
	): boolean {
		const { oldDefinition, newDefinition } = diff;
		const oldRef = getFieldReference(oldDefinition);
		const newRef = getFieldReference(newDefinition);
		if (!oldRef || !newRef || oldRef.table !== oldTable) return false;
		return !this.differ.isFieldModified(
			{
				...oldDefinition,
				references: { ...oldRef, table: newRef.table },
			} as FieldDefinition,
			newDefinition,
		);
	}

	/**
	 * Apply table rename - replace drop+add with rename
	 */
	private applyTableRename(ambiguous: AmbiguousChange): void {
		// `addedName` is the model name — the physical table may be named otherwise
		const added = this.differences.find(
			(d) => d.type === "tableAdded" && d.schema.name === ambiguous.addedName,
		);
		const newTable =
			(added?.type === "tableAdded" ? added.schema.tableName : undefined) ??
			ambiguous.addedName;

		// Remove tableRemoved and tableAdded diffs
		this.differences = this.differences.filter((d) => {
			if (d.type === "tableRemoved" && d.tableName === ambiguous.removedName) {
				return false;
			}
			if (d.type === "tableAdded" && d.schema.name === ambiguous.addedName) {
				return false;
			}
			// FK columns whose only change is the renamed target: the constraint
			// follows the rename in the database and renameTable patches `_datrix`
			if (
				d.type === "fieldModified" &&
				this.isReferenceRenameOnly(d, ambiguous.removedName)
			) {
				return false;
			}
			return true;
		});

		// Rename first: other operations may add foreign keys to the new name
		this.differences.unshift({
			type: "tableRenamed",
			from: ambiguous.removedName,
			to: newTable,
		});
	}

	/**
	 * Check if there are any changes to apply
	 */
	hasChanges(): boolean {
		return this.differences.length > 0 || this._idTypeChange !== null;
	}

	/**
	 * Pending idType switch (int ↔ uuid), or null.
	 *
	 * When set, the session has no regular schema changes: apply it with
	 * `applyIdTypeChange()` instead of `apply()`.
	 */
	get idTypeChange(): IdTypeChange | null {
		return this._idTypeChange;
	}

	/**
	 * Convert every id, foreign key and junction row to the configured idType.
	 *
	 * Flow: export the whole database to `io.backup` (the caller keeps it as a
	 * restorable backup) → read it back through `io.openBackup()` → rewrite ids
	 * in creation order → import with the current schemas (drops and recreates
	 * the managed tables).
	 *
	 * @returns old → new id mapping per table, for external references
	 */
	async applyIdTypeChange(io: {
		readonly backup: ExportWriter;
		readonly openBackup: () => ImportReader;
	}): Promise<IdTypeMigrationResult> {
		const change = this._idTypeChange;
		if (!change) {
			throw new MigrationSystemError(
				"No pending idType change",
				"MIGRATION_ERROR",
			);
		}

		await this.adapter.exportData(io.backup);

		const targets = new Map<string, SchemaDefinition>();
		for (const schema of this.currentSchemas.values()) {
			targets.set(schema.tableName ?? schema.name, schema);
		}

		const { reader, result } = await createIdTypeTransform(
			io.openBackup(),
			targets,
			change,
		);
		await this.adapter.importData(reader);

		this._idTypeChange = null;
		return result();
	}

	/**
	 * Get migration plan
	 */
	getPlan(): MigrationPlan {
		if (this.hasUnresolvedAmbiguous()) {
			throw new MigrationSystemError(
				"Cannot generate plan with unresolved ambiguous changes",
				"MIGRATION_ERROR",
			);
		}

		const operations = this.injectDataTransferOperations(
			applyFills(
				applyConflictResolutions(
					applyTypeChanges(
						this.generator.generateOperations(this.differences),
						this.typeChanges(),
						{
							fixedColumns: this.hasFixedColumns,
							cleared: this.clearedColumns,
							indexesOf: (change) => this.indexesOf(change),
						},
					),
					this.conflictResolutions,
				),
				this.fills,
			),
		);

		return {
			tablesToCreate: this.tablesToCreate,
			tablesToDrop: this.tablesToDrop,
			tablesToAlter: this.tablesToAlter,
			operations,
			hasChanges: this.hasChanges(),
		};
	}

	/**
	 * Apply migrations
	 */
	async apply(): Promise<readonly MigrationExecutionResult[]> {
		if (this._idTypeChange) {
			throw new MigrationSystemError(
				`Pending idType change (${this._idTypeChange.from} → ${this._idTypeChange.to}) must be applied with applyIdTypeChange()`,
				"MIGRATION_ERROR",
			);
		}

		if (this.hasUnresolvedAmbiguous()) {
			throw new MigrationSystemError(
				"Cannot apply migrations with unresolved ambiguous changes",
				"MIGRATION_ERROR",
			);
		}

		if (!this.hasChanges()) {
			return [];
		}

		const conflicts = await this.findDataConflicts();
		if (conflicts.length > 0) {
			throw new MigrationSystemError(
				`Existing data does not allow this migration, nothing was changed. ` +
					conflicts.map((c) => `${c.tableName}: ${c.message}`).join(". ") +
					`. Run "datrix migrate" interactively to resolve, or correct the rows first.`,
				"MIGRATION_ERROR",
			);
		}

		const timestamp = Date.now();
		const migration: Migration = {
			metadata: {
				name: `migration_${timestamp}`,
				version: timestamp.toString(),
				description: "Auto-generated migration",
				timestamp,
			},
			operations: this.getPlan().operations,
		};

		// Create runner and execute
		const runner = new ForgeMigrationRunner(this.adapter, this.history, [
			migration,
		]);

		const results = await runner.runPending();

		// Throw on failure so callers don't silently ignore migration errors
		const failed = results.find((r) => r.status === "failed");
		if (failed) {
			const errorMessage =
				failed.error instanceof Error
					? failed.error.message
					: String(failed.error ?? "Unknown migration error");
			throw new MigrationFailedError(
				`Migration failed: ${errorMessage}`,
				failed,
			);
		}

		return results;
	}

	/**
	 * Resolve the two FK column names of a junction schema.
	 *
	 * `own` is the FK referencing `referencedTable`, `other` is the opposite
	 * side. Reading them from the schema (instead of re-deriving
	 * `singularize(table) + "Id"`) keeps them aligned with the registry's
	 * `${ModelName}Id` convention, including self-relation junctions.
	 */
	private resolveJunctionFkColumns(
		junctionSchema: SchemaDefinition,
		referencedTable: string,
	): { own: string; other: string } {
		let own: string | undefined;
		let other: string | undefined;

		for (const [name, def] of Object.entries(junctionSchema.fields)) {
			const references = (def as { references?: { table?: string } })
				.references;
			if (!references?.table) continue;

			if (references.table === referencedTable && own === undefined) {
				own = name;
			} else {
				other = name;
			}
		}

		if (!own || !other) {
			throw new MigrationSystemError(
				`Cannot resolve junction FK columns for '${junctionSchema.tableName ?? junctionSchema.name}' (referenced table: '${referencedTable}')`,
				"MIGRATION_ERROR",
			);
		}

		return { own, other };
	}

	/**
	 * Inject data transfer operations into the migration operation list.
	 *
	 * For each resolved ambiguous change with a data migration action,
	 * inserts a dataTransfer step at the correct position:
	 * - migrate_to_junction: after createTable(junction), before dropColumn(fkCol)
	 * - migrate_first: after addColumn(fkCol), before dropTable(junction)
	 */
	private injectDataTransferOperations(
		operations: readonly MigrationOperation[],
	): readonly MigrationOperation[] {
		const result: MigrationOperation[] = [...operations];

		for (const ambiguous of this._ambiguous) {
			if (!ambiguous.resolved) continue;

			if (ambiguous.resolvedAction?.type === "migrate_to_junction") {
				const sourceFkCol = ambiguous.removedName; // e.g. "categoryId"
				const junctionTable = ambiguous.addedName; // e.g. "category_post"
				const sourceTable = ambiguous.tableName; // e.g. "posts"

				// Find insert position: after createTable(junction)
				const createIdx = result.findIndex(
					(op) =>
						op.type === "createTable" &&
						(op.schema.tableName ?? op.schema.name) === junctionTable,
				);

				// Find drop position: before alterTable(sourceTable) that drops fkCol
				const dropIdx = result.findIndex(
					(op) =>
						op.type === "alterTable" &&
						op.tableName === sourceTable &&
						op.operations.some(
							(o) => o.type === "dropColumn" && o.column === sourceFkCol,
						),
				);

				if (createIdx === -1 || dropIdx === -1) continue;

				// FK column names come from the junction schema being created,
				// not from table-name heuristics
				const createOp = result[createIdx];
				if (createOp?.type !== "createTable") continue;
				// The operation itself may lack references that close a circle
				const { own: sourceJunctionFkCol, other: targetJunctionFkCol } =
					this.resolveJunctionFkColumns(
						this.findSchemaByTable(junctionTable) ?? createOp.schema,
						sourceTable,
					);

				const transferOp: DataTransferOperation = {
					type: "dataTransfer",
					description: `Migrate '${sourceTable}.${sourceFkCol}' values to junction table '${junctionTable}'`,
					execute: async (runner: QueryRunner) => {
						const selectResult = await runner.executeQuery<DatrixRecord>({
							type: "select",
							table: sourceTable,
							select: ["id", sourceFkCol],
						});
						const rows = selectResult.rows;

						const junctionRows = rows
							.filter((row) => row[sourceFkCol] != null)
							.map((row) => ({
								[sourceJunctionFkCol]: row.id,
								[targetJunctionFkCol]: row[sourceFkCol],
							}));

						if (junctionRows.length === 0) return;

						await runner.executeQuery({
							type: "insert",
							table: junctionTable,
							data: assignIds(junctionRows, createOp.schema),
						});
					},
				};

				// Insert after createTable, but before drop
				const insertAt = Math.min(createIdx + 1, dropIdx);
				result.splice(insertAt, 0, transferOp);
			} else if (ambiguous.resolvedAction?.type === "migrate_first") {
				const junctionTable = ambiguous.removedName; // e.g. "post_tag"
				const targetFkCol = ambiguous.addedName; // e.g. "tagId"
				const targetTable = ambiguous.tableName; // e.g. "posts"

				// Find insert position: after addColumn(targetFkCol) on targetTable
				const addColIdx = result.findIndex(
					(op) =>
						op.type === "alterTable" &&
						op.tableName === targetTable &&
						op.operations.some(
							(o) => o.type === "addColumn" && o.column === targetFkCol,
						),
				);

				// Find drop position: before dropTable(junction)
				const dropTableIdx = result.findIndex(
					(op) => op.type === "dropTable" && op.tableName === junctionTable,
				);

				if (addColIdx === -1 || dropTableIdx === -1) continue;

				// FK column names come from the DB-side junction schema being
				// dropped, not from table-name heuristics
				const junctionSchema = this.databaseSchemas.get(junctionTable);
				if (!junctionSchema) {
					throw new MigrationSystemError(
						`Cannot resolve junction table schema '${junctionTable}' for data transfer`,
						"MIGRATION_ERROR",
					);
				}
				const { own: sourceFkCol, other: relatedFkCol } =
					this.resolveJunctionFkColumns(junctionSchema, targetTable);

				const transferOp: DataTransferOperation = {
					type: "dataTransfer",
					description: `Migrate first relation from '${junctionTable}' to '${targetTable}.${targetFkCol}'`,
					execute: async (runner: QueryRunner) => {
						const selectResult = await runner.executeQuery<DatrixRecord>({
							type: "select",
							table: junctionTable,
							select: [sourceFkCol, relatedFkCol],
						});

						// Group by sourceFk, keep first occurrence per source record
						const firstBySource = new Map<number, unknown>();
						for (const row of selectResult.rows) {
							const sourceId = row[sourceFkCol] as number;
							if (!firstBySource.has(sourceId)) {
								firstBySource.set(sourceId, row[relatedFkCol]);
							}
						}

						// Update each source record with its first related FK
						for (const [sourceId, relatedId] of firstBySource) {
							await runner.executeQuery({
								type: "update",
								table: targetTable,
								where: { id: { $eq: sourceId } },
								data: { [relatedFkCol]: relatedId },
							});
						}
					},
				};

				// Insert after addColumn (data transfer needs the column to exist)
				// Also move dropTable AFTER dataTransfer so junction table still exists during transfer
				result.splice(addColIdx + 1, 0, transferOp);

				// Re-find dropTable index (may have shifted after splice)
				const newDropIdx = result.findIndex(
					(op) => op.type === "dropTable" && op.tableName === junctionTable,
				);
				const transferIdx = result.indexOf(transferOp);
				if (newDropIdx !== -1 && newDropIdx < transferIdx) {
					// Remove dropTable from its current position and place it after dataTransfer
					const [dropOp] = result.splice(newDropIdx, 1);
					const insertAfterTransfer = result.indexOf(transferOp) + 1;
					result.splice(insertAfterTransfer, 0, dropOp!);
				}
			}
		}

		return result;
	}

	/**
	 * Get dry-run preview of what would be applied
	 */
	async preview(): Promise<readonly MigrationOperation[]> {
		const plan = this.getPlan();
		return plan.operations;
	}
}

/**
 * Create migration session
 */
export async function createMigrationSession(
	datrix: IDatrix,
): Promise<MigrationSession> {
	const session = new MigrationSession(datrix);
	await session.initialize();
	return session;
}
