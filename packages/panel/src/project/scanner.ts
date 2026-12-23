/**
 * Splits TypeScript or JavaScript into tokens, just well enough to find a list
 * of schemas and the imports of a file.
 *
 * It is not a parser: whatever it cannot read with certainty throws
 * `UnreadableSource`, and the panel then leaves the file alone. The parser of
 * the `typescript` package is not used, because many projects do not have it at
 * hand (or a different major version), and there would have to be a way without
 * it anyway.
 */

export class UnreadableSource extends Error {}

export interface Token {
	readonly kind: "word" | "string" | "template" | "number" | "regex" | "punct";
	readonly text: string;
	readonly start: number;
	readonly end: number;
	/** Index of the bracket this token is in, -1 at the top level */
	readonly parent: number;
	/** Index of the matching bracket */
	match?: number;
}

const WORD = /[\p{ID_Start}$_#][\p{ID_Continue}$\u200c\u200d]*/uy;
const NUMBER = /\.?\d[\w.]*/y;
const SPACE = /[\s\ufeff]+/y;
const LINE_COMMENT = /\/\/[^\r\n\u2028\u2029]*/y;
const BLOCK_COMMENT = /\/\*[^]*?\*\//y;
const STRING = /"(?:[^"\\\r\n]|\\[^])*"|'(?:[^'\\\r\n]|\\[^])*'/y;
const REGEX =
	/\/(?:[^/\\[\r\n]|\\[^\r\n]|\[(?:[^\]\\\r\n]|\\[^\r\n])*\])+\/[a-z]*/y;

const CLOSING: Readonly<Record<string, string>> = {
	"(": ")",
	"[": "]",
	"{": "}",
};

/** Words after which a slash starts a regular expression */
const OPERATOR_WORDS = new Set(
	"return typeof case in of delete void instanceof new do else throw await yield".split(
		" ",
	),
);

function slashIsDivision(previous: Token | undefined): boolean {
	if (!previous) return false;
	if (previous.kind === "word") return !OPERATOR_WORDS.has(previous.text);
	if (previous.kind !== "punct" || previous.text === "]") return true;
	// `(a) / b` or `if (a) /b/`: cannot be told apart here
	if (previous.text === ")" || previous.text === "}") {
		throw new UnreadableSource("A slash after a bracket is ambiguous");
	}
	return false;
}

export function tokenize(source: string): readonly Token[] {
	return new Scanner(source).run();
}

class Scanner {
	private position = 0;

	constructor(private readonly source: string) {}

	run(): Token[] {
		// Hashbang line
		if (this.source.startsWith("#!")) this.read(/#![^\r\n]*/y);
		const tokens = this.scan(false);
		return tokens;
	}

	private read(pattern: RegExp): string | undefined {
		pattern.lastIndex = this.position;
		const text = pattern.exec(this.source)?.[0];
		if (text !== undefined) this.position += text.length;
		return text;
	}

	/** Stops at the end, or at the `}` that ends a placeholder of a template */
	private scan(inTemplate: boolean): Token[] {
		const tokens: Token[] = [];
		const open: number[] = [];

		const add = (kind: Token["kind"], text: string): void => {
			tokens.push({
				kind,
				text,
				start: this.position - text.length,
				end: this.position,
				parent: open.at(-1) ?? -1,
			});
		};

		for (;;) {
			if (
				this.read(SPACE) !== undefined ||
				this.read(LINE_COMMENT) !== undefined ||
				this.read(BLOCK_COMMENT) !== undefined
			) {
				continue;
			}
			const char = this.source[this.position];
			if (char === undefined) {
				if (inTemplate || open.length > 0) {
					throw new UnreadableSource("Unexpected end of the file");
				}
				return tokens;
			}
			if (inTemplate && char === "}" && open.length === 0) return tokens;

			if (char === "`") {
				add("template", this.readTemplate());
				continue;
			}
			let text = this.read(WORD);
			if (text !== undefined) {
				add("word", text);
				continue;
			}
			if ((text = this.read(NUMBER)) !== undefined) {
				add("number", text);
				continue;
			}
			if ((text = this.read(STRING)) !== undefined) {
				add("string", text);
				continue;
			}
			if (char === "/" && !slashIsDivision(tokens.at(-1))) {
				text = this.read(REGEX);
				if (text === undefined) throw new UnreadableSource("Unexpected slash");
				add("regex", text);
				continue;
			}
			if (/["'\\@]/.test(char)) {
				throw new UnreadableSource(`Unexpected ${char}`);
			}

			text = this.read(/=>|\.\.\.|[^]/y)!;
			if (/[)\]}]/.test(text)) {
				const start = open.pop();
				const opening = start === undefined ? undefined : tokens[start];
				if (!opening || CLOSING[opening.text] !== text) {
					throw new UnreadableSource("Brackets do not match");
				}
				opening.match = tokens.length;
				add("punct", text);
				tokens[tokens.length - 1]!.match = start!;
				continue;
			}
			add("punct", text);
			if (text in CLOSING) open.push(tokens.length - 1);
		}
	}

	private readTemplate(): string {
		const start = this.position++;
		for (;;) {
			this.read(/(?:[^`\\$]|\\[^]|\$(?!\{))+/y);
			if (this.read(/`/y) !== undefined) {
				return this.source.slice(start, this.position);
			}
			if (this.read(/\$\{/y) === undefined) {
				throw new UnreadableSource("A template does not end");
			}
			this.scan(true);
			this.position++;
		}
	}
}
