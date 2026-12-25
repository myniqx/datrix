/**
 * Migration System Entry Point
 *
 * Public API: Only MigrationSession is exported.
 * All internal components (differ, generator, history, runner) are not exported.
 *
 * Usage:
 *   const session = await datrix.beginMigrate();
 *   // ... review changes, resolve ambiguous ...
 *   await session.apply();
 */

// Public API
export { MigrationSession, createMigrationSession } from "./session";
export type {
	DataConflict,
	DataConflictAction,
	DuplicateConflict,
	ForeignKeyConflict,
	MissingValueConflict,
	UnfitValueConflict,
} from "./data-conflicts";
export type { IdTypeChange, IdMapping, IdTypeMigrationResult } from "./id-type";
export type {
	AmbiguousChange,
	AmbiguousAction,
	AmbiguousChangeType,
	AmbiguousActionType,
	MigrationPlan,
} from "./session";
export {
	ambiguousQuestion,
	answerAmbiguous,
	answerConflict,
	conflictQuestion,
	maskAnswer,
} from "./questions";
export type {
	MigrationQuestion,
	MigrationQuestionField,
	MigrationQuestionOption,
} from "./questions";
export { describeOperation, suggestsStructureMismatch } from "./describe";
export type { OperationDescription } from "./describe";

// Internal - used by Datrix class only
export {
	getMigrationSchema,
	DEFAULT_MIGRATION_MODEL,
	getDatrixMetaSchema,
	DATRIX_META_MODEL,
} from "./schema";
