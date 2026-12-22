/**
 * RPC contract shared by the server and the browser client.
 */

import type { FieldType, RelationKind } from "@datrix/core";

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

/** Methods that are not part of the CRUD interface, by result type */
export interface MetaResults {
	"meta.info": PanelInfo;
	"meta.schemas": readonly PanelSchema[];
}

export type RpcMethod = DataMethod | keyof MetaResults;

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
	/** Field shown for a record in links and pickers */
	readonly labelField: string;
	readonly fields: readonly PanelField[];
	/** Foreign keys that point here: what deleting a record does elsewhere */
	readonly referencedBy: readonly PanelReference[];
}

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
