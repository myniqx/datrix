/**
 * CLI Type Definitions
 *
 * Types for CLI command parsing, options, and errors.
 */

/**
 * CLI Error class
 */
export class CLIError extends Error {
	constructor(
		message: string,
		public readonly code:
			| "INVALID_COMMAND"
			| "MISSING_ARGUMENT"
			| "FILE_ERROR"
			| "CONFIG_ERROR"
			| "EXECUTION_ERROR",
		public readonly details?: unknown,
	) {
		super(message);
		this.name = "CLIError";
	}
}

/**
 * Parsed command-line arguments
 */
export interface ParsedArgs {
	readonly command?: string | undefined;
	readonly subcommand?: string | undefined;
	readonly args: readonly string[];
	readonly options: Record<string, string | boolean | readonly string[]>;
}

/**
 * Common command options
 */
export interface BaseCommandOptions {
	readonly config?: string | undefined;
	readonly verbose?: boolean | undefined;
}

/**
 * Migrate command options
 */
export interface MigrateCommandOptions extends BaseCommandOptions {
	readonly dryRun?: boolean | undefined;
	readonly yes?: boolean | undefined;
	/** With dryRun: print questions and plan as JSON */
	readonly json?: boolean | undefined;
	/** Answers given up front: `<id>=<action>[:<value>]` */
	readonly resolve?: readonly string[] | undefined;
}

/**
 * Doctor command options
 */
export interface DoctorCommandOptions extends BaseCommandOptions {
	readonly fix?: boolean | undefined;
	readonly nullOrphans?: boolean | undefined;
}

/**
 * Panel command options
 */
export interface PanelCommandOptions extends BaseCommandOptions {
	/** 0 picks a free port; without it the panel uses its default */
	readonly port?: number | undefined;
	/** Open the browser (default: true) */
	readonly open?: boolean | undefined;
}

/**
 * Generate command options
 */
export interface GenerateCommandOptions extends BaseCommandOptions {
	readonly output?: string | undefined;
	readonly force?: boolean | undefined;
}
