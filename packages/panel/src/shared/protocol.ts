/**
 * RPC contract shared by the server and the browser client.
 */

import type {
	DisplayTemplate,
	FieldType,
	IdType,
	OperationDescription,
	OperationStatus,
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
	/** Generated column such as a foreign key, not shown by default */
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
