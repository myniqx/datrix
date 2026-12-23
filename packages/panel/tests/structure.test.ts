import { describe, expect, it } from "vitest";
import type {
	MigrationOutcome,
	MigrationPlanView,
	PanelChange,
	PanelIssue,
} from "../src/shared/protocol";
import { ConnectionError, DatrixRpcError } from "../web/src/lib/client";
import {
	assignedId,
	dataEffect,
	explainsErrors,
	failureSummary,
	fixSummary,
	givenValue,
	groupChanges,
	isDatabaseError,
	isOutdatedPlan,
	needsDoctor,
	repairable,
	valueAnswer,
	withAnswer,
} from "../web/src/lib/structure";

const change = (rest: Partial<PanelChange> = {}): PanelChange => ({
	type: "addColumn",
	table: "users",
	text: "Add column a",
	details: [],
	destructive: false,
	...rest,
});
const rpcError = (code: string, rest: object = {}) =>
	new DatrixRpcError({ type: "Error", message: "m", code, ...rest }, 400);

describe("changes", () => {
	it("are grouped by table, general ones last", () => {
		const changes = [
			change({ table: "b" }),
			change({ table: null, type: "dataTransfer" }),
			change({ table: "a" }),
			change({ table: "b", text: "second" }),
		];
		expect(
			groupChanges(changes).map((group) => [group.table, group.changes.length]),
		).toEqual([
			["b", 2],
			["a", 1],
			[null, 1],
		]);
	});

	it.each([
		[change(), undefined],
		[
			change({ type: "dropTable", destructive: true, records: 1 }),
			"Deletes 1 record",
		],
		[
			change({ type: "dropTable", destructive: true, records: 1200 }),
			"Deletes 1,200 records",
		],
		[change({ type: "dropTable", destructive: true }), "Deletes data"],
		[change({ type: "modifyColumn", destructive: true }), "May lose data"],
		[change({ type: "fillForeignKey", destructive: true }), "Overwrites data"],
	])("names the effect on data", (item, text) => {
		expect(dataEffect(item)).toBe(text);
	});
});

describe("values of questions", () => {
	it.each([
		["a: b", "value:a: b"],
		["", "value:"],
		[5, "value:5"],
		[false, "value:false"],
		[new Date(0), "value:1970-01-01T00:00:00.000Z"],
		[["a", 1], 'value:["a",1]'],
	])("writes %j as text", (value, answer) => {
		expect(valueAnswer(value)).toBe(answer);
		expect(givenValue(answer)).toBe(answer.slice(6));
	});

	it("knows other answers", () => {
		expect(givenValue(null)).toBeUndefined();
		expect(givenValue("assign:1")).toBeUndefined();
	});
});

describe("outcome", () => {
	type Status = MigrationOutcome["changes"][number]["status"];
	const outcome = (statuses: Status[], mismatch = false): MigrationOutcome => ({
		ok: false,
		error: "x",
		mismatch,
		warnings: [],
		executionTime: 1,
		changes: statuses.map((status) => ({ ...change(), status })),
		conversion: null,
	});

	it("tells what a failure left behind", () => {
		expect(failureSummary(outcome(["rolled_back", "failed", "not_run"]))).toBe(
			"Nothing was changed.",
		);
		const partial = failureSummary(
			outcome(["completed", "uncertain", "uncertain", "failed"]),
		);
		expect(partial).toContain("1 change stayed");
		expect(partial).toContain("2 changes could not be undone");
	});

	it("refers to the doctor when the structure is unclear", () => {
		expect(needsDoctor(outcome(["rolled_back", "failed"]))).toBe(false);
		expect(needsDoctor(outcome(["uncertain", "failed"]))).toBe(true);
		expect(needsDoctor(outcome(["failed"], true))).toBe(true);
	});
});

describe("answers", () => {
	const question = (id: string, answer: string | null) => ({
		id,
		answer,
		title: "",
		message: "",
		schema: null,
		options: [],
	});
	const plan = {
		questions: [question("a", "rename"), question("b", null)],
	} as unknown as MigrationPlanView;

	it("are sent together, open ones left out", () => {
		expect(withAnswer(plan, "b", "set_null")).toEqual({
			a: "rename",
			b: "set_null",
		});
		expect(withAnswer(plan, "a", "drop_and_add")).toEqual({
			a: "drop_and_add",
		});
	});

	it("name the assigned record", () => {
		expect(assignedId("assign:12")).toBe("12");
		expect(assignedId("set_null")).toBeUndefined();
		expect(assignedId(null)).toBeUndefined();
	});
});

describe("errors", () => {
	it("of the database are told from refusals of the panel", () => {
		expect(isDatabaseError(rpcError("ADAPTER_QUERY_ERROR"))).toBe(true);
		expect(isDatabaseError(rpcError("PANEL_READ_ONLY"))).toBe(false);
		expect(isDatabaseError(rpcError("VALIDATION", { errors: [] }))).toBe(false);
		expect(isDatabaseError(new ConnectionError("gone"))).toBe(false);
		expect(isOutdatedPlan(rpcError("PANEL_OUTDATED"))).toBe(true);
	});

	it("are explained by missing tables and columns only", () => {
		expect(explainsErrors({ pending: true, outdated: ["a"] }, null)).toBe(true);
		expect(explainsErrors({ pending: true, outdated: [] }, null)).toBe(false);
		expect(explainsErrors(undefined, rpcError("UNKNOWN_ERROR"))).toBe(true);
		expect(explainsErrors(undefined, new ConnectionError("gone"))).toBe(false);
	});
});

describe("repairs", () => {
	const issue = (key: string, rest: Partial<PanelIssue> = {}): PanelIssue => ({
		key,
		table: "t",
		schema: null,
		message: "",
		details: [],
		emptyField: null,
		fix: "x",
		needsNullOrphans: false,
		...rest,
	});

	it("leave out manual work and links that may not be removed", () => {
		const issues = [
			issue("a"),
			issue("b", { fix: null }),
			issue("c", { needsNullOrphans: true }),
		];
		const keys = (nullOrphans: boolean) =>
			repairable(issues, nullOrphans).map(({ key }) => key);
		expect(keys(false)).toEqual(["a"]);
		expect(keys(true)).toEqual(["a", "c"]);
	});

	it("are counted", () => {
		const outcome = (status: "fixed" | "failed") => ({
			key: "a",
			status,
			reason: null,
		});
		expect(fixSummary([outcome("fixed")])).toBe("1 problem repaired");
		expect(fixSummary([outcome("fixed"), outcome("failed")])).toBe(
			"1 problem repaired, 1 not",
		);
	});
});
