/**
 * Questions a migration may raise (ambiguous changes, data conflicts), in a
 * form that can be shown and answered without knowing the kind of change.
 * Shared by the CLI and the panel.
 */

import type { DataConflict } from "./data-conflicts";
import type { AmbiguousChange, MigrationSession } from "./session";

export interface MigrationQuestionOption {
	/** Value that selects it; `<id>` stands for a record id to fill in */
	readonly answer: string;
	readonly description: string;
}

export interface MigrationQuestion {
	readonly id: string;
	readonly kind: "ambiguous_change" | "data_conflict";
	readonly message: string;
	/** Affected rows, for data conflicts */
	readonly rows?: {
		readonly count: number;
		readonly sampleIds: readonly (string | number)[];
	};
	/** Values that are not unique, for fields that have to be */
	readonly duplicates?: readonly {
		readonly values: readonly unknown[];
		readonly count: number;
		readonly sampleIds: readonly (string | number)[];
	}[];
	/** Empty when the rows can only be corrected by hand */
	readonly options: readonly MigrationQuestionOption[];
}

export function ambiguousQuestion(change: AmbiguousChange): MigrationQuestion {
	return {
		id: change.id,
		kind: "ambiguous_change",
		message: change.warning ?? "",
		options: change.possibleActions.map(({ type, description }) => ({
			answer: type,
			description,
		})),
	};
}

export function conflictQuestion(conflict: DataConflict): MigrationQuestion {
	const { id, message } = conflict;
	if (conflict.kind === "duplicate") {
		return {
			id,
			kind: "data_conflict",
			message,
			duplicates: conflict.duplicates.samples.map(({ values, rows }) => ({
				values,
				...rows,
			})),
			options: [],
		};
	}
	const { column, targetTable, emptyRows, orphanedRows } = conflict;
	const count = emptyRows.count + orphanedRows.count;
	return {
		id,
		kind: "data_conflict",
		message,
		rows: {
			count,
			sampleIds: [...emptyRows.sampleIds, ...orphanedRows.sampleIds],
		},
		options: conflict.possibleActions.map((action) =>
			action === "set_null"
				? {
						answer: action,
						description: `Set '${column}' to NULL on these ${count} row(s)`,
					}
				: {
						answer: "assign:<id>",
						description: `Use one existing '${targetTable}' record for these ${count} row(s)`,
					},
		),
	};
}

/** @returns false when `answer` is not one of the options */
export function answerAmbiguous(
	session: MigrationSession,
	change: AmbiguousChange,
	answer: string,
): boolean {
	const action = change.possibleActions.find((a) => a.type === answer);
	if (!action) return false;
	session.resolveAmbiguous(change.id, action.type);
	return true;
}

/**
 * @returns false when `answer` is not one of the options
 * @throws when the record to assign does not exist
 */
export async function answerConflict(
	session: MigrationSession,
	conflict: DataConflict,
	answer: string,
): Promise<boolean> {
	const recordId = /^assign:(.+)$/.exec(answer)?.[1];
	if (recordId !== undefined && conflict.possibleActions.includes("assign")) {
		await session.resolveDataConflict(conflict, "assign", recordId);
		return true;
	}
	if (answer === "set_null" && conflict.possibleActions.includes("set_null")) {
		await session.resolveDataConflict(conflict, "set_null");
		return true;
	}
	return false;
}
