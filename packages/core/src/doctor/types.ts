import type { DatabaseAdapter, StructureInspector } from "../types/adapter";
import type { SchemaDefinition } from "../types/core/schema";

export interface DoctorFixOptions {
	/**
	 * Allow setting orphaned `onDelete: "setNull"` foreign keys to NULL.
	 * Without it an issue that would need this is left untouched.
	 */
	readonly nullOrphans?: boolean;
}

/**
 * One mismatch between the database and `_datrix`.
 */
export interface DoctorIssue {
	/** Id of the check that found it */
	readonly check: string;
	readonly table: string;
	readonly message: string;
	/** Extra lines for the user (affected rows, manual steps) */
	readonly details?: readonly string[];
	/** The rows have no value for this field of the schema */
	readonly emptyField?: string;
	/** What fix() would do. Absent when the issue must be solved by hand */
	readonly fixDescription?: string;
	/** Orphaned rows that must be cleared before the fix can be applied */
	readonly needsNullOrphans?: boolean;
	readonly fix?: () => Promise<void>;
}

/**
 * A managed table that exists in the config, in `_datrix` and in the database.
 */
export interface DoctorTable {
	readonly name: string;
	/** Schema from the config */
	readonly schema: SchemaDefinition;
	/** Schema recorded in `_datrix` */
	readonly stored: SchemaDefinition;
	/** Columns in the database. Absent when the storage has no fixed columns */
	readonly columns?: ReadonlySet<string>;
}

export interface DoctorContext {
	readonly adapter: DatabaseAdapter;
	/** Absent when the storage has no physical indexes or constraints */
	readonly inspector: StructureInspector | undefined;
	readonly tables: readonly DoctorTable[];
}

/**
 * A self-contained check. To cover a new kind of damage, add a check to
 * `DOCTOR_CHECKS`.
 *
 * Checks make the database and `_datrix` agree with each other; differences
 * between `_datrix` and the config are `datrix migrate`'s job. Rows can also
 * break a rule both agree on. Detection must
 * be read-only and report nothing on a healthy database.
 */
export interface DoctorCheck {
	readonly id: string;
	readonly title: string;
	detect(context: DoctorContext): Promise<readonly DoctorIssue[]>;
}

export interface DoctorCheckResult {
	readonly id: string;
	readonly title: string;
	readonly issues: readonly DoctorIssue[];
}

export interface DoctorFixResult {
	readonly issue: DoctorIssue;
	readonly status: "fixed" | "skipped" | "failed";
	readonly reason?: string;
}

/** Made by an older version, so that it does not help with `orderBy` */
export interface OutdatedIndex {
	readonly table: string;
	readonly name: string;
}
