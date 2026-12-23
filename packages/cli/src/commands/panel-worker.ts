/**
 * The process the panel runs in, started by `panelCommand`. It loads the config
 * and serves the panel until it is stopped or replaced.
 */

import type { Datrix } from "@datrix/core";
import type * as Panel from "@datrix/panel";
import { generateTypesFile } from "../type-generator/schema-types";
import { CLIError } from "../types";
import { loadConfig, resolveConfigPath } from "../utils/config-loader";
import { formatError, logger } from "../utils/logger";
import type { FromWorker, ToWorker } from "../utils/panel-messages";
import { convertIds } from "./convert-ids";
import { isReloadWorker, loadPanel, WORKER_VARIABLE } from "./panel";

/** The browser waits for answers of the panel that is being replaced */
const REPLACE_TIMEOUT = 10_000;
/** How long to try the port of the panel that was just replaced */
const PORT_TIMEOUT = 5_000;

/** Resolves when the message is sent, so that the process can end after it */
function send(message: FromWorker): Promise<void> {
	return new Promise((resolve) => {
		if (!process.connected) return resolve();
		process.send!(message, undefined, undefined, () => resolve());
	});
}

type Ending = "stop" | "replace";

export async function panelWorker(
	options: { readonly config?: string | undefined; readonly verbose: boolean },
	ref: { datrix: Datrix | undefined },
): Promise<number> {
	const isReload = isReloadWorker();
	// Not for programs that the config starts
	delete process.env[WORKER_VARIABLE];

	let listen: (message: Extract<ToWorker, { type: "listen" }>) => void;
	const listening = new Promise<Extract<ToWorker, { type: "listen" }>>(
		(resolve) => (listen = resolve),
	);
	let end: (ending: Ending) => void;
	const ended = new Promise<Ending>((resolve) => (end = resolve));
	let isLoading = true;
	let reload: PromiseWithResolvers | undefined;

	const stop = (): void => {
		// There is nothing to finish yet
		if (isLoading) process.exit(1);
		reload?.reject(new CLIError("The panel is stopping", "EXECUTION_ERROR"));
		end("stop");
	};
	// Ctrl+C reaches both processes. The other one decides, and it also tells
	// this one to stop by ending itself.
	process.on("SIGINT", () => {});
	process.on("SIGTERM", stop);
	process.on("disconnect", stop);
	process.on("message", (message: ToWorker) => {
		switch (message.type) {
			case "listen":
				return listen(message);
			case "replace":
				reload?.resolve();
				return end("replace");
			case "reloadFailed":
				reload?.reject(new CLIError(message.message, "CONFIG_ERROR"));
				reload = undefined;
				return;
			case "stop":
				return stop();
		}
	});

	try {
		// Before connecting: a missing package is reported right away
		const panel = await loadPanel(options.config);
		const configPath = await resolveConfigPath(options.config);
		// After a change in the panel, the user confirms the migration there
		const datrix = await loadConfig(options.config, {
			skipAutoMigration: isReload,
		});
		ref.datrix = datrix;
		isLoading = false;
		await send({ type: "loaded" });

		const start = await Promise.race([listening, ended]);
		if (typeof start === "string") return 0;

		const handle = await startPanel(panel, datrix, {
			port: start.port,
			token: start.token,
			convertIds: (session) => convertIds(session),
			project: {
				configPath,
				reload: () => {
					reload = withResolvers();
					void send({ type: "reload" });
					return reload.promise;
				},
				generateTypes: () =>
					generateTypesFile(datrix.getAllSchemas(), {
						idType: datrix.getSchemas().getIdType(),
					}),
			},
		});
		const { url, port, token, info } = handle;
		await send({ type: "listening", url, port, token, info });

		const ending = await ended;
		if (handle.busy) {
			logger.info(
				"Finishing the running database change. Do not interrupt it.",
			);
		}
		await handle.close(
			ending === "replace" ? { timeout: REPLACE_TIMEOUT } : {},
		);
		if (ending === "replace") await send({ type: "closed" });
		return 0;
	} catch (error) {
		if (options.verbose) console.error(error);
		await send({ type: "failed", message: formatError(error) });
		return 1;
	}
}

/** A port that was just released can be taken for a moment longer */
async function startPanel(
	panel: typeof Panel,
	datrix: Datrix,
	options: Panel.PanelOptions,
): Promise<Panel.PanelHandle> {
	const until = Date.now() + (options.token === undefined ? 0 : PORT_TIMEOUT);
	for (;;) {
		try {
			return await panel.startPanel(datrix, options);
		} catch (error) {
			const { code } = error as { code?: unknown };
			if (code !== "PANEL_PORT_IN_USE" || Date.now() >= until) throw error;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
}

interface PromiseWithResolvers {
	readonly promise: Promise<void>;
	readonly resolve: () => void;
	readonly reject: (error: Error) => void;
}

function withResolvers(): PromiseWithResolvers {
	let resolve: () => void = () => {};
	let reject: (error: Error) => void = () => {};
	const promise = new Promise<void>((onResolve, onReject) => {
		resolve = onResolve;
		reject = onReject;
	});
	return { promise, resolve, reject };
}
