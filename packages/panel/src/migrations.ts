/**
 * Plans, answers and applies migrations on top of core's `MigrationSession`.
 *
 * A session cannot take an answer back, so every set of answers gets a new
 * session and a new plan id. An id therefore stands for exactly what the
 * browser has shown, and only the latest one can be used.
 */

import { randomUUID } from "node:crypto";
import {
	ambiguousQuestion,
	type AmbiguousChange,
	answerAmbiguous,
	answerConflict,
	conflictQuestion,
	type DataConflict,
	maskAnswer,
	type Datrix,
	DATRIX_META_MODEL,
	type MigrationExecutionResult,
	type MigrationQuestion,
	type MigrationSession,
	suggestsStructureMismatch,
} from "@datrix/core";
import { type ChangeDescriber, createChangeDescriber } from "./changes";
import { PanelError, redact } from "./errors";
import type { Jobs } from "./jobs";
import { schemaOfTable } from "./schemas";
import type {
	IdConversion,
	MigrationOutcome,
	MigrationPlanView,
	MigrationStatus,
	PanelChange,
	PanelQuestion,
} from "./shared/protocol";

/** Converts all ids to the `idType` of the config, after taking a backup */
export type ConvertIds = (session: MigrationSession) => Promise<IdConversion>;

type Answers = Readonly<Record<string, string>>;

interface Plan {
	readonly session: MigrationSession;
	readonly view: MigrationPlanView;
	readonly describe: ChangeDescriber;
	/** Answers that were accepted. The view has them without secret values. */
	readonly given: Answers;
}

function outdated(message: string): PanelError {
	return new PanelError(
		`${message} Nothing was changed, look at the current plan first.`,
		"PANEL_OUTDATED",
	);
}

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** What the user agreed to. Leaves out row counts, which change all the time. */
function signature({ questions, changes, idTypeChange }: MigrationPlanView) {
	return JSON.stringify([
		idTypeChange,
		questions.map(({ id, options, answer }) => [id, options.length, answer]),
		changes?.map(({ text, table, details }) => [text, table, details]),
	]);
}

function ambiguousTitle(change: AmbiguousChange): string {
	const { type, tableName, removedName, addedName } = change;
	switch (type) {
		case "column_rename_or_replace":
			return `Is ${addedName} the new name of ${tableName}.${removedName}?`;
		case "table_rename_or_replace":
		case "junction_table_rename_or_replace":
			return `Is ${addedName} the new name of the table ${removedName}?`;
		case "fk_column_drop":
			return `Delete the relation column ${tableName}.${removedName}?`;
		case "junction_table_drop":
			return `Delete the links in ${removedName}?`;
		case "relation_upgrade_single_to_many":
		case "relation_downgrade_many_to_single":
			return `Keep the links of ${tableName}?`;
		case "fk_model_change":
			return `${tableName} refers to ${addedName} instead of ${removedName}. Keep the values?`;
		case "relation_direction_flip":
			return `The relation of ${tableName} is stored on the other side now`;
	}
}

function conflictTitle(conflict: DataConflict): string {
	if (conflict.kind === "missing_value") {
		return `Which ${conflict.column} do existing rows of ${conflict.tableName} get?`;
	}
	if (conflict.kind === "unfit_value") {
		return `Values of ${conflict.tableName} do not fit the new ${conflict.column}`;
	}
	return conflict.kind === "duplicate"
		? `${conflict.tableName} ${conflict.filled ? "would have" : "has"} duplicate values in ${conflict.columns.join(" + ")}`
		: `Rows of ${conflict.tableName} do not fit the new ${conflict.column}`;
}

export class Migrations {
	private current: Plan | undefined;
	/** Kept while the user looks at other pages, e.g. to correct a row */
	private answers: Answers = {};

	constructor(
		private readonly datrix: Datrix,
		private readonly jobs: Jobs,
		private readonly options: {
			readonly secrets: readonly string[];
			readonly convertIds?: ConvertIds | undefined;
		},
	) {}

	/** Does not touch the current plan */
	status(): Promise<MigrationStatus> {
		return this.jobs.read(async () => {
			// A session creates the tables Datrix keeps its records in. Opening the
			// panel should not do that.
			const adapter = this.datrix.getAdapter();
			const history = this.datrix.getMigrationConfig().modelName;
			const historyTable = this.datrix.getSchema(history)?.tableName ?? history;
			for (const table of [DATRIX_META_MODEL, historyTable]) {
				if (!(await adapter.tableExists(table))) {
					const all = this.managedSchemas();
					return { pending: all.length > 0, outdated: all };
				}
			}
			const session = await this.datrix.beginMigrate();
			return {
				pending: session.hasChanges(),
				outdated: this.findOutdated(session),
			};
		});
	}

	plan(): Promise<MigrationPlanView> {
		return this.jobs.read(async () => {
			this.current = await this.build(this.answers, () => false);
			return this.current.view;
		});
	}

	async resolve(id: unknown, answers: unknown): Promise<MigrationPlanView> {
		if (
			answers === null ||
			typeof answers !== "object" ||
			Object.values(answers).some((answer) => typeof answer !== "string")
		) {
			throw new PanelError(
				"Expected an answer for each question id",
				"PANEL_INVALID_REQUEST",
			);
		}
		return this.jobs.read(async () => {
			const { given: previous, view } = this.get(id);
			const shown = this.answersOf(view);
			this.current = await this.build(
				// Masked values come back as they were shown
				Object.fromEntries(
					Object.entries(answers as Answers).map(([question, answer]) => [
						question,
						answer === shown[question]
							? (previous[question] ?? answer)
							: answer,
					]),
				),
				// A new answer can make an earlier one impossible, that is asked again
				(question, answer) => previous[question] !== answer,
			);
			this.answers = this.current.given;
			return this.current.view;
		});
	}

	async apply(id: unknown): Promise<MigrationOutcome> {
		const { view, given } = this.get(id);
		if (!view.ready) {
			throw new PanelError(
				"Some questions of this plan have no answer yet",
				"PANEL_UNANSWERED",
			);
		}
		if (!view.pending) {
			throw new PanelError(
				"There is nothing to apply",
				"PANEL_INVALID_REQUEST",
			);
		}
		if (view.idTypeChange?.convertible === false) {
			throw new PanelError(
				"The id type can only be changed with `datrix migrate`",
				"PANEL_INVALID_REQUEST",
			);
		}
		// Taken before anything is awaited: a second call finds no plan
		this.current = undefined;

		return this.jobs.change(async () => {
			try {
				// The database may have been changed from outside, e.g. by the CLI
				const plan = await this.build(given, () => true).catch(
					(error: unknown) => {
						throw outdated(`The plan no longer fits: ${messageOf(error)}.`);
					},
				);
				if (signature(plan.view) !== signature(view)) {
					throw outdated("The database has changed since this plan was made.");
				}
				const outcome = await this.run(plan);
				if (outcome.ok) this.answers = {};
				return redact(outcome, this.options.secrets) as MigrationOutcome;
			} finally {
				// Made by a call that was waiting in front of this one
				this.current = undefined;
			}
		});
	}

	private get(id: unknown): Plan {
		if (!this.current || this.current.view.id !== id) {
			throw outdated("This plan is outdated.");
		}
		return this.current;
	}

	private answersOf(view: MigrationPlanView): Answers {
		return Object.fromEntries(
			view.questions.map(({ id, answer }) => [id, answer ?? ""]),
		);
	}

	private async run({ session, describe }: Plan): Promise<MigrationOutcome> {
		const outcome: MigrationOutcome = {
			ok: true,
			error: null,
			mismatch: false,
			warnings: [],
			executionTime: 0,
			changes: [],
			conversion: null,
		};

		if (session.idTypeChange) {
			const start = Date.now();
			const conversion = await this.options.convertIds!(session);
			return { ...outcome, executionTime: Date.now() - start, conversion };
		}

		const finish = (
			results: readonly MigrationExecutionResult[],
			error: string | null,
		): MigrationOutcome => ({
			...outcome,
			ok: error === null,
			error,
			mismatch: error !== null && suggestsStructureMismatch(error),
			warnings: results.flatMap((result) => result.warnings ?? []),
			executionTime: results.reduce((sum, r) => sum + r.executionTime, 0),
			changes: results.flatMap((result) =>
				(result.operations ?? []).flatMap((item) =>
					describe(item.operation).map((change) => ({
						...change,
						status: item.status,
						...(item.error !== undefined && { error: item.error }),
					})),
				),
			),
		});
		try {
			return finish(await session.apply(), null);
		} catch (error) {
			// By shape: the config may load another copy of core
			const result = (error as { result?: MigrationExecutionResult }).result;
			if (!result?.operations) throw error;
			return finish([result], messageOf(error));
		}
	}

	/** @param strict - whether an impossible answer is an error or left out */
	private async build(
		answers: Answers,
		strict: (questionId: string, answer: string) => boolean,
	): Promise<Plan> {
		const session = await this.datrix.beginMigrate();
		const outdatedSchemas = this.findOutdated(session);
		const questions: PanelQuestion[] = [];
		const given: Record<string, string> = {};

		const ask = async (
			question: MigrationQuestion,
			about: Pick<PanelQuestion, "title" | "schema" | "target">,
			give: (answer: string) => boolean | Promise<boolean>,
		): Promise<void> => {
			let answer: string | null = Object.hasOwn(answers, question.id)
				? answers[question.id]!
				: null;
			try {
				if (answer !== null && !(await give(answer))) {
					throw new PanelError(
						`'${maskAnswer(answer, question)}' is not a possible answer for '${question.id}'`,
						"PANEL_INVALID_REQUEST",
					);
				}
			} catch (error) {
				if (answer !== null && strict(question.id, answer)) throw error;
				answer = null;
			}
			const { id, message, rows, duplicates, filled, field, options } =
				question;
			if (answer !== null) given[id] = answer;
			questions.push({
				id,
				message,
				options,
				...(rows && { rows }),
				...(duplicates && { duplicates }),
				...(filled && { filled }),
				...(field && { field: field.name }),
				...about,
				answer: answer === null ? null : maskAnswer(answer, question),
			});
		};

		// Answers can raise further questions
		const asked = new Set<AmbiguousChange>();
		for (let open = session.ambiguous; open.length > 0;) {
			for (const change of open) {
				asked.add(change);
				await ask(
					ambiguousQuestion(change),
					{
						title: ambiguousTitle(change),
						schema: schemaOfTable(this.datrix, change.tableName)?.name ?? null,
					},
					(answer) => answerAmbiguous(session, change, answer),
				);
			}
			open = session.ambiguous.filter((change) => !asked.has(change));
		}
		// ... or settle others, which then need none
		for (const { id, resolved } of asked) {
			const index = questions.findIndex((question) => question.id === id);
			if (resolved && questions[index]?.answer === null) {
				questions.splice(index, 1);
			}
		}

		// The rest depends on what happens to these
		const describe = createChangeDescriber(session);
		let changes: readonly PanelChange[] | null = null;
		if (!session.idTypeChange && !session.hasUnresolvedAmbiguous()) {
			// A value can raise another conflict, and is part of the plan only after
			// another look at the rows
			const seen = new Set<string>();
			for (let again = true; again;) {
				again = false;
				for (const conflict of await session.findDataConflicts()) {
					if (seen.has(conflict.id)) continue;
					seen.add(conflict.id);
					const target =
						conflict.kind === "foreign_key"
							? schemaOfTable(this.datrix, conflict.targetTable)?.name
							: undefined;
					await ask(
						conflictQuestion(conflict),
						{
							title: conflictTitle(conflict),
							schema:
								schemaOfTable(this.datrix, conflict.tableName)?.name ?? null,
							...(target !== undefined && { target }),
						},
						(answer) => answerConflict(session, conflict, answer),
					);
					again ||=
						conflict.kind === "missing_value" &&
						Object.hasOwn(given, conflict.id);
				}
			}
			changes = await Promise.all(
				session
					.getPlan()
					.operations.flatMap(describe)
					.map((change) => this.countRecords(change)),
			);
		}

		const { idTypeChange } = session;
		return {
			session,
			describe,
			given,
			view: {
				id: randomUUID(),
				pending: session.hasChanges(),
				outdated: outdatedSchemas,
				idTypeChange: idTypeChange && {
					...idTypeChange,
					convertible: this.options.convertIds !== undefined,
				},
				questions,
				ready: questions.every(({ answer }) => answer !== null),
				changes,
				unenforcedUnique: session.hasChanges()
					? null
					: await session.findUnenforcedUnique(),
				outdatedText: session.hasChanges()
					? null
					: (await session.findOutdatedText()).flatMap(({ tables }) => tables),
				outdatedIndexes: session.hasChanges()
					? null
					: await session.findOutdatedIndexes(),
			},
		};
	}

	private async countRecords(change: PanelChange): Promise<PanelChange> {
		if (change.type !== "dropTable" || change.table === null) return change;
		try {
			const { metadata } = await this.datrix
				.getAdapter()
				.executeQuery({ type: "count", table: change.table });
			return { ...change, records: metadata.count ?? 0 };
		} catch {
			// Only a hint: the table may be recorded but gone
			return change;
		}
	}

	private managedSchemas(): string[] {
		return this.datrix
			.getAllSchemas()
			.filter((schema) => !schema._isInternal)
			.map((schema) => schema.name);
	}

	/** Must be called before any answer is given */
	private findOutdated(session: MigrationSession): string[] {
		if (session.idTypeChange) return this.managedSchemas();
		return [
			...session.tablesToCreate.map((schema) => schema.name),
			...session.tablesToAlter.flatMap(({ tableName, changes }) =>
				changes.some(
					(change) =>
						change.type === "fieldAdded" &&
						change.definition.type !== "relation",
				)
					? [schemaOfTable(this.datrix, tableName)?.name ?? tableName]
					: [],
			),
		];
	}
}
