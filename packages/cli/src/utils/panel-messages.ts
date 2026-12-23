/**
 * Messages between `datrix panel` and the process the panel runs in.
 */

import type { PanelInfo } from "@datrix/panel";

export type ToWorker =
	/**
	 * Start the server. With `token` and `port` it takes the place of a panel
	 * that just stopped.
	 */
	| {
			readonly type: "listen";
			readonly port?: number | undefined;
			readonly token?: string | undefined;
	  }
	/** The replacement is ready: finish the open requests and make room */
	| { readonly type: "replace" }
	| { readonly type: "reloadFailed"; readonly message: string }
	| { readonly type: "stop" };

export type FromWorker =
	/** The config is loaded and the database connected */
	| { readonly type: "loaded" }
	| {
			readonly type: "listening";
			readonly url: string;
			readonly port: number;
			readonly token: string;
			readonly info: PanelInfo;
	  }
	| { readonly type: "failed"; readonly message: string }
	/** Asks for a replacement with the config loaded again */
	| { readonly type: "reload" }
	/** The port is free */
	| { readonly type: "closed" };
