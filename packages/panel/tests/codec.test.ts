import { describe, expect, it } from "vitest";
import { decode, encode } from "../src/shared/codec";

const roundTrip = (value: unknown): unknown => decode(encode(value));

describe("codec", () => {
	it.each([
		["null", null],
		["string", "text"],
		["number", 1.5],
		["boolean", false],
		["Date", new Date("2026-01-02T03:04:05.678Z")],
		["RegExp", /^a\/b$/giu],
		["undefined", undefined],
		["bigint", 9007199254740993n],
		["NaN", NaN],
		["-Infinity", -Infinity],
		["-0", -0],
		["empty containers", { a: [], b: {} }],
	])("restores %s", (_name, value) => {
		expect(roundTrip(value)).toStrictEqual(value);
	});

	it("restores an invalid Date", () => {
		const date = roundTrip(new Date(NaN));
		expect(date).toBeInstanceOf(Date);
		expect((date as Date).getTime()).toBeNaN();
	});

	it("keeps keys and array items that are undefined", () => {
		const value = { where: { a: undefined }, list: [1, undefined, null] };
		expect(roundTrip(value)).toStrictEqual(value);
		expect(Object.keys(roundTrip({ a: undefined }) as object)).toEqual(["a"]);
	});

	it("restores values nested in the arguments of a call", () => {
		const args = [
			"user",
			{ where: { $and: [{ born: { $gt: new Date(0) } }, { name: /x/i }] } },
		];
		expect(roundTrip(args)).toStrictEqual(args);
	});

	it.each([
		[{ $datrix: "date", value: "2026-01-01T00:00:00.000Z" }],
		[{ $datrix: "unknown" }],
		[{ $datrix: new Date(0) }],
		[{ $$datrix: 1, $datrix: 2, $$$datrix: { $datrix: "undefined" } }],
		[{ datrix: 1, $datrixx: 2, a$datrix: 3 }],
	])("does not take user data for a tag: %j", (value) => {
		expect(roundTrip(value)).toStrictEqual(value);
		// Data that went through the codec twice, e.g. a stored payload
		expect(roundTrip(encode(value))).toBe(encode(value));
	});

	it("keeps a __proto__ key as data", () => {
		const value = JSON.parse('{"__proto__":{"admin":true}}') as object;
		const result = roundTrip(value) as { admin?: unknown };
		expect(Object.keys(result)).toEqual(["__proto__"]);
		expect(result.admin).toBeUndefined();
		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
	});

	it("uses toJSON of unknown objects", () => {
		expect(roundTrip({ id: { toJSON: () => "abc" } })).toEqual({ id: "abc" });
	});

	it("refuses functions and malformed tags", () => {
		expect(() => encode({ fn: () => 1 })).toThrow(TypeError);
		expect(() => decode('{"$datrix":"other"}')).toThrow(TypeError);
		expect(() => decode('{"$datrix":"date","value":5}')).toThrow(TypeError);
		expect(() => decode("{")).toThrow(SyntaxError);
	});
});
