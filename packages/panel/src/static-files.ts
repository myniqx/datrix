/**
 * The built web app, read into memory once. Requests are matched against the
 * list of files, so no request path ever reaches the file system.
 */

import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

export interface StaticFile {
	readonly body: Buffer;
	readonly contentType: string;
	/** Name contains a content hash */
	readonly immutable: boolean;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};

/** Files by URL path. Empty when the web app has not been built. */
export async function loadStaticFiles(
	root: string,
): Promise<ReadonlyMap<string, StaticFile>> {
	const files = new Map<string, StaticFile>();
	const entries = await readdir(root, {
		recursive: true,
		withFileTypes: true,
	}).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});

	await Promise.all(
		entries
			.filter((entry) => entry.isFile())
			.map(async (entry) => {
				const path = join(entry.parentPath, entry.name);
				const url = `/${relative(root, path).split(sep).join("/")}`;
				files.set(url, {
					body: await readFile(path),
					contentType:
						CONTENT_TYPES[extname(entry.name)] ?? "application/octet-stream",
					immutable: url.startsWith("/assets/"),
				});
			}),
	);
	return files;
}
