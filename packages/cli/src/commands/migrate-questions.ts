/**
 * Answers to the questions of a migration, given with `--resolve`.
 *
 * Every option carries the exact `--resolve` value that selects it, so the
 * output of `--dry-run --json` and of a refused run can be copied back.
 */

import {
	ambiguousQuestion as describeAmbiguous,
	answerAmbiguous,
	answerConflict,
	conflictQuestion as describeConflict,
	maskAnswer,
} from "@datrix/core";
import type {
	AmbiguousChange,
	DataConflict,
	MigrationQuestion,
	MigrationSession,
} from "@datrix/core";
import { CLIError } from "../types";
import { formatError } from "../utils/logger";

export interface QuestionOption {
	/**
	 * Value for `--resolve`; `<id>` stands for a record id to fill in, `<value>`
	 * for a value of the field
	 */
	readonly resolve: string;
	readonly description: string;
}

export type Question = Omit<MigrationQuestion, "options"> & {
	/** Empty when the rows can only be corrected by hand */
	readonly options: readonly QuestionOption[];
};

function withResolve(question: MigrationQuestion): Question {
	return {
		...question,
		options: question.options.map(({ answer, description }) => ({
			resolve: `${question.id}=${answer}`,
			description,
		})),
	};
}

export const ambiguousQuestion = (change: AmbiguousChange): Question =>
	withResolve(describeAmbiguous(change));

export const conflictQuestion = (conflict: DataConflict): Question =>
	withResolve(describeConflict(conflict));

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
			const text = value.slice(separator + 1);
			// Spaces can belong to a value
			const answer = /^\s*value:/.test(text) ? text.trimStart() : text.trim();
			if (separator === -1 || !id || !answer) {
				throw new CLIError(
					`Invalid --resolve value: '${value.replace(/value:.*/s, (text) => maskAnswer(text))}'. Expected <id>=<answer>; 'datrix migrate --dry-run --json' lists both.`,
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

	/** Without values, which may be secret */
	get unused(): readonly string[] {
		return [...this.answers].map(
			([id, answer]) => `${id}=${maskAnswer(answer)}`,
		);
	}

	applyToAmbiguous(session: MigrationSession): void {
		// Answers can raise further questions
		for (let open = session.ambiguous; open.length > 0;) {
			for (const change of open) {
				const answer = this.take(change.id);
				if (answer === undefined) continue;
				if (!answerAmbiguous(session, change, answer)) {
					throw invalidAnswer(answer, ambiguousQuestion(change));
				}
			}
			const seen = new Set(open);
			open = session.ambiguous.filter((change) => !seen.has(change));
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
			let valid: boolean;
			try {
				valid = await answerConflict(session, conflict, answer);
			} catch (error) {
				throw new CLIError(
					`Invalid answer for '${conflict.id}': ${formatError(error)}. Nothing was changed.`,
					"EXECUTION_ERROR",
					error,
				);
			}
			if (!valid) throw invalidAnswer(answer, conflictQuestion(conflict));
		}
		return open;
	}

	private take(id: string): string | undefined {
		const answer = this.answers.get(id);
		this.answers.delete(id);
		return answer;
	}
}

function invalidAnswer(given: string, question: Question): CLIError {
	const answer = maskAnswer(given, { ...question, options: [] });
	const valid = question.options.length
		? `Possible answers:\n${formatQuestions([question])}`
		: `These rows can only be corrected by hand: ${question.message}`;
	return new CLIError(
		`Invalid answer '${answer}' for '${question.id}'. Nothing was changed. ${valid}`,
		"EXECUTION_ERROR",
	);
}
