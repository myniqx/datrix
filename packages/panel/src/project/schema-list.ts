/**
 * Finds the list of schemas of a project and adds an entry to it.
 *
 * Recognized is an array literal of names, either directly in the `schemas` of
 * `defineConfig` or in a constant, in the config file or in a file it imports:
 *
 *   export default defineConfig(() => ({ schemas: [userSchema] }));
 *   export const schemas = [userSchema, postSchema];
 *
 * Everything else (spreads, calls, re-exports, path aliases, `require`) returns
 * null: a wrong edit is worse than none. Edits only insert text, the rest of
 * the file stays byte for byte the same.
 */

import { type Token, tokenize } from "./scanner";

interface Import {
	/** Position after the statement */
	readonly end: number;
	readonly typeOnly: boolean;
	readonly from: string;
	readonly quote: '"' | "'";
	readonly semicolon: boolean;
	/** Text between `{` and the first name, when it is on the same line */
	readonly padding: string | undefined;
	readonly bindings: readonly {
		readonly local: string;
		/** `default` and `*` as well */
		readonly imported: string;
	}[];
}

export interface ListEntry {
	readonly name: string;
	/** null: declared in this file */
	readonly from: string | null;
	readonly imported: string | null;
}

export interface SchemaList {
	readonly entries: readonly ListEntry[];
	readonly quote: '"' | "'";
	/** Specifiers of all relative imports */
	readonly relativeImports: readonly string[];
	/** Every word of the file, to avoid a name that has a meaning there */
	readonly words: ReadonlySet<string>;
	/** Adds an import and an entry, null when that cannot be done cleanly */
	add(entry: {
		readonly name: string;
		readonly from: string;
		readonly byDefault: boolean;
	}): readonly Insertion[] | null;
}

export interface Insertion {
	readonly position: number;
	readonly text: string;
}

export type ConfigLayout =
	| { readonly kind: "here"; readonly list: SchemaList }
	/** The list is what this file exports under `imported` */
	| {
			readonly kind: "module";
			readonly from: string;
			readonly imported: string;
	  }
	| null;

export function applyInsertions(
	source: string,
	insertions: readonly Insertion[],
): string {
	return [...insertions]
		.sort((a, b) => b.position - a.position)
		.reduce(
			(text, { position, text: added }) =>
				text.slice(0, position) + added + text.slice(position),
			source,
		);
}

/** Words that can start the statement after a list without a semicolon */
const STATEMENTS = new Set(
	"export import const let var function class type interface enum declare async".split(
		" ",
	),
);

export const isRelative = (from: string): boolean => /^\.\.?(\/|$)/.test(from);

/** The value of a plain string literal, undefined when it has escapes */
function stringValue(token: Token | undefined): string | undefined {
	return token?.kind === "string" && !token.text.includes("\\")
		? token.text.slice(1, -1)
		: undefined;
}

class File {
	readonly tokens: readonly Token[];
	readonly imports: readonly Import[];

	constructor(readonly source: string) {
		this.tokens = tokenize(source);
		this.imports = this.readImports();
	}

	is(index: number, text: string): boolean {
		const token = this.tokens[index];
		return (
			token?.text === text && (token.kind === "punct" || token.kind === "word")
		);
	}

	isWord(index: number): boolean {
		return this.tokens[index]?.kind === "word";
	}

	private newLineBefore(index: number): boolean {
		const token = this.tokens[index];
		const previous = this.tokens[index - 1];
		return (
			token !== undefined &&
			previous !== undefined &&
			/[\r\n]/.test(this.source.slice(previous.end, token.start))
		);
	}

	readonly isStatementEnd = (index: number): boolean => {
		return (
			index >= this.tokens.length ||
			this.is(index, ";") ||
			(this.newLineBefore(index) &&
				this.isWord(index) &&
				STATEMENTS.has(this.tokens[index]!.text))
		);
	};

	private readImports(): Import[] {
		const imports: Import[] = [];
		this.tokens.forEach((token, index) => {
			if (
				token.kind !== "word" ||
				token.text !== "import" ||
				token.parent !== -1 ||
				this.is(index - 1, ".") ||
				this.is(index + 1, "(") ||
				this.is(index + 1, ".")
			) {
				return;
			}
			imports.push(this.readImport(index));
		});
		return imports;
	}

	private readImport(start: number): Import {
		const fail = (): never => {
			throw new UnknownLayout("An import has an unusual form");
		};
		const bindings: { local: string; imported: string }[] = [];
		let index = start + 1;
		let padding: string | undefined;
		let typeOnly = false;

		if (this.tokens[index]?.kind !== "string") {
			if (
				this.is(index, "type") &&
				!this.is(index + 1, "from") &&
				!this.is(index + 1, ",")
			) {
				typeOnly = true;
				index++;
			}
			if (this.isWord(index)) {
				bindings.push({
					local: this.tokens[index]!.text,
					imported: "default",
				});
				index++;
				if (this.is(index, ",")) index++;
			}
			if (this.is(index, "*")) {
				if (!this.is(index + 1, "as") || !this.isWord(index + 2)) fail();
				bindings.push({ local: this.tokens[index + 2]!.text, imported: "*" });
				index += 3;
			} else if (this.is(index, "{")) {
				const brace = this.tokens[index]!;
				const close = brace.match!;
				const first = this.tokens[index + 1]!;
				const gap = this.source.slice(brace.end, first.start);
				if (/^[ \t]*$/.test(gap)) padding = gap;
				for (index++; index < close;) {
					// `type` as a prefix, not as a name
					if (
						this.is(index, "type") &&
						this.isWord(index + 1) &&
						!this.is(index + 1, "as")
					) {
						index += this.is(index + 2, "as") ? 4 : 2;
					} else {
						if (!this.isWord(index)) fail();
						const imported = this.tokens[index]!.text;
						let local = imported;
						if (this.is(index + 1, "as")) {
							index += 2;
							if (!this.isWord(index)) fail();
							local = this.tokens[index]!.text;
						}
						bindings.push({ local, imported });
						index++;
					}
					if (index < close && !this.is(index, ",")) fail();
					if (index < close) index++;
				}
				index = close + 1;
			}
			if (!this.is(index, "from")) fail();
			index++;
		}

		const specifier = this.tokens[index];
		const from = stringValue(specifier);
		if (!specifier || from === undefined) return fail();
		const semicolon = this.is(index + 1, ";");
		if (!semicolon && !this.isStatementEnd(index + 1)) {
			// Without semicolons any statement can follow, but not `with { … }`
			if (!this.newLineBefore(index + 1) || this.is(index + 1, "with")) fail();
		}
		return {
			end: this.tokens[semicolon ? index + 1 : index]!.end,
			typeOnly,
			from,
			quote: specifier.text[0] as '"' | "'",
			semicolon,
			padding,
			bindings,
		};
	}

	findBinding(
		local: string,
	): { statement: Import; imported: string } | undefined {
		const found = this.imports.flatMap((statement) =>
			statement.typeOnly
				? []
				: statement.bindings
						.filter((binding) => binding.local === local)
						.map(({ imported }) => ({ statement, imported })),
		);
		return found.length === 1 ? found[0] : undefined;
	}

	/** Index after `const name [: type] =` at the top level */
	findConstant(name: string, exported: boolean): number | undefined {
		const found = this.tokens.flatMap((token, index) =>
			token.parent === -1 &&
			this.is(index, "const") &&
			this.is(index + 1, name) &&
			(!exported || this.is(index - 1, "export"))
				? [index + 2]
				: [],
		);
		if (found.length !== 1) return undefined;
		return this.skipType(found[0]!);
	}

	/** From after a name to after the `=`, over a simple type annotation */
	private skipType(index: number): number | undefined {
		if (this.is(index, ":")) {
			index++;
			while (
				this.isWord(index) ||
				["[", "]", "<", ">", "."].some((text) => this.is(index, text))
			) {
				index++;
			}
		}
		return this.is(index, "=") ? index + 1 : undefined;
	}

	/** `[a, b]` that is a whole expression. `isEnd` checks what follows. */
	readList(
		open: number,
		isEnd: (index: number) => boolean,
	): SchemaList | undefined {
		if (!this.is(open, "[")) return undefined;
		const close = this.tokens[open]!.match!;
		const names: Token[] = [];
		let comma = false;
		for (let index = open + 1; index < close; index++) {
			const token = this.tokens[index]!;
			if (this.is(index, ",")) {
				if (comma || names.length === 0) return undefined;
				comma = true;
			} else if (token.kind === "word" && (comma || names.length === 0)) {
				names.push(token);
				comma = false;
			} else {
				return undefined;
			}
		}

		let after = close + 1;
		if (this.is(after, "as") && this.is(after + 1, "const")) after += 2;
		if (this.is(after, "satisfies")) {
			after++;
			while (
				!isEnd(after) &&
				(this.isWord(after) ||
					["[", "]", "<", ">", "."].some((text) => this.is(after, text)))
			) {
				after++;
			}
		}
		if (!isEnd(after)) return undefined;

		const entries: ListEntry[] = [];
		for (const { text: name } of names) {
			if (entries.some((entry) => entry.name === name)) return undefined;
			const binding = this.findBinding(name);
			if (binding && binding.imported !== "*") {
				entries.push({
					name,
					from: binding.statement.from,
					imported: binding.imported,
				});
			} else if (!binding && this.findConstant(name, false) !== undefined) {
				entries.push({ name, from: null, imported: null });
			} else {
				return undefined;
			}
		}
		const last = names.at(-1);
		const lastIndex = last === undefined ? open : this.tokens.indexOf(last);

		return {
			entries,
			quote: this.anchor(entries)?.quote ?? '"',
			relativeImports: this.imports
				.map(({ from }) => from)
				.filter((from) => isRelative(from)),
			words: new Set(
				this.tokens
					.filter(({ kind }) => kind === "word")
					.map(({ text }) => text),
			),
			add: ({ name, from, byDefault }) => {
				const statement = this.addImport(entries, name, from, byDefault);
				return (
					statement && [statement, ...this.addEntry(lastIndex, comma, name)]
				);
			},
		};
	}

	/** The import the new one is placed after */
	private anchor(entries: readonly ListEntry[]): Import | undefined {
		return (
			this.imports
				.filter((statement) =>
					statement.bindings.some(
						({ local }) =>
							!statement.typeOnly &&
							entries.some(({ name, from }) => from !== null && name === local),
					),
				)
				.at(-1) ?? this.imports.at(-1)
		);
	}

	/** End of the line at `position` if only a comment follows, and its ending */
	private restOfLine(
		position: number,
	): { readonly end: number; readonly eol: string } | undefined {
		const rest = this.source.slice(position);
		const comment =
			/^(?:[ \t]|\/\*(?:[^*\r\n]|\*(?!\/))*\*\/)*(?:\/\/[^\r\n]*)?(?=(\r?\n)|$)/.exec(
				rest,
			);
		if (!comment) return undefined;
		return {
			end: position + comment[0].length,
			eol: comment[1] ?? (this.source.includes("\r\n") ? "\r\n" : "\n"),
		};
	}

	private addImport(
		entries: readonly ListEntry[],
		name: string,
		from: string,
		byDefault: boolean,
	): Insertion | null {
		const anchor = this.anchor(entries);
		const line = anchor && this.restOfLine(anchor.end);
		if (!anchor || !line) return null;
		const { quote, semicolon } = anchor;
		const padding =
			anchor.padding ??
			this.imports.filter((other) => other.padding !== undefined).at(-1)
				?.padding ??
			" ";
		const binding = byDefault ? name : `{${padding}${name}${padding}}`;
		return {
			position: line.end,
			text: `${line.eol}import ${binding} from ${quote}${from}${quote}${semicolon ? ";" : ""}`,
		};
	}

	/** After the comments of an empty list, if it takes several lines */
	private addFirst(open: Token, name: string): Insertion {
		const inside = this.source.slice(open.end, this.tokens[open.match!]!.start);
		const lines = /^([^]*?)(\r?\n)([ \t]*)$/.exec(inside);
		if (!lines) return { position: open.end, text: name };
		const [, before, eol, indent] = lines as unknown as string[];
		const comment = /\n([ \t]+)\S[^\r\n]*$/.exec(before!)?.[1];
		const step = /^\t/m.test(this.source) ? "\t" : "  ";
		return {
			position: open.end + before!.length,
			text: `${eol}${comment ?? indent! + step}${name},`,
		};
	}

	/** `last` is the last name, or the opening bracket of an empty list */
	private addEntry(last: number, comma: boolean, name: string): Insertion[] {
		const token = this.tokens[last]!;
		if (this.is(last, "[")) return [this.addFirst(token, name)];

		const lineStart =
			Math.max(
				this.source.lastIndexOf("\n", token.start - 1),
				this.source.lastIndexOf("\r", token.start - 1),
			) + 1;
		const indent = this.source.slice(lineStart, token.start);
		const end = comma ? this.tokens[last + 1]!.end : token.end;
		if (!/^[ \t]*$/.test(indent)) {
			return [{ position: end, text: comma ? ` ${name},` : `, ${name}` }];
		}
		// One name per line. The comment after the last one stays with it.
		const line = this.restOfLine(end);
		const eol = line?.eol ?? (this.source.includes("\r\n") ? "\r\n" : "\n");
		const added = `${eol}${indent}${name}${comma ? "," : ""}`;
		if (comma) return [{ position: line?.end ?? end, text: added }];
		return line === undefined || line.end === end
			? [{ position: end, text: `,${added}` }]
			: [
					{ position: end, text: "," },
					{ position: line.end, text: added },
				];
	}

	/** Index of the `{` of the object that the `defineConfig` factory returns */
	findConfigObject(): number | undefined {
		const binding = this.findBinding("defineConfig");
		if (
			binding?.statement.from !== "@datrix/core" ||
			binding.imported !== "defineConfig"
		) {
			return undefined;
		}
		const calls = this.tokens.flatMap((_, index) =>
			this.is(index, "defineConfig") &&
			this.is(index + 1, "(") &&
			!this.is(index - 1, ".")
				? [index + 1]
				: [],
		);
		const open = calls[0];
		if (open === undefined || calls.length > 1) return undefined;
		if (
			!this.is(open + 1, "(") ||
			!this.is(open + 2, ")") ||
			!this.is(open + 3, "=>")
		) {
			return undefined;
		}

		const body = open + 4;
		const callEnd = this.tokens[open]!.match!;
		const endsAt = (index: number): boolean =>
			index === callEnd || (this.is(index, ",") && index + 1 === callEnd);

		if (this.is(body, "(")) {
			const close = this.tokens[body]!.match!;
			return this.is(body + 1, "{") &&
				this.tokens[body + 1]!.match === close - 1 &&
				endsAt(close + 1)
				? body + 1
				: undefined;
		}
		if (!this.is(body, "{")) return undefined;
		const close = this.tokens[body]!.match!;
		if (!endsAt(close + 1)) return undefined;
		return this.findReturnedObject(body, close);
	}

	/** `return { … }`, or `const config = { … }` and `return config` */
	private findReturnedObject(body: number, close: number): number | undefined {
		const inBody = (test: (index: number) => boolean): number[] =>
			this.tokens.flatMap((_, index) =>
				index > body && index < close && test(index) ? [index] : [],
			);
		const returns = inBody((index) => this.is(index, "return"));
		const start = returns[0];
		if (
			start === undefined ||
			returns.length > 1 ||
			this.tokens[start]!.parent !== body
		) {
			return undefined;
		}
		const isEnd = (index: number): boolean =>
			index === close || this.is(index, ";");

		if (this.is(start + 1, "{")) {
			return isEnd(this.tokens[start + 1]!.match! + 1) ? start + 1 : undefined;
		}
		const name = this.tokens[start + 1];
		if (name?.kind !== "word" || !isEnd(start + 2)) return undefined;
		const uses = inBody((index) => this.is(index, name.text));
		const declaration = uses[0]!;
		// Any other use could change the object
		if (
			uses.length !== 2 ||
			!this.is(declaration - 1, "const") ||
			this.tokens[declaration]!.parent !== body
		) {
			return undefined;
		}
		const object = this.skipType(declaration + 1);
		if (object === undefined || !this.is(object, "{")) return undefined;
		const after = this.tokens[object]!.match! + 1;
		return this.is(after, ";") || after === start ? object : undefined;
	}

	/** First and last+1 token of the value of `schemas` */
	findSchemasProperty(object: number): readonly [number, number] | undefined {
		const close = this.tokens[object]!.match!;
		const found: (readonly [number, number])[] = [];
		for (let start = object + 1; start < close;) {
			let end = start;
			while (
				end < close &&
				!(this.is(end, ",") && this.tokens[end]!.parent === object)
			) {
				end++;
			}
			const key = this.tokens[start]!;
			// It could replace `schemas`
			if (key.text === "..." && found.length > 0) return undefined;
			if (key.text === "[") return undefined;
			if (key.text === "schemas" || stringValue(key) === "schemas") {
				if (end === start + 1) found.push([start, end]);
				else if (this.is(start + 1, ":")) found.push([start + 2, end]);
				else return undefined;
			}
			start = end + 1;
		}
		return found.length === 1 ? found[0] : undefined;
	}
}

class UnknownLayout extends Error {}

/** null for everything that cannot be read, whatever the reason */
function attempt<T>(read: () => T | undefined): T | null {
	try {
		return read() ?? null;
	} catch {
		return null;
	}
}

export function readConfig(source: string): ConfigLayout {
	return attempt<NonNullable<ConfigLayout>>(() => {
		const file = new File(source);
		const object = file.findConfigObject();
		const value = object && file.findSchemasProperty(object);
		if (!value) return undefined;
		const [start, end] = value;

		if (file.is(start, "[")) {
			const list = file.readList(start, (index) => index === end);
			return list && { kind: "here", list };
		}
		if (!file.isWord(start) || end !== start + 1) return undefined;
		const name = file.tokens[start]!.text;
		// Once where it comes from and once here: it is not changed or hidden by
		// another variable in between
		const key = file.is(start - 1, ":") ? start - 2 : -1;
		const uses = file.tokens.filter(
			(token, index) =>
				index !== key && token.kind === "word" && token.text === name,
		);
		if (uses.length !== 2) return undefined;
		const binding = file.findBinding(name);
		if (binding) {
			const { from } = binding.statement;
			return binding.imported !== "*" && isRelative(from)
				? { kind: "module", from, imported: binding.imported }
				: undefined;
		}
		const constant = file.findConstant(name, false);
		const list =
			constant === undefined
				? undefined
				: file.readList(constant, file.isStatementEnd);
		return list && { kind: "here", list };
	});
}

/** The list a file exports under a name, or as `default` */
export function readModule(
	source: string,
	exported: string,
): SchemaList | null {
	return attempt(() => {
		const file = new File(source);
		if (exported !== "default") {
			const constant = file.findConstant(exported, true);
			return constant === undefined
				? undefined
				: file.readList(constant, file.isStatementEnd);
		}
		const found = file.tokens.flatMap((token, index) =>
			token.parent === -1 &&
			file.is(index, "export") &&
			file.is(index + 1, "default")
				? [index + 2]
				: [],
		);
		return found.length === 1
			? file.readList(found[0]!, file.isStatementEnd)
			: undefined;
	});
}
