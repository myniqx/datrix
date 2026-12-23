/**
 * Doctor Command Tests: reporting, --fix and the healthy/unhealthy result
 * that decides the exit code.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@datrix/core";
import { diagnose } from "@datrix/core";
import type { Datrix, DoctorIssue } from "@datrix/core";
import { doctorCommand } from "../src/commands/doctor";
import { CLIError } from "../src/types";

vi.mock("@datrix/core", async (importOriginal) => ({
	...(await importOriginal<typeof Core>()),
	diagnose: vi.fn(),
}));

const datrix = {} as Datrix;

function found(...issues: Partial<DoctorIssue>[]): void {
	vi.mocked(diagnose).mockResolvedValue([
		{
			id: "x",
			title: "X",
			issues: issues.map((i) => ({
				check: "x",
				table: "orders",
				message: "broken",
				...i,
			})),
		},
	]);
}

describe("doctor command", () => {
	beforeEach(() => {
		vi.spyOn(console, "log").mockImplementation(() => {});
	});

	it("is healthy when nothing is found", async () => {
		found();
		expect(await doctorCommand(datrix, {})).toBe(true);
	});

	it("changes nothing without --fix", async () => {
		const fix = vi.fn();
		found({ fix });
		expect(await doctorCommand(datrix, {})).toBe(false);
		expect(fix).not.toHaveBeenCalled();
	});

	it("fixes with --fix", async () => {
		const fix = vi.fn().mockResolvedValue(undefined);
		found({ fix });
		expect(await doctorCommand(datrix, { fix: true })).toBe(true);
		expect(fix).toHaveBeenCalledOnce();
	});

	it("stays unhealthy when a fix fails, but runs the others", async () => {
		const second = vi.fn().mockResolvedValue(undefined);
		found({ fix: vi.fn().mockRejectedValue(new Error("no")) }, { fix: second });
		expect(await doctorCommand(datrix, { fix: true })).toBe(false);
		expect(second).toHaveBeenCalledOnce();
	});

	it("stays unhealthy when a problem needs manual work", async () => {
		found({ message: "empty" }, { message: "b", fix: async () => {} });
		expect(await doctorCommand(datrix, { fix: true })).toBe(false);
		const output = vi.mocked(console.log).mock.calls.flat().join("\n");
		expect(output).toMatch(/Skipped.*empty \(needs manual work\)/);
	});

	it("clears orphans only with --null-orphans", async () => {
		const fix = vi.fn().mockResolvedValue(undefined);
		found({ fix, needsNullOrphans: true });
		expect(await doctorCommand(datrix, { fix: true })).toBe(false);
		expect(fix).not.toHaveBeenCalled();
		expect(await doctorCommand(datrix, { fix: true, nullOrphans: true })).toBe(
			true,
		);
	});

	it("rejects --null-orphans without --fix", async () => {
		await expect(doctorCommand(datrix, { nullOrphans: true })).rejects.toThrow(
			CLIError,
		);
	});
});
