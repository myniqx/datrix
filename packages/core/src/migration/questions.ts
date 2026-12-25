/**
 * Questions a migration may raise (ambiguous changes, data conflicts), in a
 * form that can be shown and answered without knowing the kind of change.
 * Shared by the CLI and the panel.
 */

import type { FieldDefinition } from "../types/core/schema";
import type { DataConflict } from "./data-conflicts";
import { describeFieldValue, MASK, parseFieldValue } from "./missing-values";
import type { AmbiguousChange, MigrationSession } from "./session";

export interface MigrationQuestionOption {
	/**
	 * Value that selects it. `<id>` stands for a record id to fill in, `<value>`
	 * for a value of `field`
	 */
	readonly answer: string;
	readonly description: string;
}

export interface MigrationQuestionField {
	readonly name: string;
	readonly type: FieldDefinition["type"];
	/** Of an enum */
	readonly values?: readonly string[];
	/** Do not show the value */
	readonly sensitive?: true;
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
	/** Not unique because of the value for the empty rows of these columns */
	readonly filled?: readonly string[];
	/** What a `<value>` has to be */
	readonly field?: MigrationQuestionField;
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
			...(conflict.filled && { filled: conflict.filled }),
			options: [],
		};
	}
	if (conflict.kind === "missing_value") {
		const { column, definition, emptyRows } = conflict;
		return {
			id,
			kind: "data_conflict",
			message,
			rows: emptyRows,
			field: {
				name: column,
				type: definition.type,
				...(definition.type === "enum" && { values: definition.values }),
				...(definition.sensitive && { sensitive: true }),
			},
			options: conflict.possibleActions.map(() => ({
				answer: "value:<value>",
				description: `Set '${column}' to one value on these ${emptyRows.count} row(s): ${describeFieldValue(definition)}`,
			})),
		};
	}
	if (conflict.kind === "unfit_value") {
		const { column, rows } = conflict;
		return {
			id,
			kind: "data_conflict",
			message,
			rows,
			options: conflict.possibleActions.map((action) => ({
				answer: action,
				description: `Set '${column}' to NULL on these ${rows.count} row(s)`,
			})),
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

/**
 * An answer to show or log. A value is masked if the field is `sensitive`, or
 * not known because the answer fits no question.
 */
export function maskAnswer(
	answer: string,
	question?: MigrationQuestion,
): string {
	return question?.field && !question.field.sensitive
		? answer
		: answer.replace(/^value:.+$/s, `value:${MASK}`);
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
 * @throws when the record to assign does not exist, or the field does not
 *   accept the value. The message does not contain values of `sensitive` fields.
 */
export async function answerConflict(
	session: MigrationSession,
	conflict: DataConflict,
	answer: string,
): Promise<boolean> {
	if (conflict.kind === "missing_value") {
		const text = /^value:(.*)$/s.exec(answer)?.[1];
		if (text === undefined || !conflict.possibleActions.includes("fill")) {
			return false;
		}
		const { definition, column } = conflict;
		await session.resolveDataConflict(
			conflict,
			"fill",
			parseFieldValue(text, definition, column),
		);
		return true;
	}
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
