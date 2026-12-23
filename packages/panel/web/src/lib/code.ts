/** TypeScript in colored parts, for the few lines the panel shows */

export type CodeKind =
	"keyword" | "key" | "string" | "number" | "comment" | "punctuation" | "text";

export interface CodeToken {
	readonly kind: CodeKind;
	readonly text: string;
}

const KEYWORDS = new Set(
	"as async await const default export false from function import let new null return satisfies true type undefined".split(
		" ",
	),
);

const TOKEN = new RegExp(
	[
		String.raw`(?<comment>\/\/.*|\/\*[^]*?\*\/)`,
		String.raw`(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|${"`"}(?:\\.|[^${"`"}\\])*${"`"})`,
		// Not a division: only where a value starts
		String.raw`(?<regExp>(?<=(?:^|[(,:=[])\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*)`,
		String.raw`(?<number>\b\d[\w.]*)`,
		String.raw`(?<word>[A-Za-z_$][\w$]*)`,
		String.raw`(?<space>\s+)`,
		String.raw`(?<punctuation>[^\s\w$"'${"`"}/]+|.)`,
	].join("|"),
	"g",
);

/** The texts of the tokens together are always `source` */
export function codeTokens(source: string): readonly CodeToken[] {
	return [...source.matchAll(TOKEN)].map((match): CodeToken => {
		const [text] = match;
		const group = match.groups ?? {};
		if (group["comment"] !== undefined) return { kind: "comment", text };
		if (group["string"] !== undefined || group["regExp"] !== undefined) {
			return { kind: "string", text };
		}
		if (group["number"] !== undefined) return { kind: "number", text };
		if (group["space"] !== undefined) return { kind: "text", text };
		if (group["word"] === undefined) return { kind: "punctuation", text };
		if (/^\s*:/.test(source.slice(match.index + text.length))) {
			return { kind: "key", text };
		}
		return { kind: KEYWORDS.has(text) ? "keyword" : "text", text };
	});
}
