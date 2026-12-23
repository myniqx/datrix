/** JSON values in colored parts */

import { describe, expect, it } from "vitest";
import {
	initiallyOpen,
	JSON_PAGE,
	jsonLine,
	jsonNode,
	jsonText,
} from "../web/src/lib/json";

const line = (value: unknown, limit?: number) =>
	jsonLine(value, limit)
		.map(({ text }) => text)
		.join("");

describe("json in one line", () => {
	it("names the kind of every part", () => {
		expect(jsonLine({ a: ["x", 1, true, null] })).toEqual([
			{ kind: "punctuation", text: "{" },
			{ kind: "key", text: '"a"' },
			{ kind: "punctuation", text: ": " },
			{ kind: "punctuation", text: "[" },
			{ kind: "string", text: '"x"' },
			{ kind: "punctuation", text: ", " },
			{ kind: "number", text: "1" },
			{ kind: "punctuation", text: ", " },
			{ kind: "boolean", text: "true" },
			{ kind: "punctuation", text: ", " },
			{ kind: "null", text: "null" },
			{ kind: "punctuation", text: "]" },
			{ kind: "punctuation", text: "}" },
		]);
	});

	it.each([
		[{}],
		[[]],
		["plain"],
		[0],
		[false],
		[null],
		[{ 'quote"d': "line\nbreak <b>x</b>" }],
		[[[1], { a: {} }]],
		[{ day: new Date("2026-01-02T03:04:05Z"), gone: undefined }],
		[[undefined, Number.NaN]],
	])("has the same content as JSON.stringify: %j", (value) => {
		expect(line(value).replace(/([:,]) /g, "$1")).toBe(JSON.stringify(value));
	});

	it("is cut", () => {
		expect(line({ text: "x".repeat(500) }, 20)).toBe('{"text": "xxxxxxxxxx…');
		expect(line([1, 2, 3], 4)).toBe("[1, …");
		expect(line("x".repeat(500)).length).toBeLessThan(125);
	});

	it("reads only what it shows of a large value", () => {
		let read = 0;
		const list = new Proxy(
			Array.from({ length: 1_000_000 }, () => 1),
			{
				get(target, key) {
					read++;
					return Reflect.get(target, key) as unknown;
				},
			},
		);
		expect(line(list)).toMatch(/^\[1, 1,.*…$/);
		expect(read).toBeLessThan(200);
	});
});

describe("json as a tree", () => {
	it("opens small values completely", () => {
		const inner = { b: [1] };
		const value = { a: inner, c: {} };
		expect(initiallyOpen(value)).toEqual(
			new Set([value, inner, value.c, inner.b]),
		);
		expect(initiallyOpen("x").size).toBe(0);
	});

	it("opens only the outer parts of a large value", () => {
		const rows = Array.from({ length: 10_000 }, (_, id) => ({
			id,
			tags: ["a", "b"],
		}));
		const open = initiallyOpen(rows);
		expect(open.has(rows)).toBe(true);
		expect(open.has(rows[0])).toBe(true);
		expect(open.has(rows[JSON_PAGE - 1])).toBe(false);
		expect(open.size).toBeLessThan(100);
	});

	it("cuts long texts and says what a value is", () => {
		expect(jsonText("x".repeat(10), 3)).toBe('"xxx…');
		expect(jsonText('a"b')).toBe('"a\\"b"');
		expect(jsonNode(10n)).toEqual({ kind: "number", value: "10" });
		expect(jsonNode(undefined)).toEqual({ kind: "null", value: null });
	});
});
