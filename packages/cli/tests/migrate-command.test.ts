/**
 * Migrate Command Tests (issues 1.7, 1.8)
 *
 * - non-interactive runs must fail fast instead of hanging on prompts
 * - --yes skips the confirmation prompt
 * - invalid answers to ambiguous-change prompts re-prompt instead of aborting
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { MigrationSession } from "@datrix/core";
import {
	displayMigrationStatus,
	migrateCommand,
} from "../src/commands/migrate";
import { conflictQuestion } from "../src/commands/migrate-questions";
import { CLIError } from "../src/types";
import { ask, isInteractive } from "../src/utils/prompt";

vi.mock("../src/utils/prompt", () => ({
	ask: vi.fn(),
	confirm: vi.fn(),
	isInteractive: vi.fn(),
}));

const mockedAsk = vi.mocked(ask);
const mockedIsInteractive = vi.mocked(isInteractive);

interface FakeSessionOverrides {
	readonly ambiguous?: unknown[];
	readonly hasChanges?: boolean;
	readonly conflicts?: unknown[];
	readonly unenforced?: unknown[];
	readonly outdated?: { tables: string[] }[];
	readonly outdatedIndexes?: unknown[];
}

function fakeSession(overrides: FakeSessionOverrides = {}): {
	session: MigrationSession;
	apply: ReturnType<typeof vi.fn>;
	resolveAmbiguous: ReturnType<typeof vi.fn>;
	resolveDataConflict: ReturnType<typeof vi.fn>;
} {
	const apply = vi.fn().mockResolvedValue([]);
	const resolveAmbiguous = vi.fn();
	const resolveDataConflict = vi.fn().mockResolvedValue(undefined);

	const resolved = new Set<unknown>();

	const session = {
		hasChanges: () => overrides.hasChanges ?? true,
		ambiguous: overrides.ambiguous ?? [],
		getPlan: () => ({
			tablesToCreate: [],
			tablesToDrop: [],
			tablesToAlter: [],
			operations: [],
		}),
		resolveAmbiguous,
		// Leaves out what is resolved, like a real session
		findDataConflicts: async () =>
			(overrides.conflicts ?? []).filter((conflict) => !resolved.has(conflict)),
		resolveDataConflict: async (...args: unknown[]) => {
			await resolveDataConflict(...args);
			resolved.add(args[0]);
		},
		findUnenforcedUnique: async () => overrides.unenforced ?? [],
		findOutdatedText: async () => overrides.outdated ?? [],
		findOutdatedIndexes: async () => overrides.outdatedIndexes ?? [],
		apply,
	} as unknown as MigrationSession;

	return { session, apply, resolveAmbiguous, resolveDataConflict };
}

const ambiguousChange = {
	id: "relation_upgrade:post.category",
	type: "relation_upgrade_single_to_many",
	warning: "Existing single relations can be migrated to junction table.",
	possibleActions: [
		{ type: "migrate_to_junction", description: "Migrate to junction table" },
		{ type: "drop_and_create", description: "Drop and recreate" },
	],
};

beforeEach(() => {
	vi.clearAllMocks();
	mockedIsInteractive.mockReturnValue(true);
});

describe("migrate --yes / non-TTY (issue 1.7)", () => {
	it("fails fast when stdin is not a TTY and --yes was not given", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession();

		await expect(migrateCommand({}, session)).rejects.toThrow(CLIError);
		await expect(migrateCommand({}, session)).rejects.toThrow(/--yes/);
		expect(apply).not.toHaveBeenCalled();
		expect(mockedAsk).not.toHaveBeenCalled();
	});

	it("--yes applies without prompting", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession();

		await migrateCommand({ yes: true }, session);

		expect(apply).toHaveBeenCalledOnce();
		expect(mockedAsk).not.toHaveBeenCalled();
	});

	it("ambiguous changes still require a TTY even with --yes", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession({ ambiguous: [ambiguousChange] });

		await expect(migrateCommand({ yes: true }, session)).rejects.toThrow(
			/interactive/i,
		);
		expect(apply).not.toHaveBeenCalled();
	});

	it("does nothing when there are no changes", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession({ hasChanges: false });

		await migrateCommand({}, session);

		expect(apply).not.toHaveBeenCalled();
	});
});

describe("unique columns the database does not enforce", () => {
	const unenforced = [
		{ table: "users", columns: ["email"] },
		{ table: "items", columns: ["no", "code"] },
	];

	async function output(run: () => Promise<void>): Promise<string> {
		const lines: string[] = [];
		const spies = (["log", "warn", "error", "info"] as const).map((method) =>
			vi.spyOn(console, method).mockImplementation((...args) => {
				lines.push(args.join(" "));
			}),
		);
		try {
			await run();
		} finally {
			for (const spy of spies) spy.mockRestore();
		}
		return lines.join("\n");
	}

	it.each([
		["migrate", (s: MigrationSession) => migrateCommand({}, s)],
		["--dry-run", (s: MigrationSession) => migrateCommand({ dryRun: true }, s)],
		["--status", displayMigrationStatus],
	])("%s refers to the doctor when up to date", async (_name, run) => {
		const { session } = fakeSession({
			hasChanges: false,
			unenforced,
			outdated: [{ tables: ["old_table"] }],
			outdatedIndexes: [{ table: "tags", name: "old_index" }],
		});
		const text = await output(() => run(session));
		expect(text).toContain("up to date");
		expect(text).toContain("users: email");
		expect(text).toContain("items: no + code");
		expect(text).toContain("old_table");
		expect(text).toContain("tags: old_index");
		expect(text).toContain("datrix doctor");

		const { session: healthy } = fakeSession({ hasChanges: false });
		expect(await output(() => run(healthy))).not.toContain("doctor");
	});
});

describe("ambiguous-change prompt re-prompts on invalid input (issue 1.8)", () => {
	it("re-prompts after a typo and then resolves", async () => {
		const { session, apply, resolveAmbiguous } = fakeSession({
			ambiguous: [ambiguousChange],
		});

		// 1st answer invalid, 2nd valid, 3rd confirms the migration
		mockedAsk
			.mockResolvedValueOnce("x")
			.mockResolvedValueOnce("1")
			.mockResolvedValueOnce("y");

		await migrateCommand({}, session);

		expect(resolveAmbiguous).toHaveBeenCalledWith(
			"relation_upgrade:post.category",
			"migrate_to_junction",
		);
		expect(apply).toHaveBeenCalledOnce();
	});

	it("aborts after three invalid answers", async () => {
		const { session, apply } = fakeSession({ ambiguous: [ambiguousChange] });

		mockedAsk
			.mockResolvedValueOnce("x")
			.mockResolvedValueOnce("99")
			.mockResolvedValueOnce("zzz");

		await expect(migrateCommand({}, session)).rejects.toThrow(/Invalid choice/);
		expect(apply).not.toHaveBeenCalled();
	});

	it("accepts a valid answer on the first try", async () => {
		const { session, apply, resolveAmbiguous } = fakeSession({
			ambiguous: [ambiguousChange],
		});

		mockedAsk.mockResolvedValueOnce("2").mockResolvedValueOnce("y");

		await migrateCommand({}, session);

		expect(resolveAmbiguous).toHaveBeenCalledWith(
			"relation_upgrade:post.category",
			"drop_and_create",
		);
		expect(apply).toHaveBeenCalledOnce();
	});
});

describe("data conflicts", () => {
	const conflict = {
		id: "orders.customerId",
		column: "customerId",
		targetTable: "customers",
		emptyRows: { count: 0, sampleIds: [] },
		orphanedRows: { count: 2, sampleIds: [1, 2] },
		message: "2 row(s) ...",
		possibleActions: ["set_null", "assign"],
	};

	it("stops before applying without a TTY, even with --yes", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession({ conflicts: [conflict] });
		await expect(migrateCommand({ yes: true }, session)).rejects.toThrow(
			/Nothing was changed/,
		);
		expect(apply).not.toHaveBeenCalled();
	});

	it("stops when the rows can only be corrected by hand", async () => {
		const { session, apply } = fakeSession({
			conflicts: [{ ...conflict, possibleActions: [] }],
		});
		await expect(migrateCommand({}, session)).rejects.toThrow(
			/orders\.customerId first/,
		);
		expect(apply).not.toHaveBeenCalled();
		expect(mockedAsk).not.toHaveBeenCalled();
	});

	it("lists duplicates and stops, whatever is answered", async () => {
		const duplicate = {
			kind: "duplicate",
			id: "unique:users.email",
			tableName: "users",
			columns: ["email"],
			duplicates: {
				count: 1,
				samples: [
					{ values: ["a@x.io"], rows: { count: 2, sampleIds: [1, 4] } },
				],
			},
			message: "'email' must be unique, but ...",
			possibleActions: [],
		};
		const { session, apply } = fakeSession({ conflicts: [duplicate] });
		await expect(migrateCommand({ yes: true }, session)).rejects.toThrow(
			/unique:users\.email first\. Nothing was changed\.$/,
		);
		await expect(
			migrateCommand(
				{ yes: true, resolve: ["unique:users.email=set_null"] },
				session,
			),
		).rejects.toThrow(/corrected by hand/);
		expect(apply).not.toHaveBeenCalled();
		expect(conflictQuestion(duplicate as never)).toEqual({
			id: "unique:users.email",
			kind: "data_conflict",
			message: duplicate.message,
			duplicates: [{ values: ["a@x.io"], count: 2, sampleIds: [1, 4] }],
			options: [],
		});
	});

	it("only reports in a dry run", async () => {
		mockedIsInteractive.mockReturnValue(false);
		const { session, apply } = fakeSession({ conflicts: [conflict] });
		await migrateCommand({ dryRun: true }, session);
		expect(apply).not.toHaveBeenCalled();
	});

	it("sets the rows to null", async () => {
		const { session, apply, resolveDataConflict } = fakeSession({
			conflicts: [conflict],
		});
		mockedAsk.mockResolvedValueOnce("1").mockResolvedValueOnce("y");
		await migrateCommand({}, session);
		expect(resolveDataConflict).toHaveBeenCalledWith(conflict, "set_null");
		expect(apply).toHaveBeenCalledOnce();
	});

	it("asks for the record id again when it does not exist", async () => {
		const { session, apply, resolveDataConflict } = fakeSession({
			conflicts: [conflict],
		});
		resolveDataConflict.mockRejectedValueOnce(new Error("no record"));
		mockedAsk
			.mockResolvedValueOnce("2")
			.mockResolvedValueOnce("99")
			.mockResolvedValueOnce("5")
			.mockResolvedValueOnce("y");
		await migrateCommand({}, session);
		expect(resolveDataConflict).toHaveBeenLastCalledWith(
			conflict,
			"assign",
			"5",
		);
		expect(apply).toHaveBeenCalledOnce();
	});

	it("cancels", async () => {
		const { session, apply, resolveDataConflict } = fakeSession({
			conflicts: [conflict],
		});
		mockedAsk.mockResolvedValueOnce("3");
		await migrateCommand({}, session);
		expect(resolveDataConflict).not.toHaveBeenCalled();
		expect(apply).not.toHaveBeenCalled();
	});
});

describe("answers without a terminal (--resolve, --json)", () => {
	const rename = {
		id: "users.name->fullName",
		type: "column_rename_or_replace",
		warning: "Dropping loses data.",
		possibleActions: [
			{ type: "rename", description: "Rename" },
			{ type: "drop_and_add", description: "Drop and add" },
		],
	};
	const conflict = {
		id: "orders.customerId",
		column: "customerId",
		targetTable: "customers",
		emptyRows: { count: 0, sampleIds: [] },
		orphanedRows: { count: 2, sampleIds: [1, 2] },
		message: "2 row(s) ...",
		possibleActions: ["set_null", "assign"],
	};

	/** Session whose questions disappear once answered, like the real one */
	function answerable(ambiguous: { id: string }[], conflicts: unknown[] = []) {
		const fake = fakeSession({ conflicts });
		let open = ambiguous;
		Object.defineProperty(fake.session, "ambiguous", { get: () => open });
		fake.resolveAmbiguous.mockImplementation((id: string) => {
			open = open.filter((a) => a.id !== id);
		});
		return fake;
	}

	async function preview(session: MigrationSession, resolve: string[] = []) {
		const write = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((_chunk, done) => {
				(done as unknown as () => void)();
				return true;
			});
		try {
			await migrateCommand({ dryRun: true, json: true, resolve }, session);
			expect(write).toHaveBeenCalledOnce();
			return JSON.parse(write.mock.calls[0]![0] as string);
		} finally {
			write.mockRestore();
		}
	}

	beforeEach(() => {
		mockedIsInteractive.mockReturnValue(false);
	});

	it("applies with every question answered", async () => {
		const { session, apply, resolveAmbiguous, resolveDataConflict } =
			answerable([rename], [conflict]);
		await migrateCommand(
			{
				yes: true,
				resolve: ["users.name->fullName=rename", "orders.customerId=assign:7"],
			},
			session,
		);
		expect(resolveAmbiguous).toHaveBeenCalledWith(rename.id, "rename");
		expect(resolveDataConflict).toHaveBeenCalledWith(conflict, "assign", "7");
		expect(apply).toHaveBeenCalledOnce();
	});

	it.each([
		[[], /--resolve "users\.name->fullName=drop_and_add"/],
		[["users.name->fullName=nope"], /Invalid answer 'nope'/],
		[["users.name->fullName=rename"], /orders\.customerId=assign:<id>/],
		[
			["users.name->fullName=rename", "orders.customerId=assign"],
			/Invalid answer 'assign'/,
		],
		[
			["users.name->fullName=rename", "orders.customerId=set_null:3"],
			/Invalid answer 'set_null:3'/,
		],
		[["rename"], /Invalid --resolve value/],
		[["a=1", "a=2"], /more than once/],
	])("refuses to apply with %j", async (resolve, message) => {
		const { session, apply } = answerable([rename], [conflict]);
		await expect(
			migrateCommand({ yes: true, resolve }, session),
		).rejects.toThrow(message);
		expect(apply).not.toHaveBeenCalled();
	});

	it("refuses an answer for rows that only fit manual work", async () => {
		const { session, apply } = answerable(
			[],
			[{ ...conflict, possibleActions: [] }],
		);
		await expect(
			migrateCommand(
				{ yes: true, resolve: ["orders.customerId=set_null"] },
				session,
			),
		).rejects.toThrow(/by hand/);
		expect(apply).not.toHaveBeenCalled();
	});

	it("ignores an answer nothing asked for", async () => {
		const { session, apply } = answerable([]);
		await migrateCommand({ yes: true, resolve: ["x.y=rename"] }, session);
		expect(apply).toHaveBeenCalledOnce();
	});

	it("still asks what was not answered in a terminal", async () => {
		mockedIsInteractive.mockReturnValue(true);
		mockedAsk.mockResolvedValueOnce("1").mockResolvedValueOnce("y");
		const { session, resolveDataConflict } = answerable([rename], [conflict]);
		await migrateCommand({ resolve: ["users.name->fullName=rename"] }, session);
		expect(resolveDataConflict).toHaveBeenCalledWith(conflict, "set_null");
	});

	it("lists questions as JSON, step by step", async () => {
		const { session, apply } = answerable([rename], [conflict]);
		expect(await preview(session)).toMatchObject({
			ready: false,
			operations: null,
			questions: [
				{
					id: rename.id,
					kind: "ambiguous_change",
					options: [
						{ resolve: "users.name->fullName=rename" },
						{ resolve: "users.name->fullName=drop_and_add" },
					],
				},
			],
		});
		expect(
			await preview(session, ["users.name->fullName=rename"]),
		).toMatchObject({
			ready: false,
			questions: [
				{ kind: "data_conflict", rows: { count: 2, sampleIds: [1, 2] } },
			],
		});
		expect(
			await preview(session, ["orders.customerId=set_null", "typo=1"]),
		).toMatchObject({
			ready: true,
			questions: [],
			unusedAnswers: ["typo=1"],
			operations: [],
		});
		expect(apply).not.toHaveBeenCalled();
		expect(mockedAsk).not.toHaveBeenCalled();
	});

	it("lists unenforced unique columns once nothing is left to migrate", async () => {
		const unenforced = [{ table: "users", columns: ["email"] }];
		const { session: upToDate } = fakeSession({
			hasChanges: false,
			unenforced,
		});
		expect(await preview(upToDate)).toMatchObject({
			hasChanges: false,
			ready: true,
			unenforcedUnique: unenforced,
		});
		const { session: pending } = fakeSession({ unenforced });
		expect(await preview(pending)).toMatchObject({ unenforcedUnique: null });
	});

	it("lists tables that compare text the old way", async () => {
		const outdated = [{ tables: ["users", "items"] }, { tables: ["tags"] }];
		const { session: upToDate } = fakeSession({ hasChanges: false, outdated });
		expect(await preview(upToDate)).toMatchObject({
			outdatedText: ["users", "items", "tags"],
		});
		const { session: pending } = fakeSession({ outdated });
		expect(await preview(pending)).toMatchObject({ outdatedText: null });
	});

	it("lists indexes that do not help with sorting", async () => {
		const outdatedIndexes = [{ table: "users", name: "idx_users_name" }];
		const { session: upToDate } = fakeSession({
			hasChanges: false,
			outdatedIndexes,
		});
		expect(await preview(upToDate)).toMatchObject({ outdatedIndexes });
		const { session: pending } = fakeSession({ outdatedIndexes });
		expect(await preview(pending)).toMatchObject({ outdatedIndexes: null });
	});

	it("rejects --json without --dry-run", async () => {
		const { session, apply } = answerable([]);
		await expect(
			migrateCommand({ json: true, yes: true }, session),
		).rejects.toThrow(/--dry-run/);
		expect(apply).not.toHaveBeenCalled();
	});
});
