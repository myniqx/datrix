/**
 * @datrix/panel
 *
 * Local web panel for a Datrix project, started by `datrix panel`.
 */

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Datrix } from "@datrix/core";
import { imageOrigins } from "./display";
import { PanelError } from "./errors";
import { getPanelInfo, getSecrets } from "./info";
import { Jobs } from "./jobs";
import { MediaFiles } from "./media";
import type { ConvertIds } from "./migrations";
import { createRpcHandler } from "./rpc";
import { createPanelServer, listen } from "./server";
import type { PanelInfo } from "./shared/protocol";
import { loadStaticFiles } from "./static-files";

export { PanelError } from "./errors";
export type { PanelErrorCode } from "./errors";
export type { ConvertIds } from "./migrations";
export type { IdConversion, PanelInfo } from "./shared/protocol";

export const DEFAULT_PANEL_PORT = 4680;
/** Ports tried after the default one before giving up */
const PORT_ATTEMPTS = 10;

export interface PanelOptions {
	/**
	 * Port to listen on, 0 for any free one. Without it the first free port from
	 * `DEFAULT_PANEL_PORT` on is used.
	 */
	readonly port?: number | undefined;
	/** Directory of the built web app. Defaults to the one in this package. */
	readonly webRoot?: string | undefined;
	/**
	 * Converts all ids after `idType` was changed in the config, and backs up the
	 * database first. Without it the panel refers to `datrix migrate`.
	 */
	readonly convertIds?: ConvertIds | undefined;
}

export interface PanelHandle {
	/** Address with the access token in the fragment. Treat it as a password. */
	readonly url: string;
	readonly port: number;
	readonly token: string;
	readonly info: PanelInfo;
	/** A migration or repair is running */
	readonly busy: boolean;
	/** Waits for a running migration or repair */
	close(): Promise<void>;
}

/**
 * Start the panel for an initialized Datrix instance. The caller keeps the
 * instance and shuts it down after `close()`.
 */
export async function startPanel(
	datrix: Datrix,
	options: PanelOptions = {},
): Promise<PanelHandle> {
	const adapter = datrix.getAdapter();
	const token = randomBytes(32).toString("base64url");
	const secrets = getSecrets(adapter);
	const media = new MediaFiles(datrix);
	const jobs = new Jobs();
	const server = createPanelServer({
		token,
		rpc: createRpcHandler(datrix, media, jobs, {
			secrets,
			convertIds: options.convertIds,
		}),
		files: await loadStaticFiles(options.webRoot ?? join(__dirname, "web")),
		secrets,
		imageOrigins: imageOrigins(datrix, media),
	});

	const first = options.port ?? DEFAULT_PANEL_PORT;
	const last = options.port ?? DEFAULT_PANEL_PORT + PORT_ATTEMPTS;
	let port: number | undefined;
	for (let candidate = first; port === undefined; candidate++) {
		try {
			port = await listen(server, candidate);
		} catch (error) {
			const inUse =
				error instanceof PanelError && error.code === "PANEL_PORT_IN_USE";
			if (!inUse || candidate >= last) throw error;
		}
	}

	return {
		url: `http://127.0.0.1:${port}/#token=${token}`,
		port,
		token,
		info: getPanelInfo(adapter),
		get busy() {
			return jobs.changing;
		},
		close: async () => {
			const closed = new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
			await jobs.stop();
			// Lets responses finish: the browser is waiting for the result
			const idle = setInterval(() => server.closeIdleConnections(), 20);
			const rest = setTimeout(() => server.closeAllConnections(), 1000);
			await closed.finally(() => {
				clearInterval(idle);
				clearTimeout(rest);
			});
		},
	};
}
