/**
 * Every module a published package loads at runtime has to be one of its
 * dependencies or peerDependencies. In the workspace a missing one still
 * resolves, through devDependencies or a parent node_modules, so no other test
 * notices; a clean install fails.
 *
 * Reads the source, because dist can be absent or stale. Type-only imports are
 * removed by the compiler first, as in the build.
 */

import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PACKAGES = path.resolve(__dirname, "../packages");

/**
 * Imports that are not declared on purpose, by package. An import whose module
 * is not a plain string is listed by its source text.
 */
const EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
	"@datrix/cli": [
		// `datrix panel` loads @datrix/panel from the user's project, and prints
		// the install command when it is not there.
		"pathToFileURL(entry).href",
	],
};

interface Manifest {
	readonly name: string;
	readonly private?: boolean;
	readonly dependencies?: Record<string, string>;
	readonly peerDependencies?: Record<string, string>;
}

/** Module names of all imports, re-exports, `import()` and `require()` calls */
function findImports(source: string): string[] {
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: {
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext,
		},
	});
	const file = ts.createSourceFile(
		"module.js",
		outputText,
		ts.ScriptTarget.ESNext,
		true,
	);
	const found: string[] = [];

	const visit = (node: ts.Node): void => {
		let target: ts.Expression | undefined;
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
			target = node.moduleSpecifier;
		} else if (
			ts.isCallExpression(node) &&
			(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
				/^require(\.resolve)?$/.test(node.expression.getText()))
		) {
			target = node.arguments[0];
		}
		if (target) {
			found.push(
				ts.isStringLiteralLike(target) ? target.text : target.getText(),
			);
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return found;
}

/** `@scope/name/sub` → `@scope/name` */
function packageName(specifier: string): string {
	return specifier
		.split("/")
		.slice(0, specifier.startsWith("@") ? 2 : 1)
		.join("/");
}

function findUndeclared(directory: string, manifest: Manifest): string[] {
	const allowed = new Set([
		manifest.name,
		...Object.keys(manifest.dependencies ?? {}),
		...Object.keys(manifest.peerDependencies ?? {}),
	]);
	const exceptions = EXCEPTIONS[manifest.name] ?? [];
	const source = path.join(directory, "src");
	const undeclared: string[] = [];

	for (const file of fs.readdirSync(source, { recursive: true }) as string[]) {
		if (!/\.tsx?$/.test(file) || /\.(test|spec|d)\.tsx?$/.test(file)) continue;
		const code = fs.readFileSync(path.join(source, file), "utf8");
		for (const specifier of findImports(code)) {
			if (
				specifier.startsWith(".") ||
				isBuiltin(specifier) ||
				allowed.has(packageName(specifier)) ||
				exceptions.includes(specifier)
			) {
				continue;
			}
			undeclared.push(`${specifier} (src/${file})`);
		}
	}
	return undeclared;
}

const packages = fs
	.readdirSync(PACKAGES)
	.map((name) => path.join(PACKAGES, name))
	.filter((directory) => fs.existsSync(path.join(directory, "package.json")))
	.map((directory) => ({
		directory,
		manifest: JSON.parse(
			fs.readFileSync(path.join(directory, "package.json"), "utf8"),
		) as Manifest,
	}))
	.filter(({ manifest }) => !manifest.private);

describe("runtime dependencies", () => {
	it("finds every kind of import and leaves out types", () => {
		const imports = findImports(`
			import a from "a";
			import "b/side-effect";
			import type { C } from "type-only";
			import { D } from "used-as-type";
			export { e } from "e";
			export type { F } from "type-export";
			export const load = (x: D | C) => [a, x, import("g"), require("h")];
			export const dynamic = (name: string) => import(name);
		`);
		expect(imports).toEqual(["a", "b/side-effect", "e", "g", "h", "name"]);
	});

	it.each(packages.map((item) => [item.manifest.name, item] as const))(
		"%s declares every module it imports",
		(_name, { directory, manifest }) => {
			expect(findUndeclared(directory, manifest)).toEqual([]);
		},
	);
});
