/**
 * Questions before a command deletes something: only a clear yes counts.
 */

import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirm } from "../src/utils/prompt";

/** Somebody at a terminal who types this line */
function answer(line: string): void {
	const input = Object.assign(new PassThrough(), { isTTY: true });
	input.write(`${line}\n`);
	vi.spyOn(process, "stdin", "get").mockReturnValue(
		input as unknown as typeof process.stdin,
	);
	vi.spyOn(process, "stdout", "get").mockReturnValue(
		new PassThrough() as unknown as typeof process.stdout,
	);
}

describe("confirm", () => {
	afterEach(() => vi.restoreAllMocks());

	it.each<[string, boolean]>([
		["y", true],
		["  Y ", true],
		["n", false],
		["", false],
		["yes please", false],
		["x", false],
	])("takes %j for %j", async (line, expected) => {
		answer(line);
		const result = await confirm("Delete everything? ");
		vi.restoreAllMocks();
		expect(result).toBe(expected);
	});

	it("uses the default for an empty answer only", async () => {
		answer("");
		const empty = await confirm("Go on? ", true);
		vi.restoreAllMocks();
		answer("n");
		const no = await confirm("Go on? ", true);
		vi.restoreAllMocks();
		expect([empty, no]).toEqual([true, false]);
	});
});
