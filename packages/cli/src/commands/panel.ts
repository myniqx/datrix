/**
 * Panel Command
 *
 * Starts the local web panel. The panel lives in its own package
 * (`@datrix/panel`), which is resolved from the user's project.
 */

import { type ChildProcess, fork, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Panel from "@datrix/panel";
import { CLIError } from "../types";
import type { PanelCommandOptions } from "../types";
import { bold, cyan, formatError, logger } from "../utils/logger";
import type { FromWorker, ToWorker } from "../utils/panel-messages";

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

type Listening = Extract<FromWorker, { type: "listening" }>;
type StopSignal = "SIGINT" | "SIGTERM";
const STOP_SIGNALS: readonly StopSignal[] = ["SIGINT", "SIGTERM"];

/** Marks the process the panel runs in. It is started over IPC only. */
export const WORKER_VARIABLE = "DATRIX_PANEL_WORKER";
/** A database that does not answer must not block reloading for good */
const RELOAD_TIMEOUT = 60_000;
/** Time to disconnect for a panel that was replaced */
const RETIRE_TIMEOUT = 15_000;

export const isPanelWorker = (): boolean =>
	process.env[WORKER_VARIABLE] !== undefined && process.send !== undefined;

/** Whether this process takes the place of a panel that is still running */
export const isReloadWorker = (): boolean =>
	process.env[WORKER_VARIABLE] === "reload";

/** Starts this program again, with the same arguments */
function forkSelf(purpose: "start" | "reload"): ChildProcess {
	const [, script, ...args] = process.argv;
	return fork(script!, args, {
		env: { ...process.env, [WORKER_VARIABLE]: purpose },
		stdio: ["inherit", "inherit", "inherit", "ipc"],
	});
}

/** A process with a panel, as seen from the one the user started */
class PanelProcess {
	private readonly messages: FromWorker[] = [];
	private wake: () => void = () => {};
	private ended = false;
	readonly exit: Promise<number>;
	onReload: () => void = () => {};

	constructor(private readonly child: ChildProcess) {
		child.on("message", (message: FromWorker) => {
			if (message.type === "reload") {
				this.onReload();
				return;
			}
			this.messages.push(message);
			this.wake();
		});
		this.exit = new Promise((resolve) => {
			const end = (code: number | null): void => {
				this.ended = true;
				this.wake();
				resolve(code ?? 1);
			};
			child.once("exit", end);
			child.once("error", (error) => {
				this.messages.push({ type: "failed", message: error.message });
				end(1);
			});
		});
	}

	send(message: ToWorker): void {
		// Fails when the process is gone, which `exit` tells as well
		if (this.child.connected) this.child.send(message, () => {});
	}

	kill(): void {
		if (!this.ended) this.child.kill("SIGKILL");
	}

	/** Waits for a message. Throws if the process fails or ends before that. */
	async wait<T extends "loaded" | "listening" | "closed">(
		type: T,
	): Promise<Extract<FromWorker, { type: T }>> {
		for (;;) {
			const message = this.messages.shift();
			if (message?.type === type) {
				return message as Extract<FromWorker, { type: T }>;
			}
			if (message?.type === "failed") throw new WorkerError(message.message);
			if (message) continue;
			if (this.ended) {
				throw new WorkerError(
					"The process of the panel ended, see the output in the terminal",
				);
			}
			await new Promise<void>((resolve) => (this.wake = resolve));
		}
	}
}

class WorkerError extends CLIError {
	constructor(message: string) {
		super(message, "EXECUTION_ERROR");
	}
}

/**
 * Run the panel until the process is stopped, and return the exit code.
 *
 * The panel runs in a process of its own: modules that were loaded once cannot
 * be loaded again in the same one, so reading the config again takes a new
 * process. The new one replaces the old one only after its config was loaded
 * and its database connected.
 */
export async function panelCommand(
	options: PanelCommandOptions,
	start: (purpose: "start" | "reload") => ChildProcess = forkSelf,
): Promise<number> {
	const processes = new Set<PanelProcess>();
	const startProcess = (purpose: "start" | "reload"): PanelProcess => {
		const started = new PanelProcess(start(purpose));
		processes.add(started);
		void started.exit.then(() => processes.delete(started));
		return started;
	};
	const killAll = (): void => processes.forEach((one) => one.kill());

	let current = startProcess("start");
	let next: PanelProcess | undefined;
	let isListening = false;
	let stopping = false;
	let finish: (code: number) => void = () => {};
	let fail: (error: unknown) => void = () => {};
	const finished = new Promise<number>((resolve, reject) => {
		finish = resolve;
		fail = reject;
	});
	// It can fail before anything waits for it
	finished.catch(() => {});

	const onSignal = (signal: StopSignal): void => {
		// Nothing to finish while it starts. A second Ctrl+C ends it in any case.
		if (!isListening || stopping) {
			killAll();
			for (const other of STOP_SIGNALS) process.off(other, onSignal);
			process.kill(process.pid, signal);
			return;
		}
		stopping = true;
		next?.kill();
		current.send({ type: "stop" });
	};
	for (const signal of STOP_SIGNALS) process.on(signal, onSignal);

	/** `current` ends on its own only after an error, or when asked to stop */
	const watch = (): void => {
		const watched = current;
		void watched.exit.then((code) => {
			if (watched !== current) return;
			next?.kill();
			finish(stopping ? code : code || 1);
		});
		watched.onReload = () => {
			if (!next && !stopping) void reload();
		};
	};

	const reload = async (): Promise<void> => {
		const old = current;
		const candidate = startProcess("reload");
		next = candidate;
		logger.info("Loading the config again");
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			candidate.kill();
		}, RELOAD_TIMEOUT);
		try {
			await candidate.wait("loaded");
		} catch (error) {
			next = undefined;
			candidate.kill();
			if (stopping) return;
			const message = timedOut
				? `The config did not load within ${RELOAD_TIMEOUT / 1000} seconds`
				: formatError(error);
			logger.error(`${message}\nThe panel goes on with the previous config.`);
			old.send({ type: "reloadFailed", message });
			return;
		} finally {
			clearTimeout(timer);
		}
		if (stopping) return;

		// From here on the new one is responsible, also for Ctrl+C
		current = candidate;
		next = undefined;
		watch();
		old.send({ type: "replace" });
		try {
			// It can also be gone already
			await old.wait("closed").catch(() => {});
			const retire = setTimeout(() => old.kill(), RETIRE_TIMEOUT);
			void old.exit.then(() => clearTimeout(retire));
			if (stopping) return;
			candidate.send({
				type: "listen",
				port: address.port,
				token: address.token,
			});
			await candidate.wait("listening");
			logger.success("The panel uses the new config");
		} catch (error) {
			if (!stopping) fail(error);
		}
	};

	let address: Listening;
	try {
		await current.wait("loaded");
		current.send({ type: "listen", port: options.port });
		address = await current.wait("listening");
		isListening = true;
		watch();
		printAddress(address);
		if (options.open !== false) openBrowser(address.url);
		const code = await finished;
		await Promise.all([...processes].map((one) => one.exit));
		return code;
	} finally {
		killAll();
		for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
	}
}

function printAddress({ url, info }: Listening): void {
	const { adapter, host, database } = info;
	console.log();
	logger.success("Datrix Panel is running");
	console.log(`\n  ${bold("URL")}       ${cyan(url)}`);
	console.log(
		`  ${bold("Database")}  ${[adapter, host, database].filter(Boolean).join(" / ")}`,
	);
	console.log(
		"\n  The link gives full access to this database, do not share it.",
	);
	console.log("  Press Ctrl+C to stop.\n");
}
