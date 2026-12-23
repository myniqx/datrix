/**
 * Questions a migration may raise (ambiguous changes, data conflicts), in a
 * form that can be answered without a terminal.
 *
 * Every option carries the exact `--resolve` value that selects it, so the
 * output of `--dry-run --json` and of a refused run can be copied back.
 */

import type {
	AmbiguousChange,
	DataConflict,
	MigrationSession,
} from "@datrix/core";
import { CLIError } from "../types";
import { formatError } from "../utils/logger";

export interface QuestionOption {
	/** Value for `--resolve`; `<id>` stands for a record id to fill in */
	readonly resolve: string;
	readonly description: string;
}

export interface Question {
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
	readonly options: readonly QuestionOption[];
}

export function ambiguousQuestion(change: AmbiguousChange): Question {
	return {
		id: change.id,
		kind: "ambiguous_change",
		message: change.warning ?? "",
		options: change.possibleActions.map((action) => ({
			resolve: `${change.id}=${action.type}`,
			description: action.description,
		})),
	};
}

export function conflictQuestion(conflict: DataConflict): Question {
	if (conflict.kind === "duplicate") {
		return {
			id: conflict.id,
			kind: "data_conflict",
			message: conflict.message,
			duplicates: conflict.duplicates.samples.map(({ values, rows }) => ({
				values,
				...rows,
			})),
			options: [],
		};
	}
	const { id, column, targetTable, emptyRows, orphanedRows } = conflict;
	const count = emptyRows.count + orphanedRows.count;
	return {
		id,
		kind: "data_conflict",
		message: conflict.message,
		rows: {
			count,
			sampleIds: [...emptyRows.sampleIds, ...orphanedRows.sampleIds],
		},
		options: conflict.possibleActions.map((action) =>
			action === "set_null"
				? {
						resolve: `${id}=set_null`,
						description: `Set '${column}' to NULL on these ${count} row(s)`,
					}
				: {
						resolve: `${id}=assign:<id>`,
						description: `Use one existing '${targetTable}' record for these ${count} row(s)`,
					},
		),
	};
}

/** Plain-text list for error messages */
export function formatQuestions(questions: readonly Question[]): string {
	return questions
		.map((q) =>
			[
				`  ${q.id}${q.message ? `: ${q.message}` : ""}`,
				...q.options.map(
					(o) => `    --resolve "${o.resolve}"   ${o.description}`,
				),
			].join("\n"),
		)
		.join("\n");
}

/**
 * Answers given with `--resolve`. Each is used at most once; the rest is
 * reported through `unused`.
 */
export class Answers {
	private readonly answers = new Map<string, string>();

	constructor(values: readonly string[]) {
		for (const value of values) {
			// ids contain "->" and ":", but never "="
			const separator = value.indexOf("=");
			const id = value.slice(0, separator).trim();
			const answer = value.slice(separator + 1).trim();
			if (separator === -1 || !id || !answer) {
				throw new CLIError(
					`Invalid --resolve value: '${value}'. Expected <id>=<answer>; 'datrix migrate --dry-run --json' lists both.`,
					"MISSING_ARGUMENT",
				);
			}
			if (this.answers.has(id)) {
				throw new CLIError(
					`--resolve was given more than once for '${id}'.`,
					"MISSING_ARGUMENT",
				);
			}
			this.answers.set(id, answer);
		}
	}

	get unused(): readonly string[] {
		return [...this.answers].map(([id, answer]) => `${id}=${answer}`);
	}

	applyToAmbiguous(session: MigrationSession): void {
		for (const change of session.ambiguous) {
			const answer = this.take(change.id);
			if (answer === undefined) continue;
			const action = change.possibleActions.find((a) => a.type === answer);
			if (!action) throw invalidAnswer(answer, ambiguousQuestion(change));
			session.resolveAmbiguous(change.id, action.type);
		}
	}

	/** @returns the conflicts without an answer */
	async applyToConflicts(
		session: MigrationSession,
		conflicts: readonly DataConflict[],
	): Promise<readonly DataConflict[]> {
		const open: DataConflict[] = [];
		for (const conflict of conflicts) {
			const answer = this.take(conflict.id);
			if (answer === undefined) {
				open.push(conflict);
				continue;
			}
			const recordId = /^assign:(.+)$/.exec(answer)?.[1];
			const action = recordId === undefined ? answer : "assign";
			if (
				(action !== "set_null" && recordId === undefined) ||
				!conflict.possibleActions.some((a) => a === action)
			) {
				throw invalidAnswer(answer, conflictQuestion(conflict));
			}
			try {
				if (recordId === undefined) {
					await session.resolveDataConflict(conflict, "set_null");
				} else {
					await session.resolveDataConflict(conflict, "assign", recordId);
				}
			} catch (error) {
				throw new CLIError(
					`Invalid answer for '${conflict.id}': ${formatError(error)}. Nothing was changed.`,
					"EXECUTION_ERROR",
					error,
				);
			}
		}
		return open;
	}

	private take(id: string): string | undefined {
		const answer = this.answers.get(id);
		this.answers.delete(id);
		return answer;
	}
}

function invalidAnswer(answer: string, question: Question): CLIError {
	const valid = question.options.length
		? `Possible answers:\n${formatQuestions([question])}`
		: `These rows can only be corrected by hand: ${question.message}`;
	return new CLIError(
		`Invalid answer '${answer}' for '${question.id}'. Nothing was changed. ${valid}`,
		"EXECUTION_ERROR",
	);
}
