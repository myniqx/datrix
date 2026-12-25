/**
 * RPC contract shared by the server and the browser client.
 */

import type {
	DatrixId,
	DisplayTemplate,
	FieldType,
	IdType,
	OperationDescription,
	OperationStatus,
	OutdatedIndex,
	RelationKind,
	UnenforcedUnique,
} from "@datrix/core";

/** `POST` target of every RPC call */
export const RPC_PATH = "/rpc";

/** Sent instead of the value of a `sensitive` field that is not null */
export const SENSITIVE_MASK = "••••••••";

/** Data methods with the largest number of arguments each accepts */
export const DATA_METHODS = {
	findOne: 3,
	findById: 3,
	findMany: 2,
	count: 2,
	countMany: 2,
	create: 3,
	createMany: 3,
	update: 4,
	updateMany: 4,
	upsert: 3,
	upsertMany: 3,
	delete: 3,
	deleteMany: 3,
} as const;

export type DataMethod = keyof typeof DATA_METHODS;

export const isWriteMethod = (method: DataMethod): boolean =>
	!/^(find|count)/.test(method);

/** Methods that are not part of the CRUD interface, by result type */
export interface MetaResults {
	"meta.info": PanelInfo;
	"meta.schemas": readonly PanelSchema[];
}

/** Methods of the migrate and doctor screens, by signature */
export interface ActionMethods {
	/** How many records refer to one of `ids` through this foreign key */
	"records.countReferences": (
		schema: string,
		column: string,
		ids: readonly DatrixId[],
	) => number;
	/** Read-only and quick: whether the database matches the config */
	"migrate.status": () => MigrationStatus;
	/** Starts a new plan. Only the latest plan can be answered and applied. */
	"migrate.plan": () => MigrationPlanView;
	/**
	 * Replaces all answers, by question id, and returns the plan they lead to
	 * under a new id. Answers to questions that no longer exist are dropped.
	 */
	"migrate.resolve": (
		planId: string,
		answers: Readonly<Record<string, string>>,
	) => MigrationPlanView;
	"migrate.apply": (planId: string) => MigrationOutcome;
	"doctor.diagnose": () => Diagnosis;
	/** Repairs issues of the latest diagnosis, by their `key` */
	"doctor.fix": (
		diagnosisId: string,
		keys: readonly string[],
		options: { readonly nullOrphans: boolean },
	) => readonly FixOutcome[];
	/** What can be done with the files of the project */
	"project.status": () => ProjectStatus;
	/**
	 * Checks a new schema and returns the code for it. Changes nothing. Refused
	 * with `PANEL_INVALID_SCHEMA`, whose `context.details` is a list of
	 * `SchemaProblem`, or `PANEL_FILE_EXISTS`.
	 */
	"schema.preview": (schema: NewSchema) => SchemaPreview;
	/**
	 * Writes exactly what the preview with this hash showed. `PANEL_OUTDATED`:
	 * a file has changed since, or the schema is not the previewed one.
	 */
	"schema.create": (schema: NewSchema, hash: string) => SchemaCreated;
	/**
	 * Loads the config again in a new process. Returns when that has worked and
	 * the panel is about to be replaced: calls fail for a moment, then
	 * `project.status` answers with another `instance`. The address and the token
	 * stay the same. `PANEL_RELOAD_FAILED`: the config could not be loaded and
	 * the panel goes on with the old one. `PANEL_BUSY`: try again later.
	 */
	"project.reload": () => { readonly instance: string };
	/**
	 * Generates the types again, after a reload. Without a path the file is
	 * searched for; if that is not conclusive, nothing is written and the user
	 * has to choose. Files without the header of the generator are not
	 * overwritten (`PANEL_FILE_EXISTS`).
	 */
	"project.types": (path?: string) => TypesOutcome;
}

export type RpcMethod = DataMethod | keyof MetaResults | keyof ActionMethods;

export interface RpcRequest {
	readonly method: string;
	readonly args: readonly unknown[];
}

/** Serialized `DatrixError`; other errors are sent in the same shape */
export interface RpcError {
	readonly type: string;
	readonly message: string;
	readonly code: string;
	readonly [key: string]: unknown;
}

export type RpcResponse =
	| { readonly ok: true; readonly result: unknown }
	| { readonly ok: false; readonly error: RpcError };

/** What the panel is connected to. Never contains credentials. */
export interface PanelInfo {
	readonly adapter: string;
	/** null when the adapter has no host (json) or does not reveal it */
	readonly host: string | null;
	/** Database name, or the data directory of the json adapter */
	readonly database: string | null;
}

/**
 * - `user`: from the `schemas` of the config
 * - `plugin`: added by a plugin
 * - `junction`: generated for a manyToMany relation
 * - `internal`: Datrix bookkeeping
 *
 * Everything except `user` is read-only.
 */
export type SchemaSource = "user" | "plugin" | "junction" | "internal";

export interface PanelSchema {
	readonly name: string;
	readonly tableName: string;
	readonly source: SchemaSource;
	readonly readOnly: boolean;
	/** Uploaded files. Records with their `key` also get the `url` of the file. */
	readonly media: boolean;
	/** Name of a record in links and pickers. Empty when it only has its id. */
	readonly label: DisplayTemplate;
	/** Preview next to the name */
	readonly image: PanelImage | null;
	readonly fields: readonly PanelField[];
	/** Foreign keys that point here: what deleting a record does elsewhere */
	readonly referencedBy: readonly PanelReference[];
}

/** Where the image of a record comes from */
export type PanelImage =
	| PanelOwnImage
	| {
			readonly kind: "relation";
			readonly field: string;
			/** Image of the related record, by its own fields */
			readonly image: PanelOwnImage;
	  };

export type PanelOwnImage =
	/** An uploaded file: the record has a `url` and variants */
	| { readonly kind: "media" }
	/** The field has an address, which is loaded from these origins only */
	| {
			readonly kind: "field";
			readonly field: string;
			readonly origins: readonly string[];
	  }
	| {
			readonly kind: "template";
			readonly template: DisplayTemplate;
			readonly origin: string;
	  };

export interface PanelReference {
	/** Schema that has the foreign key */
	readonly schema: string;
	/** Name of the foreign key column, which is also a field of that schema */
	readonly column: string;
	/** null when the schema does not say, the database decides then */
	readonly onDelete: "cascade" | "setNull" | "restrict" | null;
}

/** Properties of a field that also exist on array items */
export interface PanelFieldType {
	readonly type: FieldType;
	readonly min?: number | Date;
	readonly max?: number | Date;
	readonly integer?: boolean;
	readonly minLength?: number;
	readonly maxLength?: number;
	readonly pattern?: RegExp;
	readonly errorMessage?: string;
	readonly values?: readonly string[];
	readonly items?: PanelFieldType;
	readonly minItems?: number;
	readonly maxItems?: number;
	readonly relation?: PanelRelation;
}

export interface PanelField extends PanelFieldType {
	readonly name: string;
	readonly required: boolean;
	readonly unique: boolean;
	/** Set by Datrix (id, timestamps), cannot be written */
	readonly generated: boolean;
	/** Foreign key of a relation: queries refuse it, use the relation */
	readonly hidden: boolean;
	/** Masked; filtering and sorting by it is refused */
	readonly sensitive: boolean;
	readonly hasDefault: boolean;
	/** Absent for function defaults and sensitive fields */
	readonly default?: unknown;
	readonly description?: string;
}

export interface PanelRelation {
	readonly model: string;
	readonly kind: RelationKind;
	readonly foreignKey?: string;
	readonly through?: string;
	/** false: the links are stored in a system table that may not be changed */
	readonly writable: boolean;
	/** false: a linked record needs its foreign key, links can only move */
	readonly unlinkable: boolean;
	/** Present when the relation was declared as a `file` field with limits */
	readonly file?: {
		readonly allowedTypes?: readonly string[];
		readonly maxSize?: number;
	};
}

export interface MigrationStatus {
	readonly pending: boolean;
	/** Schemas whose table, or a column of it, does not exist yet */
	readonly outdated: readonly string[];
}

export interface MigrationPlanView extends MigrationStatus {
	readonly id: string;
	/** When set, there are no other changes */
	readonly idTypeChange: {
		readonly from: IdType;
		readonly to: IdType;
		/** false: only `datrix migrate` can do it */
		readonly convertible: boolean;
	} | null;
	readonly questions: readonly PanelQuestion[];
	/** Every question has an answer */
	readonly ready: boolean;
	/** null while it depends on an open question */
	readonly changes: readonly PanelChange[] | null;
	/**
	 * Unique columns the database does not enforce, a case for the doctor.
	 * null: not checked, there are changes to apply first
	 */
	readonly unenforcedUnique: readonly UnenforcedUnique[] | null;
	/**
	 * Tables that ignore case and accents, as older versions created them on
	 * MySQL and MariaDB, a case for the doctor. null as above
	 */
	readonly outdatedText: readonly string[] | null;
	/**
	 * Indexes of older versions that do not help with sorting, a case for the
	 * doctor. null as above
	 */
	readonly outdatedIndexes: readonly OutdatedIndex[] | null;
}

export interface PanelQuestion {
	readonly id: string;
	readonly title: string;
	readonly message: string;
	/** Schema of the affected rows, null when the config does not have it */
	readonly schema: string | null;
	readonly rows?: RowSample;
	/** Values that are not unique, for fields that have to be */
	readonly duplicates?: readonly (RowSample & {
		readonly values: readonly unknown[];
	})[];
	/** Not unique because of the value for the empty rows of these columns */
	readonly filled?: readonly string[];
	/** Field of `schema` that a `<value>` is for */
	readonly field?: string;
	/** Empty when the rows can only be corrected by hand */
	readonly options: readonly {
		/**
		 * Value to send; `<id>` stands for the id of a record of `target`,
		 * `<value>` for a value of `field`
		 */
		readonly answer: string;
		readonly description: string;
	}[];
	readonly target?: string;
	/** Values of secret fields are masked, and can be sent back like that */
	readonly answer: string | null;
}

export interface RowSample {
	readonly count: number;
	readonly sampleIds: readonly (string | number)[];
}

export interface PanelChange {
	readonly type: OperationDescription["type"];
	readonly table: string | null;
	readonly text: string;
	readonly details: readonly string[];
	/** Deletes or overwrites data */
	readonly destructive: boolean;
	/** Records in a table that is deleted */
	readonly records?: number;
}

export interface MigrationOutcome {
	readonly ok: boolean;
	readonly error: string | null;
	/** The database may lack the structure Datrix recorded, see doctor */
	readonly mismatch: boolean;
	readonly warnings: readonly string[];
	/** Milliseconds */
	readonly executionTime: number;
	readonly changes: readonly (PanelChange & {
		readonly status: OperationStatus;
		readonly error?: string;
	})[];
	/** Result of an id type change */
	readonly conversion: IdConversion | null;
}

export interface IdConversion {
	readonly from: IdType;
	readonly to: IdType;
	readonly backupPath: string;
	/** JSON file with the new id of every old one */
	readonly mappingPath: string;
	/** Converted records by table */
	readonly tables: Readonly<Record<string, number>>;
	/** Foreign keys that pointed at missing records and were set to null */
	readonly nulledReferences: number;
	/** Junction rows that pointed at missing records and were dropped */
	readonly droppedJunctionRows: number;
}

export interface Diagnosis {
	readonly id: string;
	readonly checks: readonly {
		readonly id: string;
		readonly title: string;
		readonly issues: readonly PanelIssue[];
	}[];
}

export interface PanelIssue {
	readonly key: string;
	readonly table: string;
	readonly schema: string | null;
	readonly message: string;
	readonly details: readonly string[];
	/** The affected records are the ones without a value for this field */
	readonly emptyField: string | null;
	/** What the repair does, null when it has to be done by hand */
	readonly fix: string | null;
	/** The repair removes links to missing records, which has to be allowed */
	readonly needsNullOrphans: boolean;
}

export interface FixOutcome {
	readonly key: string;
	readonly status: "fixed" | "skipped" | "failed";
	readonly reason: string | null;
}

export interface ProjectStatus {
	/** Changes with every start of the panel, also after a reload */
	readonly instance: string;
	/** Path of the config inside the project. null: files cannot be written */
	readonly config: string | null;
	readonly canReload: boolean;
	readonly canGenerateTypes: boolean;
}

/** Options every new field can have. Functions and permissions are for code. */
interface NewFieldBase {
	readonly required?: boolean;
	readonly description?: string;
	readonly hidden?: boolean;
	readonly sensitive?: boolean;
}

/** `T` is the kind of fixed value the field can have as `default` */
interface NewValueField<T> extends NewFieldBase {
	readonly default?: T;
}

export type NewFieldType =
	| (NewValueField<string> & {
			readonly type: "string";
			readonly unique?: boolean;
			readonly minLength?: number;
			readonly maxLength?: number;
			readonly pattern?: RegExp;
			readonly errorMessage?: string;
	  })
	| (NewValueField<number> & {
			readonly type: "number";
			readonly unique?: boolean;
			readonly min?: number;
			readonly max?: number;
			readonly integer?: boolean;
	  })
	| (NewValueField<boolean> & { readonly type: "boolean" })
	| (NewValueField<Date> & {
			readonly type: "date";
			readonly min?: Date;
			readonly max?: Date;
	  })
	| (NewValueField<unknown> & { readonly type: "json" })
	| (NewValueField<string> & {
			readonly type: "enum";
			readonly values: readonly string[];
	  })
	| (NewValueField<readonly unknown[]> & {
			readonly type: "array";
			readonly items: NewFieldType;
			readonly minItems?: number;
			readonly maxItems?: number;
			readonly unique?: boolean;
	  })
	| (NewValueField<string> & {
			readonly type: "uuid";
			readonly unique?: boolean;
	  })
	| (NewFieldBase & {
			readonly type: "relation";
			readonly kind: RelationKind;
			readonly model: string;
			readonly foreignKey?: string;
			readonly through?: string;
			readonly onDelete?: "cascade" | "setNull" | "restrict";
			readonly onUpdate?: "cascade" | "restrict";
	  })
	| (NewFieldBase & {
			readonly type: "file";
			readonly multiple?: boolean;
			readonly allowedTypes?: readonly string[];
			readonly maxSize?: number;
	  });

export type NewField = NewFieldType & { readonly name: string };

export interface NewSchema {
	/** A letter, then letters, digits and `_` */
	readonly name: string;
	readonly tableName?: string;
	readonly fields: readonly NewField[];
	readonly indexes?: readonly {
		readonly name?: string;
		readonly fields: readonly string[];
		readonly unique?: boolean;
		readonly type?: "btree" | "hash" | "gist" | "gin";
	}[];
	readonly display?: { readonly label?: string; readonly image?: string };
	/** Path for the new file inside the project. Without it one is suggested. */
	readonly file?: string;
}

export interface SchemaProblem {
	/** Path such as `name`, `fields[2].default` or `indexes[0].fields` */
	readonly field?: string;
	readonly message: string;
	readonly code: string;
}

export interface SchemaPreview {
	/** To be sent back to create it */
	readonly hash: string;
	readonly file: string;
	readonly source: string;
	readonly list: SchemaListChange;
}

export type SchemaListChange =
	/** The schema is added to the list of schemas in `file` */
	| {
			readonly kind: "edit";
			readonly file: string;
			readonly diff: readonly DiffLine[];
	  }
	/**
	 * The project is structured in a way the panel does not recognize. The user
	 * has to add these lines, written for the config file `file`.
	 */
	| {
			readonly kind: "manual";
			readonly file: string;
			/** The line to import it with */
			readonly import: string;
			/** What to add to `schemas` */
			readonly entry: string;
	  };

/** Changed lines with a few around them. A jump in `line` is a gap. */
export interface DiffLine {
	readonly kind: "same" | "add" | "remove";
	/** Number in the old file for removed lines, otherwise in the new one */
	readonly line: number;
	readonly text: string;
}

export interface SchemaCreated {
	readonly file: string;
	/** `edit`: done. `manual`: "I created the file, add it yourself" */
	readonly list: SchemaListChange;
}

export type TypesOutcome =
	| {
			readonly status: "written";
			readonly file: string;
			/** false: it already had this content */
			readonly changed: boolean;
	  }
	| {
			readonly status: "choose";
			/** Generated files that exist, empty when there are none */
			readonly files: readonly string[];
			readonly suggestion: string;
			/** false: the project is too large to be searched completely */
			readonly complete: boolean;
	  };
