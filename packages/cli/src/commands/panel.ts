/**
 * Panel Command
 *
 * Starts the local web panel. The panel lives in its own package
 * (`@datrix/panel`), which is resolved from the user's project.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Datrix } from "@datrix/core";
import type * as Panel from "@datrix/panel";
import { CLIError } from "../types";
import type { PanelCommandOptions } from "../types";
import { bold, cyan, logger } from "../utils/logger";
import { convertIds } from "./convert-ids";

const PANEL_PACKAGE = "@datrix/panel";

/** Lock files, in the order they are looked for, with the matching command */
const INSTALL_COMMANDS: readonly (readonly [string, string])[] = [
	["pnpm-lock.yaml", "pnpm add -D"],
	["yarn.lock", "yarn add -D"],
	["bun.lock", "bun add -d"],
	["bun.lockb", "bun add -d"],
	["package-lock.json", "npm install -D"],
];

/** The lock file can be in a parent directory (monorepo) */
export function getInstallCommand(directory: string): string {
	let current = resolve(directory);
	for (;;) {
		for (const [lockFile, command] of INSTALL_COMMANDS) {
			if (existsSync(join(current, lockFile))) {
				return `${command} ${PANEL_PACKAGE}`;
			}
		}
		const parent = dirname(current);
		if (parent === current) return `npm install -D ${PANEL_PACKAGE}`;
		current = parent;
	}
}

/**
 * Load `@datrix/panel` from the project: next to the config file, or the
 * working directory.
 */
export async function loadPanel(configPath?: string): Promise<typeof Panel> {
	const cwd = process.cwd();
	const directories = configPath
		? [dirname(resolve(cwd, configPath)), cwd]
		: [cwd];

	for (const directory of directories) {
		let entry: string;
		try {
			entry = createRequire(join(directory, "package.json")).resolve(
				PANEL_PACKAGE,
			);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") {
				continue;
			}
			throw error;
		}
		return (await import(pathToFileURL(entry).href)) as typeof Panel;
	}

	throw new CLIError(
		`The panel is not installed in this project. Install it with:\n\n  ${getInstallCommand(directories[0] ?? cwd)}\n`,
		"EXECUTION_ERROR",
	);
}

/** Parse the value of --port */
export function parsePort(value: string): number {
	const port = Number(value);
	if (!/^\d+$/.test(value) || port > 65535) {
		throw new CLIError(
			`Invalid value for --port: '${value}'. Expected a number from 0 to 65535 (0 picks a free port).`,
			"MISSING_ARGUMENT",
		);
	}
	return port;
}

/** Open the default browser. Failing is fine, the link is printed as well. */
function openBrowser(url: string): void {
	const [command, args] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["rundll32", ["url.dll,FileProtocolHandler", url]]
				: ["xdg-open", [url]];
	const child = spawn(command, args, { stdio: "ignore", detached: true });
	child.on("error", () => {});
	child.unref();
}

/** Resolves on Ctrl+C or when the process is asked to stop */
function waitForStop(): Promise<void> {
	return new Promise((done) => {
		const signals = ["SIGINT", "SIGTERM"] as const;
		const stop = (): void => {
			// A second Ctrl+C kills the process if closing hangs
			for (const signal of signals) process.off(signal, stop);
			done();
		};
		for (const signal of signals) process.on(signal, stop);
	});
}

/**
 * Run the panel until the process is stopped
 */
export async function panelCommand(
	panel: typeof Panel,
	datrix: Datrix,
	options: PanelCommandOptions,
): Promise<void> {
	const handle = await panel.startPanel(datrix, {
		port: options.port,
		convertIds: (session) => convertIds(session),
	});
	const { adapter, host, database } = handle.info;

	console.log();
	logger.success("Datrix Panel is running");
	console.log(`\n  ${bold("URL")}       ${cyan(handle.url)}`);
	console.log(
		`  ${bold("Database")}  ${[adapter, host, database].filter(Boolean).join(" / ")}`,
	);
	console.log(
		"\n  The link gives full access to this database, do not share it.",
	);
	console.log("  Press Ctrl+C to stop.\n");

	if (options.open !== false) openBrowser(handle.url);

	try {
		await waitForStop();
	} finally {
		if (handle.busy) {
			logger.info(
				"Finishing the running database change. Do not interrupt it.",
			);
		}
		await handle.close();
	}
}
