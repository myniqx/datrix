/**
 * HTTP server of the panel. It has full access to the database, so every
 * request is checked before anything else happens:
 *
 * - it listens on 127.0.0.1 only
 * - `Host` must be the panel's own address (DNS rebinding)
 * - `Origin`, when sent, must be the panel's own origin (CSRF)
 * - RPC calls need the token of this run
 *
 * No CORS headers are ever sent.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { PanelError, serializeError } from "./errors";
import type { RpcHandler } from "./rpc";
import { decode, encode } from "./shared/codec";
import { RPC_PATH, type RpcResponse } from "./shared/protocol";
import type { StaticFile } from "./static-files";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 20 * 1024 * 1024;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"cross-origin-opener-policy": "same-origin",
	"cross-origin-resource-policy": "same-origin",
	"referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff",
	"x-frame-options": "DENY",
};

/**
 * 'unsafe-inline' styles: positioning by the menu and tooltip library.
 * `imageOrigin` is where uploaded files are, for their thumbnails.
 */
function contentSecurityPolicy(imageOrigin: string | null): string {
	return [
		"default-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		`img-src 'self' data:${imageOrigin === null ? "" : ` ${imageOrigin}`}`,
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'none'",
	].join("; ");
}

export interface PanelServerOptions {
	readonly token: string;
	readonly rpc: RpcHandler;
	readonly files: ReadonlyMap<string, StaticFile>;
	/** Strings removed from error responses */
	readonly secrets: readonly string[];
	/** Origin of uploaded files that the pages may load images from */
	readonly imageOrigin: string | null;
}

class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly error: PanelError,
	) {
		super(error.message);
	}
}

function sameToken(given: string, expected: string): boolean {
	// Hashing gives equal lengths, which timingSafeEqual requires
	const hash = (value: string) => createHash("sha256").update(value).digest();
	return timingSafeEqual(hash(given), hash(expected));
}

function checkAddress(req: IncomingMessage): void {
	const port = req.socket.localPort;
	const hosts = [`${HOST}:${port}`, `localhost:${port}`];
	// Browsers leave out the default port
	if (port === 80) hosts.push(HOST, "localhost");

	const { host, origin } = req.headers;
	if (host === undefined || !hosts.includes(host.toLowerCase())) {
		throw new HttpError(
			403,
			new PanelError("Host not allowed", "PANEL_FORBIDDEN"),
		);
	}
	if (origin !== undefined && origin !== `http://${host.toLowerCase()}`) {
		throw new HttpError(
			403,
			new PanelError("Origin not allowed", "PANEL_FORBIDDEN"),
		);
	}
}

function checkToken(req: IncomingMessage, token: string): void {
	const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
	if (given === undefined || !sameToken(given, token)) {
		throw new HttpError(
			401,
			new PanelError(
				"Missing or wrong token. Open the link printed by `datrix panel`.",
				"PANEL_UNAUTHORIZED",
			),
		);
	}
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req as AsyncIterable<Buffer>) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) {
			throw new HttpError(
				413,
				new PanelError("Request is too large", "PANEL_INVALID_REQUEST"),
			);
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function decodeRequest(body: string): unknown {
	try {
		return decode(body);
	} catch {
		throw new PanelError("Malformed request body", "PANEL_INVALID_REQUEST");
	}
}

function sendJson(
	res: ServerResponse,
	status: number,
	response: RpcResponse,
): void {
	const body = encode(response);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		// The rest of a refused upload is not read
		...(status === 413 && { connection: "close" }),
	});
	res.end(body);
}

async function handleRpc(
	req: IncomingMessage,
	res: ServerResponse,
	options: PanelServerOptions,
): Promise<void> {
	checkToken(req, options.token);
	if (req.method !== "POST") {
		throw new HttpError(
			405,
			new PanelError("Use POST", "PANEL_INVALID_REQUEST"),
		);
	}
	if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
		throw new HttpError(
			415,
			new PanelError(
				"Content-Type must be application/json",
				"PANEL_INVALID_REQUEST",
			),
		);
	}
	const body = await readBody(req);
	const result = await options.rpc(decodeRequest(body));
	sendJson(res, 200, { ok: true, result });
}

function handleStatic(
	req: IncomingMessage,
	res: ServerResponse,
	path: string,
	files: PanelServerOptions["files"],
): void {
	if (req.method !== "GET" && req.method !== "HEAD") {
		throw new HttpError(
			405,
			new PanelError("Use GET", "PANEL_INVALID_REQUEST"),
		);
	}
	// Any other path outside /assets is a route of the web app
	const file =
		files.get(path) ??
		(path.startsWith("/assets/") ? undefined : files.get("/index.html"));
	if (!file) {
		throw new HttpError(
			404,
			new PanelError(
				files.size === 0
					? "The web app is not built. Run `pnpm build` in packages/panel."
					: "Not found",
				"PANEL_NOT_FOUND",
			),
		);
	}
	res.writeHead(200, {
		"content-type": file.contentType,
		"content-length": file.body.length,
		"cache-control": file.immutable
			? "public, max-age=31536000, immutable"
			: "no-cache",
	});
	res.end(req.method === "HEAD" ? undefined : file.body);
}

export function createPanelServer(options: PanelServerOptions): Server {
	const headers = Object.entries({
		...SECURITY_HEADERS,
		"content-security-policy": contentSecurityPolicy(options.imageOrigin),
	});
	return createServer((req, res) => {
		for (const [name, value] of headers) res.setHeader(name, value);
		void (async () => {
			try {
				checkAddress(req);
				const path = (req.url ?? "/").split("?")[0] ?? "/";
				if (path === RPC_PATH) await handleRpc(req, res, options);
				else handleStatic(req, res, path, options.files);
			} catch (error) {
				if (res.headersSent) {
					res.destroy();
					return;
				}
				const [status, cause] =
					error instanceof HttpError
						? [error.status, error.error]
						: [400, error];
				sendJson(res, status, {
					ok: false,
					error: serializeError(cause, options.secrets),
				});
			}
		})().catch(() => {
			// The error itself could not be sent, e.g. it holds a function
			res.destroy();
		});
	});
}

/** Starts listening and returns the port */
export function listen(server: Server, port: number): Promise<number> {
	return new Promise((resolve, reject) => {
		const onError = (error: NodeJS.ErrnoException): void => {
			reject(
				error.code === "EADDRINUSE"
					? new PanelError(
							`Port ${port} is already in use`,
							"PANEL_PORT_IN_USE",
							{ port },
						)
					: error,
			);
		};
		server.once("error", onError);
		server.listen(port, HOST, () => {
			server.off("error", onError);
			resolve((server.address() as AddressInfo).port);
		});
	});
}
