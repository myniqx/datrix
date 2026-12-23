/**
 * Every name that the READMEs and the docs import from a `@datrix/*` package
 * has to be exported by it.
 *
 * Reads the source, because dist can be absent or stale.
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const PACKAGES = path.join(ROOT, "packages");
const DOCS = path.join(ROOT, "datrix-web/src/docs");

/** Source directories by package name */
const packages = new Map(
	fs
		.readdirSync(PACKAGES)
		.map((name) => path.join(PACKAGES, name))
		.filter((directory) => fs.existsSync(path.join(directory, "package.json")))
		.map((directory) => {
			const manifest = fs.readFileSync(path.join(directory, "package.json"));
			const { name } = JSON.parse(manifest.toString()) as { name: string };
			return [name, path.join(directory, "src/index.ts")] as const;
		}),
);

const parse = (name: string, code: string) =>
	ts.createSourceFile(name, code, ts.ScriptTarget.ESNext, true);

function resolveModule(specifier: string, from: string): string | undefined {
	if (!specifier.startsWith(".")) return packages.get(specifier);
	const base = path.resolve(path.dirname(from), specifier);
	return [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find(
		(file) => fs.existsSync(file),
	);
}

const exportsOf = new Map<string, Set<string>>();

/** Names a module exports, types included */
function findExports(file: string): Set<string> {
	const known = exportsOf.get(file);
	if (known) return known;
	const names = new Set<string>();
	exportsOf.set(file, names);

	for (const node of parse(file, fs.readFileSync(file, "utf8")).statements) {
		if (ts.isExportDeclaration(node)) {
			const { exportClause, moduleSpecifier } = node;
			if (exportClause && ts.isNamedExports(exportClause)) {
				for (const { name } of exportClause.elements) names.add(name.text);
			} else if (exportClause) {
				names.add(exportClause.name.text);
			} else if (moduleSpecifier && ts.isStringLiteral(moduleSpecifier)) {
				const target = resolveModule(moduleSpecifier.text, file);
				if (!target) continue;
				for (const name of findExports(target)) {
					if (name !== "default") names.add(name);
				}
			}
		} else if (ts.isExportAssignment(node)) {
			names.add("default");
		} else if (
			ts.canHaveModifiers(node) &&
			ts
				.getModifiers(node)
				?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
		) {
			if (ts.isVariableStatement(node)) {
				for (const { name } of node.declarationList.declarations) {
					names.add(name.getText());
				}
			} else {
				const { name } = node as ts.DeclarationStatement;
				if (name) names.add(name.getText());
			}
		}
	}
	return names;
}

/** Imports from `@datrix/*` in the code blocks of a document */
function findImports(document: string): { module: string; names: string[] }[] {
	const imports: { module: string; names: string[] }[] = [];
	for (const [, code] of document.matchAll(
		/^[ \t]*```(?:ts|tsx|typescript|js|jsx|javascript)\b[^\n]*\n([\s\S]*?)^[ \t]*```/gm,
	)) {
		// Examples can have several files or "..." in them; the parser goes on
		for (const node of parse("example.tsx", code!).statements) {
			if (
				!ts.isImportDeclaration(node) ||
				!ts.isStringLiteral(node.moduleSpecifier) ||
				!node.moduleSpecifier.text.startsWith("@datrix/")
			) {
				continue;
			}
			const names = node.importClause?.name ? ["default"] : [];
			const bindings = node.importClause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings)) {
				for (const { name, propertyName } of bindings.elements) {
					names.push((propertyName ?? name).text);
				}
			}
			imports.push({ module: node.moduleSpecifier.text, names });
		}
	}
	return imports;
}

function findMissing(document: string): string[] {
	return findImports(document).flatMap(({ module, names }) => {
		const index = packages.get(module);
		if (!index) return [`${module} does not exist`];
		const exported = findExports(index);
		return names
			.filter((name) => !exported.has(name))
			.map((name) => `${name} from ${module}`);
	});
}

const documents = [
	path.join(ROOT, "README.md"),
	...fs
		.readdirSync(PACKAGES)
		.map((name) => path.join(PACKAGES, name, "README.md")),
	...(fs.readdirSync(DOCS, { recursive: true }) as string[])
		.filter((name) => name.endsWith(".mdx"))
		.map((name) => path.join(DOCS, name)),
].filter((file) => fs.existsSync(file));

describe("documented imports", () => {
	it("finds names that are not exported", () => {
		const document = [
			"```typescript",
			'import { defineSchema, type DatrixEntry, nope } from "@datrix/core"',
			"const config = { ... }",
			'import type { Missing as Other } from "@datrix/api"',
			'import { x } from "@datrix/nothing"',
			"```",
			'import { ignored } from "@datrix/core"',
		].join("\n");
		expect(findMissing(document)).toEqual([
			"nope from @datrix/core",
			"Missing from @datrix/api",
			"@datrix/nothing does not exist",
		]);
	});

	it.each(documents.map((file) => [path.relative(ROOT, file), file]))(
		"%s imports only what exists",
		(_name, file) => {
			expect(findMissing(fs.readFileSync(file!, "utf8"))).toEqual([]);
		},
	);
});
