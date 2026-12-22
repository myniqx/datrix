/**
 * @datrix/panel
 *
 * Local web panel for a Datrix project, started by `datrix panel`.
 */

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Datrix } from "@datrix/core";
import { PanelError } from "./errors";
import { getPanelInfo, getSecrets } from "./info";
import { MediaFiles } from "./media";
import { createRpcHandler } from "./rpc";
import { createPanelServer, listen } from "./server";
import type { PanelInfo } from "./shared/protocol";
import { loadStaticFiles } from "./static-files";

export { PanelError } from "./errors";
export type { PanelErrorCode } from "./errors";
export type { PanelInfo } from "./shared/protocol";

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
}

export interface PanelHandle {
	/** Address with the access token in the fragment. Treat it as a password. */
	readonly url: string;
	readonly port: number;
	readonly token: string;
	readonly info: PanelInfo;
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
	const media = new MediaFiles(datrix);
	const server = createPanelServer({
		token,
		rpc: createRpcHandler(datrix, media),
		files: await loadStaticFiles(options.webRoot ?? join(__dirname, "web")),
		secrets: getSecrets(adapter),
		imageOrigin: media.origin(),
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
		close: () =>
			new Promise((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
				server.closeAllConnections();
			}),
	};
}
