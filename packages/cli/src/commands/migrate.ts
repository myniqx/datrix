/**
 * Migrate Command Implementation
 *
 * Runs database migrations with support for:
 * - Running pending migrations
 * - Interactive resolution of ambiguous changes and data conflicts
 * - Dry-run mode (--dry-run)
 * - Status display (--status)
 */

import type { IdConversion } from "@datrix/panel";
import type {
	DataConflict,
	MigrationSession,
	MigrationPlan,
} from "@datrix/core";
import {
	answerConflict,
	describeOperation,
	suggestsStructureMismatch,
} from "@datrix/core";
import type { MigrateCommandOptions } from "../types";
import { CLIError } from "../types";
import {
	logger,
	spinner,
	formatError,
	printTable,
	green,
	yellow,
	red,
	cyan,
} from "../utils/logger";
import { ask, isInteractive } from "../utils/prompt";
import {
	Answers,
	ambiguousQuestion,
	conflictQuestion,
	formatQuestions,
	type Question,
} from "./migrate-questions";
import { convertIds, idConversionFiles } from "./convert-ids";

/**
 * Convert the database to the configured idType (int ↔ uuid).
 *
 * Takes a zip backup first (restorable with `datrix import`), rewrites every
 * id / foreign key / junction row and writes the old → new id mapping next to
 * the backup.
 */
async function runIdTypeChange(
	session: MigrationSession,
	options: MigrateCommandOptions,
): Promise<void> {
	const change = session.idTypeChange!;
	const files = idConversionFiles();
	const { backupPath, mappingPath } = files;

	logger.log("");
	logger.log(yellow(`idType change detected: ${change.from} → ${change.to}`));
	logger.log("");
	logger.log(
		"  Every primary key, foreign key and junction row will be rewritten.",
	);
	logger.log(
		change.to === "uuid"
			? "  New ids: UUID v7 derived from each record's createdAt (order preserved)."
			: "  New ids: sequential integers ordered by createdAt.",
	);
	logger.log("  All managed tables are dropped and recreated from a backup.");
	logger.log(
		red(
			"  Ids stored outside datrix (json fields, external systems, URLs) are NOT updated —",
		),
	);
	logger.log(red("  use the mapping file to update them."));
	logger.log("");
	logger.log(`  Backup:  ${backupPath}`);
	logger.log(`  Mapping: ${mappingPath}`);
	logger.log("");

	if (options.dryRun) {
		logger.info("Dry run - no changes applied");
		return;
	}

	if (!options.yes) {
		if (!isInteractive()) {
			throw new CLIError(
				"Cannot ask for confirmation: stdin is not a TTY. " +
					"Use --yes to apply the idType change non-interactively.",
				"EXECUTION_ERROR",
			);
		}

		const confirm = await ask(
			`Convert all ids from ${change.from} to ${change.to}? (y/N): `,
		);
		if (confirm.toLowerCase() !== "y") {
			logger.log("");
			logger.info("Migration cancelled");
			return;
		}
	}

	spinner.start(`Converting ids (${change.from} → ${change.to})...`);

	let result: IdConversion;
	try {
		result = await convertIds(session, files, options.verbose);
	} catch (error) {
		spinner.fail("idType change failed");
		throw error;
	}

	spinner.succeed(`Ids converted to ${change.to}`);
	logger.log("");
	for (const [table, count] of Object.entries(result.tables)) {
		logger.log(`  ${table}: ${count} record(s)`);
	}
	if (result.nulledReferences > 0) {
		logger.log(
			yellow(
				`  ${result.nulledReferences} foreign key(s) pointed at missing records and were set to null`,
			),
		);
	}
	if (result.droppedJunctionRows > 0) {
		logger.log(
			yellow(
				`  ${result.droppedJunctionRows} junction row(s) pointed at missing records and were dropped`,
			),
		);
	}
	logger.log("");
	logger.info(`Backup:  ${backupPath}`);
	logger.info(`Mapping: ${mappingPath}`);
	logger.info(
		"Regenerate types (datrix generate types) so DatrixId matches the new idType.",
	);
	logger.log("");
}

/**
 * Display migration plan
 */
function displayPlan(plan: MigrationPlan, verbose: boolean): void {
	logger.log("");
	logger.log("Migration Plan:");
	logger.log("");

	if (plan.tablesToCreate.length > 0) {
		logger.log(green("Tables to CREATE:"));
		for (const schema of plan.tablesToCreate) {
			logger.log(`  + ${schema.name}`);
			if (verbose) {
				const fields = Object.keys(schema.fields);
				logger.log(`    Fields: ${fields.join(", ")}`);
			}
		}
		logger.log("");
	}

	const renames = plan.operations
		.flatMap(describeOperation)
		.flatMap((change) =>
			change.type === "renameTable"
				? [`${change.from} → ${change.to}`]
				: change.type === "renameColumn"
					? [`${change.table}.${change.from} → ${change.to}`]
					: [],
		);
	if (renames.length > 0) {
		logger.log(yellow("To RENAME:"));
		for (const rename of renames) logger.log(`  ~ ${rename}`);
		logger.log("");
	}

	const fills = plan.operations
		.flatMap(describeOperation)
		.flatMap((change) =>
			change.type === "fillColumn"
				? [`${change.table}.${change.column} = ${JSON.stringify(change.value)}`]
				: [],
		);
	if (fills.length > 0) {
		logger.log(yellow("Values for rows WITHOUT one:"));
		for (const fill of fills) logger.log(`  ~ ${fill}`);
		logger.log("");
	}

	if (plan.tablesToDrop.length > 0) {
		logger.log(red("Tables to DROP:"));
		for (const tableName of plan.tablesToDrop) {
			logger.log(`  - ${tableName}`);
		}
		logger.log("");
	}

	if (plan.tablesToAlter.length > 0) {
		logger.log(yellow("Tables to ALTER:"));
		for (const { tableName, changes } of plan.tablesToAlter) {
			logger.log(`  ~ ${tableName}`);
			if (verbose) {
				for (const change of changes) {
					if (change.type === "fieldAdded") {
						logger.log(`    + Add column: ${change.fieldName}`);
					} else if (change.type === "fieldRemoved") {
						logger.log(`    - Drop column: ${change.fieldName}`);
					} else if (change.type === "fieldModified") {
						logger.log(`    ~ Modify column: ${change.fieldName}`);
					} else if (change.type === "indexAdded") {
						logger.log(`    + Add index: ${change.index.fields.join(", ")}`);
					} else if (change.type === "indexRemoved") {
						logger.log(`    - Drop index: ${change.indexName}`);
					}
				}
			}
		}
		logger.log("");
	}

	logger.log(`Total operations: ${plan.operations.length}`);
	logger.log("");
}

const MAX_ATTEMPTS = 3;

/**
 * Print numbered options and ask until one is chosen.
 */
async function choose<T extends { readonly description: string }>(
	options: readonly T[],
): Promise<T> {
	options.forEach((option, i) => {
		logger.log(`  ${i + 1}. ${option.description}`);
	});
	logger.log("");

	const validRange = `1-${options.length}`;
	for (let attempt = 1; ; attempt++) {
		const answer = await ask(`Choose option (${validRange}): `);
		const option = options[parseInt(answer, 10) - 1];
		if (option) return option;

		const message = `Invalid choice '${answer}'. Expected a number between ${validRange}.`;
		if (attempt === MAX_ATTEMPTS) {
			throw new CLIError(message, "EXECUTION_ERROR");
		}
		logger.log(yellow(`  ${message}`));
	}
}

/**
 * Display ambiguous changes and ask for resolution
 */
async function resolveAmbiguousChanges(
	session: MigrationSession,
	answers: Answers,
): Promise<void> {
	answers.applyToAmbiguous(session);
	const ambiguous = session.ambiguous;

	if (ambiguous.length === 0) {
		return;
	}

	if (!isInteractive()) {
		throw new CLIError(
			"Ambiguous schema changes need an answer, but stdin is not a TTY, so no interactive prompt is possible. Nothing was changed. " +
				`Add one --resolve per question:\n${formatQuestions(ambiguous.map(ambiguousQuestion))}`,
			"EXECUTION_ERROR",
		);
	}

	logger.log("");
	logger.log(yellow("Ambiguous changes detected:"));
	logger.log(
		"The following changes could be either renames or drop+add operations.",
	);
	logger.log("");

	const asked = new Set<string>();
	for (;;) {
		// Some answers settle other questions, and some raise new ones
		const open = session.ambiguous.filter(({ id }) => !asked.has(id));
		const change = open.find(({ follows }) => !follows) ?? open[0];
		if (!change) break;
		asked.add(change.id);
		logger.log(cyan(`${change.id}`));

		if (change.warning) {
			logger.log(yellow(`  ⚠ ${change.warning}`));
		}

		logger.log("");

		const selectedAction = await choose(change.possibleActions);
		session.resolveAmbiguous(change.id, selectedAction.type);

		logger.log(green(`  → Resolved as: ${selectedAction.description}`));
		logger.log("");
		answers.applyToAmbiguous(session);
	}
}

async function findOpenConflicts(
	session: MigrationSession,
	answers: Answers,
): Promise<readonly DataConflict[]> {
	for (;;) {
		let conflicts: readonly DataConflict[];
		try {
			conflicts = await session.findDataConflicts();
		} catch (error) {
			throw new CLIError(
				`Failed to check existing data: ${formatError(error)}${mismatchHint(error)}`,
				"EXECUTION_ERROR",
				error,
			);
		}
		const open = await answers.applyToConflicts(session, conflicts);
		// A value can raise another conflict, and is part of the plan only after
		// another look at the rows
		const isFilled = conflicts.some(
			(conflict) =>
				conflict.kind === "missing_value" && !open.includes(conflict),
		);
		if (!isFilled) return open;
	}
}

/**
 * Show schema changes the existing rows do not allow and ask how to correct
 * the rows, until none is left.
 *
 * @returns false when the user cancelled
 */
async function resolveDataConflicts(
	session: MigrationSession,
	answers: Answers,
	dryRun: boolean,
): Promise<boolean> {
	for (;;) {
		const conflicts = await findOpenConflicts(session, answers);
		if (conflicts.length === 0) return true;
		if (!(await askAboutConflicts(session, conflicts, dryRun))) return false;
		if (dryRun) return true;
	}
}

async function askAboutConflicts(
	session: MigrationSession,
	conflicts: readonly DataConflict[],
	dryRun: boolean,
): Promise<boolean> {
	logger.log("");
	logger.log(yellow("Existing data does not allow these changes:"));
	logger.log("");
	for (const conflict of conflicts) {
		logger.log(`  ${cyan(conflict.id)}: ${conflict.message}`);
	}
	logger.log("");
	if (dryRun) return true;

	const manual = conflicts.filter((c) => c.possibleActions.length === 0);
	if (manual.length > 0) {
		throw new CLIError(
			`Correct the rows of ${manual.map((c) => c.id).join(", ")} first. Nothing was changed.` +
				(manual.some((c) => c.kind === "foreign_key")
					? " For a new required relation: migrate it as optional, fill it in, then make it required."
					: "") +
				(manual.some((c) => c.kind === "duplicate" && c.filled)
					? " Another value for the empty rows can solve it as well."
					: ""),
			"EXECUTION_ERROR",
		);
	}
	if (!isInteractive()) {
		throw new CLIError(
			"Existing rows have to be corrected, but stdin is not a TTY. Nothing was changed. " +
				`Add one --resolve per question, or correct the rows first:\n${formatQuestions(conflicts.map(conflictQuestion))}`,
			"EXECUTION_ERROR",
		);
	}

	for (const conflict of conflicts) {
		// Others have no possible action, so they stopped the migration above
		if (conflict.kind === "duplicate") continue;
		logger.log(cyan(conflict.id));
		logger.log("");
		const { options: descriptions } = conflictQuestion(conflict);
		const options = [
			...conflict.possibleActions.map((action, i) => ({
				action,
				description: descriptions[i]!.description,
			})),
			{ action: "cancel" as const, description: "Cancel the migration" },
		];
		const { action, description } = await choose(options);

		if (action === "cancel") return false;
		if (conflict.kind === "missing_value") {
			await askUntilValid(
				`Value for '${conflict.id}': `,
				async (answer) =>
					void (await answerConflict(session, conflict, `value:${answer}`)),
			);
		} else if (conflict.kind === "unfit_value" || action === "set_null") {
			await session.resolveDataConflict(conflict, "set_null");
		} else {
			await askUntilValid(
				`Id of the '${conflict.targetTable}' record: `,
				(answer) => session.resolveDataConflict(conflict, "assign", answer),
			);
		}
		logger.log(green(`  → Resolved as: ${description}`));
		logger.log("");
	}
	return true;
}

async function askUntilValid(
	question: string,
	give: (answer: string) => Promise<void>,
): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		const answer = await ask(question);
		try {
			await give(answer);
			return;
		} catch (error) {
			if (attempt === MAX_ATTEMPTS) {
				throw new CLIError(formatError(error), "EXECUTION_ERROR", error);
			}
			logger.log(yellow(`  ${formatError(error)}`));
		}
	}
}

/**
 * The plan is based on `_datrix`; these errors mean the database does not
 * have the structure recorded there.
 */
function mismatchHint(error: unknown): string {
	return suggestsStructureMismatch(formatError(error))
		? ". The database may not match datrix's records — run 'datrix doctor' to check"
		: "";
}

/**
 * Nothing to migrate only means that the config matches Datrix's records.
 */
async function warnAboutUnenforcedUnique(
	session: MigrationSession,
): Promise<void> {
	const unenforced = await session.findUnenforcedUnique();
	if (unenforced.length === 0) return;
	const list = (title: string, refusesEmpty: boolean): readonly string[] => {
		const lines = unenforced
			.filter((item) => (item.refusesEmpty ?? false) === refusesEmpty)
			.map(({ table, columns }) => `    ${table}: ${columns.join(" + ")}`);
		return lines.length > 0 ? [title, ...lines] : [];
	};
	logger.warn(
		[
			...list(
				"The database accepts duplicates in columns that have to be unique:",
				false,
			),
			...list(
				"The database accepts only one row without a value in unique columns:",
				true,
			),
			"  Run 'datrix doctor' to check this and 'datrix doctor --fix' to repair it.",
		].join("\n"),
	);
}

/** Tables of older versions on MySQL / MariaDB */
async function warnAboutOutdatedText(session: MigrationSession): Promise<void> {
	const tables = (await session.findOutdatedText()).flatMap(
		(group) => group.tables,
	);
	if (tables.length === 0) return;
	logger.warn(
		[
			"Filters and unique fields ignore case and accents in tables from an older version:",
			`    ${tables.join(", ")}`,
			"  Run 'datrix doctor' to check this and 'datrix doctor --fix' to convert them.",
		].join("\n"),
	);
}

/** Indexes of older versions on PostgreSQL / MongoDB */
async function warnAboutOutdatedIndexes(
	session: MigrationSession,
): Promise<void> {
	const indexes = await session.findOutdatedIndexes();
	if (indexes.length === 0) return;
	logger.warn(
		[
			"Indexes from an older version do not help with sorting (orderBy):",
			...indexes.map(({ table, name }) => `    ${table}: ${name}`),
			"  Run 'datrix doctor' to check this and 'datrix doctor --fix' to create them again.",
		].join("\n"),
	);
}

/**
 * Run pending migrations
 */
async function runPendingMigrations(
	session: MigrationSession,
	options: MigrateCommandOptions,
): Promise<void> {
	const answers = new Answers(options.resolve ?? []);

	if (!session.hasChanges()) {
		logger.log("");
		logger.info("No pending migrations - database is up to date");
		await warnAboutUnenforcedUnique(session);
		await warnAboutOutdatedText(session);
		await warnAboutOutdatedIndexes(session);
		logger.log("");
		return;
	}

	if (session.idTypeChange) {
		await runIdTypeChange(session, options);
		return;
	}

	await resolveAmbiguousChanges(session, answers);

	if (
		!(await resolveDataConflicts(session, answers, options.dryRun ?? false))
	) {
		logger.log("");
		logger.info("Migration cancelled");
		return;
	}

	for (const answer of answers.unused) {
		logger.warn(`--resolve "${answer}" matched no question and was ignored`);
	}

	const plan = session.getPlan();

	displayPlan(plan, options.verbose ?? false);

	if (options.dryRun) {
		logger.info("Dry run - no changes applied");
		return;
	}

	if (!options.yes) {
		if (!isInteractive()) {
			throw new CLIError(
				"Cannot ask for confirmation: stdin is not a TTY. " +
					"Use --yes to apply migrations non-interactively.",
				"EXECUTION_ERROR",
			);
		}

		const confirm = await ask("Apply these migrations? (y/N): ");
		if (confirm.toLowerCase() !== "y") {
			logger.log("");
			logger.info("Migration cancelled");
			return;
		}
	}

	spinner.start("Applying migrations...");

	let applyResult: Awaited<ReturnType<MigrationSession["apply"]>>;
	try {
		applyResult = await session.apply();
	} catch (error) {
		spinner.fail("Migration failed");
		throw new CLIError(
			`Failed to apply migrations: ${formatError(error)}${mismatchHint(error)}`,
			"EXECUTION_ERROR",
			error,
		);
	}

	spinner.succeed("Migrations applied successfully");

	logger.log("");
	logger.log("Results:");
	const rows: (readonly string[])[] = [
		["Migration", "Status", "Time (ms)"] as const,
	];

	for (const result of applyResult) {
		const status =
			result.status === "completed" ? green("✔ Success") : red("✖ Failed");
		rows.push([
			result.migration.metadata.name,
			status,
			result.executionTime.toString(),
		] as const);
	}

	printTable(rows);
	logger.log("");
}

/**
 * Dry run for scripts: one JSON document on stdout, never a prompt.
 *
 * Data can only be checked once ambiguous changes are resolved, so answering
 * may reveal further questions. `ready` tells when none are left.
 */
async function printJsonPreview(
	session: MigrationSession,
	options: MigrateCommandOptions,
): Promise<void> {
	const answers = new Answers(options.resolve ?? []);
	const { idTypeChange } = session;
	let questions: readonly Question[] = [];
	let plan: MigrationPlan | null = null;

	if (!idTypeChange) {
		answers.applyToAmbiguous(session);
		questions = session.ambiguous.map(ambiguousQuestion);
		if (questions.length === 0) {
			const conflicts = await findOpenConflicts(session, answers);
			questions = conflicts.map(conflictQuestion);
			plan = session.getPlan();
		}
	}

	const preview = {
		hasChanges: session.hasChanges(),
		ready: questions.length === 0,
		idTypeChange,
		questions,
		unusedAnswers: answers.unused,
		operations: plan && plan.operations.flatMap(describeOperation),
		// For 'datrix doctor'. null: not checked, there are changes to apply first
		unenforcedUnique: session.hasChanges()
			? null
			: await session.findUnenforcedUnique(),
		outdatedText: session.hasChanges()
			? null
			: (await session.findOutdatedText()).flatMap(({ tables }) => tables),
		outdatedIndexes: session.hasChanges()
			? null
			: await session.findOutdatedIndexes(),
	};
	await new Promise<void>((resolve) => {
		process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`, () =>
			resolve(),
		);
	});
}

/**
 * Migrate command handler
 */
export async function migrateCommand(
	options: MigrateCommandOptions,
	session: MigrationSession,
): Promise<void> {
	if (options.json) {
		if (!options.dryRun) {
			throw new CLIError(
				"--json only works together with --dry-run.",
				"MISSING_ARGUMENT",
			);
		}
		await printJsonPreview(session, options);
		return;
	}

	logger.log("");
	logger.info("Datrix Migration Tool");
	logger.log("");

	await runPendingMigrations(session, options);
}

/**
 * Display migration status
 */
export async function displayMigrationStatus(
	session: MigrationSession,
): Promise<void> {
	logger.log("");
	logger.log("Migration Status:");
	logger.log("");

	if (!session.hasChanges()) {
		logger.info("Database is up to date - no pending changes");
		await warnAboutUnenforcedUnique(session);
		await warnAboutOutdatedText(session);
		await warnAboutOutdatedIndexes(session);
	} else if (session.idTypeChange) {
		logger.log(
			yellow(
				`Pending idType change: ${session.idTypeChange.from} → ${session.idTypeChange.to}`,
			),
		);
	} else {
		if (session.ambiguous.length > 0) {
			logger.log(yellow("Ambiguous changes (require resolution):"));
			for (const change of session.ambiguous) {
				logger.log(`  ? ${change.id}`);
			}
			logger.log("");
		}

		try {
			const plan = session.getPlan();
			logger.log(`Tables to create: ${plan.tablesToCreate.length}`);
			logger.log(`Tables to drop: ${plan.tablesToDrop.length}`);
			logger.log(`Tables to alter: ${plan.tablesToAlter.length}`);
			logger.log(`Total operations: ${plan.operations.length}`);
		} catch {
			logger.log(
				"Pending changes detected (resolve ambiguous changes to see details)",
			);
		}
	}

	logger.log("");
}
