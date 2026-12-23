/**
 * Files of the project. Every path that comes from the browser or from an
 * import goes through `ProjectFiles.locate`.
 */

import { constants, existsSync, realpathSync } from "node:fs";
import {
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { PanelError } from "../errors";

const SOURCE_EXTENSION = /\.[cm]?[jt]s$/;
/** Everything else could have a meaning in source code or in a shell */
const PATH_SEGMENT = /^[\p{L}\p{N}_@()[\] +-][\p{L}\p{N}_@()[\] .+-]*$/u;

const SKIPPED_DIRECTORIES = new Set([
	"node_modules",
	"dist",
	"build",
	"out",
	"coverage",
	"target",
	"vendor",
]);
const MAX_SEARCHED_ENTRIES = 20_000;
const MAX_SEARCH_DEPTH = 12;

export interface ProjectFile {
	readonly absolute: string;
	/** From the project directory, with forward slashes */
	readonly path: string;
}

function refuse(path: string, reason: string): never {
	throw new PanelError(
		`The panel does not write to '${path}': ${reason}`,
		"PANEL_PATH_REFUSED",
		{ path },
	);
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException).code;
}

/** Nearest directory with a package.json, or the one of the config */
function findRoot(config: string): string {
	const start = dirname(config);
	for (let current = start; ; current = dirname(current)) {
		if (existsSync(join(current, "package.json"))) return current;
		if (dirname(current) === current) return start;
	}
}

export class ProjectFiles {
	/** Without symbolic links */
	readonly root: string;
	readonly config: ProjectFile;

	constructor(configPath: string) {
		const config = realpathSync(configPath);
		this.root = findRoot(config);
		this.config = { absolute: config, path: this.relative(config) };
	}

	relative(absolute: string): string {
		return relative(this.root, absolute).split(sep).join("/");
	}

	private check(absolute: string, shown: string): void {
		const path = relative(this.root, absolute);
		const segments = path.split(sep);
		if (path === "" || isAbsolute(path) || segments[0] === "..") {
			refuse(shown, "it is outside of the project");
		}
		for (const segment of segments) {
			if (segment.startsWith(".") || segment === "node_modules") {
				refuse(shown, "it is in a hidden folder or in node_modules");
			}
			if (!PATH_SEGMENT.test(segment)) {
				refuse(shown, "it contains characters that are not supported");
			}
		}
	}

	/**
	 * A source file inside the project, also after following symbolic links. It
	 * does not have to exist.
	 */
	async locate(path: string): Promise<ProjectFile> {
		if (path.length > 500 || isAbsolute(path) || /[\\\0]/.test(path)) {
			refuse(path, "it has to be a path inside the project, with slashes");
		}
		const target = resolve(this.root, path);
		this.check(target, path);
		if (!SOURCE_EXTENSION.test(target)) {
			refuse(path, "it is not a .ts or .js file");
		}

		// The part that exists can lead somewhere else
		let existing = target;
		let real: string | undefined;
		while (real === undefined) {
			try {
				real = await realpath(existing);
			} catch (error) {
				if (errorCode(error) !== "ENOENT") throw error;
				existing = dirname(existing);
			}
		}
		const absolute = resolve(real, relative(existing, target));
		if (absolute !== target) this.check(absolute, path);
		if (!SOURCE_EXTENSION.test(absolute)) {
			refuse(path, "it is not a .ts or .js file");
		}
		return { absolute, path: this.relative(absolute) };
	}

	async exists(file: ProjectFile): Promise<boolean> {
		try {
			await lstat(file.absolute);
			return true;
		} catch (error) {
			if (errorCode(error) === "ENOENT") return false;
			throw error;
		}
	}

	/** null when it does not exist or is not UTF-8 */
	async read(file: ProjectFile): Promise<string | null> {
		let bytes: Buffer;
		try {
			bytes = await readFile(file.absolute);
		} catch (error) {
			if (["ENOENT", "EISDIR"].includes(errorCode(error) ?? "")) return null;
			throw error;
		}
		const text = bytes.toString("utf8");
		return Buffer.from(text, "utf8").equals(bytes) ? text : null;
	}

	/** The file an import without extension, or with `.js`, refers to */
	async resolveImport(
		importer: ProjectFile,
		from: string,
	): Promise<ProjectFile | null> {
		const base = resolve(dirname(importer.absolute), from);
		const extensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"];
		const candidates = [
			base,
			base.replace(/\.([cm]?)js$/, ".$1ts"),
			...extensions.map((extension) => base + extension),
			...extensions.map((extension) => join(base, `index${extension}`)),
		];
		for (const candidate of candidates) {
			if (!SOURCE_EXTENSION.test(candidate)) continue;
			const isFile = await stat(candidate).then(
				(stats) => stats.isFile(),
				() => false,
			);
			if (!isFile) continue;
			try {
				return await this.locate(this.relative(candidate));
			} catch (error) {
				if (error instanceof PanelError) return null;
				throw error;
			}
		}
		return null;
	}

	/** Never overwrites */
	async create(file: ProjectFile, content: string): Promise<void> {
		await mkdir(dirname(file.absolute), { recursive: true });
		try {
			await writeFile(file.absolute, content, { flag: "wx" });
		} catch (error) {
			if (errorCode(error) === "EEXIST") throw alreadyExists(file);
			throw error;
		}
	}

	/** Takes `create` back */
	async remove(file: ProjectFile): Promise<void> {
		await unlink(file.absolute);
	}

	async replace(file: ProjectFile, content: string): Promise<void> {
		// Not through a link that was put there in the meantime
		const handle = await open(
			file.absolute,
			constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
		);
		try {
			await handle.writeFile(content);
		} finally {
			await handle.close();
		}
	}

	/** Source files that start with `header` */
	async findByHeader(header: string): Promise<{
		readonly files: readonly string[];
		readonly complete: boolean;
	}> {
		const files: string[] = [];
		let left = MAX_SEARCHED_ENTRIES;
		let complete = true;

		let level = [this.root];
		for (let depth = 0; level.length > 0; depth++) {
			if (depth > MAX_SEARCH_DEPTH) return { files, complete: false };
			const next: string[] = [];
			for (const directory of level) {
				const entries = await readdir(directory, {
					withFileTypes: true,
				}).catch(() => []);
				for (const entry of entries) {
					if (left-- <= 0) return { files, complete: false };
					if (entry.name.startsWith(".")) continue;
					const path = join(directory, entry.name);
					// Links are neither
					if (entry.isDirectory()) {
						if (!SKIPPED_DIRECTORIES.has(entry.name)) next.push(path);
					} else if (entry.isFile() && /\.[cm]?ts$/.test(entry.name)) {
						const found = await startsWith(path, header).catch(() => {
							complete = false;
							return false;
						});
						if (found) files.push(this.relative(path));
					}
				}
			}
			level = next;
		}
		return { files: files.sort(), complete };
	}
}

export function alreadyExists(file: ProjectFile): PanelError {
	return new PanelError(
		`The file '${file.path}' already exists and is not overwritten`,
		"PANEL_FILE_EXISTS",
		{ path: file.path },
	);
}

async function startsWith(path: string, header: string): Promise<boolean> {
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(Buffer.byteLength(header) + 3);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		return hasHeader(buffer.toString("utf8", 0, bytesRead), header);
	} finally {
		await handle.close();
	}
}

export const hasHeader = (content: string, header: string): boolean =>
	content.replace(/^\ufeff/, "").startsWith(header);
