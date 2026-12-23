/**
 * Names for a new schema, after the ones the project already uses.
 */

import { readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import type { ProjectFile, ProjectFiles } from "./files";
import { isRelative, type ListEntry, type SchemaList } from "./schema-list";

const DEFAULT_DIRECTORY = "schemas";
const DEFAULT_SUFFIX = ".schema";

const SOURCE_FILE = /^(.+?)((?:\.[a-z]+)*)\.[cm]?[jt]s$/i;

/** Words that cannot be the name of a constant in a module */
const RESERVED = new Set(
	"abstract arguments await break case catch class const continue debugger default defineSchema delete do else enum eval export exports extends false finally for function if implements import in instanceof interface let module new null package private protected public require return static super switch this throw true try typeof undefined var void while with yield".split(
		" ",
	),
);

function wordsOf(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
		.split("_")
		.filter((word) => word !== "");
}

const capitalize = (word: string): string =>
	word.charAt(0).toUpperCase() + word.slice(1);

const toPascal = (name: string): string =>
	wordsOf(name).map(capitalize).join("");

const toCamel = (name: string): string => {
	const [first = "", ...rest] = wordsOf(name);
	return first.toLowerCase() + rest.map(capitalize).join("");
};

/** `userSchema`, `UserSchema`, `User` or `user`, like the existing entries */
export function chooseConstant(
	name: string,
	entries: readonly ListEntry[],
	taken: ReadonlySet<string>,
): string {
	const every = (pattern: RegExp): boolean =>
		entries.length > 0 && entries.every((entry) => pattern.test(entry.name));
	const base = every(/^[A-Z]/) ? toPascal(name) : toCamel(name);
	const plain = entries.length > 0 && !every(/Schema$/);

	const candidates = [...(plain ? [base] : []), `${base}Schema`];
	for (let number = 2; ; number++) {
		const candidate = candidates.shift() ?? `${base}Schema${number}`;
		if (!taken.has(candidate) && !RESERVED.has(candidate)) return candidate;
	}
}

/** Path for the file of a new schema, from the project directory */
export async function chooseFileName(
	files: ProjectFiles,
	found: { readonly file: ProjectFile; readonly list: SchemaList } | null,
	name: string,
): Promise<string> {
	const listFile = found?.file ?? files.config;
	const sources = new Map<string, number>();
	for (const { from } of found?.list.entries ?? []) {
		if (from !== null && isRelative(from)) {
			sources.set(from, (sources.get(from) ?? 0) + 1);
		}
	}
	const directories = new Set<string>();
	const examples: string[] = [];
	for (const [from, count] of sources) {
		const file = await files.resolveImport(listFile, from);
		if (!file) continue;
		directories.add(posix.dirname(file.path));
		// A file with several schemas says nothing about the names of files
		if (count === 1) examples.push(posix.basename(file.path));
	}

	let directory: string;
	if (directories.size === 1) {
		directory = [...directories][0]!;
	} else if (listFile.absolute === files.config.absolute) {
		directory = posix.join(posix.dirname(listFile.path), DEFAULT_DIRECTORY);
	} else {
		directory = posix.dirname(listFile.path);
	}

	let evidence = examples.filter((file) => !/^index\./.test(file));
	if (evidence.length === 0) {
		const siblings = await readdir(join(files.root, directory)).catch(() => []);
		evidence = siblings.filter((file) => /\.schema\.[cm]?[jt]s$/.test(file));
	}
	const parts = evidence.flatMap((file) => {
		const match = SOURCE_FILE.exec(file);
		return match ? [{ base: match[1]!, suffix: match[2]! }] : [];
	});
	const suffixes = new Set(parts.map(({ suffix }) => suffix));
	const suffix =
		suffixes.size === 1 && examples.length > 0
			? [...suffixes][0]!
			: DEFAULT_SUFFIX;

	const some = (pattern: RegExp): boolean =>
		parts.some(({ base }) => pattern.test(base));
	const words = wordsOf(name).map((word) => word.toLowerCase());
	let base = words.join("-");
	if (!some(/-/)) {
		if (some(/_/)) base = words.join("_");
		else if (some(/^[A-Z]/)) base = toPascal(name);
		else if (some(/[A-Z]/)) base = toCamel(name);
	}
	const extension = posix.extname(listFile.path);
	return posix.join(directory, `${base}${suffix}${extension}`);
}

/** How `importer` refers to `file`, with an extension if it uses them */
export function chooseImportPath(
	importer: ProjectFile,
	file: ProjectFile,
	relativeImports: readonly string[],
): string {
	const path = posix.relative(posix.dirname(importer.path), file.path);
	const extension = posix.extname(path);
	const used = relativeImports
		.map((from) => /\.[cm]?[jt]s$/.exec(from)?.[0])
		.filter((found) => found !== undefined);
	// Node needs the extension in JavaScript modules
	const isStrict =
		relativeImports.length === 0 && !/\.ts$/.test(posix.extname(importer.path));

	let shown = "";
	if (used.some((found) => found.endsWith("ts"))) shown = extension;
	else if (used.length > 0 || isStrict) shown = extension.replace("ts", "js");

	const start = path.startsWith(".") ? "" : "./";
	return `${start}${path.slice(0, -extension.length)}${shown}`;
}
