/**
 * Every relation operation on every kind of relation: the same links on every
 * database.
 *
 * Three owners start with no link, one link and (if the kind allows it) two.
 * A case names the links of all of them after the write, so a link that is
 * lost, left over or taken from another owner fails as well:
 *
 *   ["connect", "one", (r) => ({ connect: r[0] }), "-|01|23"]
 *                                                    ^ links of none|one|many
 *
 * The expected values follow from the docs (core/relations), not from the
 * output of a database. A new operation in core has to be added here.
 */

import { describe, expect, it } from "vitest";
import { RELATION_OPERATIONS } from "../../../src/query-builder/data";
import {
	type Kind,
	type Ids,
	type Owner,
	OWNERS,
	RECORDS,
	NEW,
	NEWER,
	INVALID,
	NOT_VALID,
	FOREIGN_KEY,
	NOT_LINKED,
	missing,
	changeWhere,
	change,
	ANY,
	RELATIONS,
	type State,
	type Row,
	datrix,
	ids,
	setDirty,
	setupRecords,
	readState,
	START,
	codeOf,
	linked,
} from "./relation-write-setup";

type Case = readonly [
	title: string,
	owner: Owner,
	value: (ids: Ids) => unknown,
	/** Links of none|one|many afterwards, or the code of the error */
	expected: string,
	/** Related records afterwards; `*` marks a changed text */
	records?: string,
];

/** Same for both kinds with a single related record */
const SINGLE: readonly Case[] = [
	["id", "none", (r) => r[0], "0|1|2"],
	["id in place of another", "one", (r) => r[0], "-|0|2"],
	["id already linked", "one", (r) => r[1], "-|1|2"],
	["{ id }", "one", (r) => ({ id: r[0] }), "-|0|2"],
	["[id]", "one", (r) => [r[0]], "-|0|2"],
	["null without a link", "none", () => null, "-|1|2"],
	["null", "one", () => null, "-|-|2"],
	["connect", "none", (r) => ({ connect: r[0] }), "0|1|2"],
	["connect { id }", "one", (r) => ({ connect: { id: r[0] } }), "-|0|2"],
	["connect already linked", "one", (r) => ({ connect: r[1] }), "-|1|2"],
	["connect two", "one", (r) => ({ connect: [r[0], r[3]] }), INVALID],
	["connect none", "one", () => ({ connect: [] }), "-|1|2"],
	["disconnect", "one", () => ({ disconnect: true }), "-|-|2"],
	["disconnect, no link", "none", () => ({ disconnect: true }), "-|1|2"],
	["disconnect [id]", "one", (r) => ({ disconnect: [r[1]] }), "-|-|2"],
	["set", "none", (r) => ({ set: r[0] }), "0|1|2"],
	["set another", "one", (r) => ({ set: [r[0]] }), "-|0|2"],
	["set already linked", "one", (r) => ({ set: r[1] }), "-|1|2"],
	["set none", "one", () => ({ set: [] }), "-|-|2"],
	["set two", "one", (r) => ({ set: [r[0], r[3]] }), INVALID],
	["create", "none", () => ({ create: NEW }), "n|1|2", "0123n"],
	["create, one linked", "one", () => ({ create: NEW }), "-|n|2", "0123n"],
	["create two", "none", () => ({ create: [NEW, NEWER] }), INVALID],
	["update", "one", (r) => ({ update: change(r[1]) }), "-|1|2", "01*23"],
	[
		"update { id: missing }",
		"one",
		() => ({ update: change(missing()) }),
		NOT_LINKED,
	],
	["update not linked", "one", (r) => ({ update: change(r[0]) }), NOT_LINKED],
	["update, no link", "none", (r) => ({ update: change(r[0]) }), NOT_LINKED],
	[
		"update of another owner",
		"one",
		(r) => ({ update: change(r[2]) }),
		NOT_LINKED,
	],
	[
		"update by filter",
		"one",
		() => ({ update: changeWhere(ANY) }),
		"-|1|2",
		"01*23",
	],
	[
		"update by filter, no link",
		"none",
		() => ({ update: changeWhere(ANY) }),
		"-|1|2",
	],
	[
		"update by id and filter without match",
		"one",
		(r) => ({ update: changeWhere({ id: r[1], name: "x" }) }),
		"-|1|2",
	],
	[
		"update of another owner by id and filter",
		"one",
		(r) => ({ update: changeWhere({ id: r[2], name: "x" }) }),
		NOT_LINKED,
	],
	["update without where", "one", () => ({ update: { data: NEW } }), INVALID],
	["delete", "one", (r) => ({ delete: r[1] }), "-|-|2", "023"],
	["delete true", "one", () => ({ delete: true }), "-|-|2", "023"],
	["delete true, no link", "none", () => ({ delete: true }), "-|1|2"],
	["delete missing", "one", () => ({ delete: missing() }), NOT_LINKED],
	["delete not linked", "one", (r) => ({ delete: r[0] }), NOT_LINKED],
	["delete, no link", "none", (r) => ({ delete: r[0] }), NOT_LINKED],
	["delete of another owner", "one", (r) => ({ delete: r[2] }), NOT_LINKED],
	[
		"connect, delete the same",
		"none",
		(r) => ({ connect: r[0], delete: r[0] }),
		"-|1|2",
		"123",
	],
	[
		"connect in place of another, delete the same",
		"one",
		(r) => ({ connect: r[0], delete: r[0] }),
		"-|-|2",
		"123",
	],
	[
		"update, delete the same",
		"one",
		(r) => ({ update: change(r[1]), delete: r[1] }),
		"-|-|2",
		"023",
	],
	[
		"connect and create",
		"one",
		(r) => ({ connect: r[0], create: NEW }),
		INVALID,
	],
	[
		"connect, disconnect",
		"one",
		(r) => ({ connect: r[0], disconnect: true }),
		"-|0|2",
	],
	[
		"connect, disconnect [id]",
		"one",
		(r) => ({ connect: r[0], disconnect: [r[1]] }),
		"-|0|2",
	],
	[
		"create, disconnect",
		"one",
		() => ({ create: NEW, disconnect: true }),
		"-|n|2",
		"0123n",
	],
	[
		"create, disconnect [id]",
		"one",
		(r) => ({ create: NEW, disconnect: [r[1]] }),
		"-|n|2",
		"0123n",
	],
	[
		"create, delete",
		"one",
		(r) => ({ create: NEW, delete: r[1] }),
		"-|n|2",
		"023n",
	],
	[
		"connect, delete",
		"one",
		(r) => ({ connect: r[0], delete: r[1] }),
		"-|0|2",
		"023",
	],
	[
		"connect, update",
		"one",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		"-|0|2",
		"0*123",
	],
	[
		"connect, update, no link",
		"none",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		"0|1|2",
		"0*123",
	],
	[
		"connect, update the old one",
		"one",
		(r) => ({ connect: r[0], update: change(r[1]) }),
		"-|0|2",
		"01*23",
	],
	[
		"set, update the old one",
		"one",
		(r) => ({ set: r[0], update: change(r[1]) }),
		"-|0|2",
		"01*23",
	],
	[
		"disconnect, update",
		"one",
		(r) => ({ disconnect: true, update: change(r[1]) }),
		"-|-|2",
		"01*23",
	],
	[
		"disconnect, delete",
		"one",
		(r) => ({ disconnect: true, delete: r[1] }),
		"-|-|2",
		"023",
	],
	[
		"connect, update not linked",
		"one",
		(r) => ({ connect: r[0], update: change(r[3]) }),
		NOT_LINKED,
	],
	[
		"create, update by filter",
		"none",
		() => ({ create: NEW, update: changeWhere({ name: "n" }) }),
		"n|1|2",
		"0123n*",
	],
	[
		"connect, disconnect [id], update",
		"one",
		(r) => ({ connect: r[0], disconnect: [r[1]], update: change(r[0]) }),
		"-|0|2",
		"0*123",
	],
	["unknown operation", "one", (r) => ({ conect: r[0] }), NOT_VALID],
	["empty object", "one", () => ({}), NOT_VALID],
	["true", "one", () => true, NOT_VALID],
	["text that is no id", "one", () => "abc", INVALID],
];

/** Same for both kinds with several related records; `L`: links of many */
const several = (L: string): readonly Case[] => [
	["id", "none", (r) => r[0], `0|1|${L}`],
	["{ id }", "one", (r) => ({ id: r[0] }), `-|0|${L}`],
	["ids", "none", (r) => [r[0]], `0|1|${L}`],
	["ids already linked", "one", (r) => [r[1], r[0]], `-|01|${L}`],
	["{ id }s", "one", (r) => [{ id: r[0] }], `-|0|${L}`],
	["the same id twice", "none", (r) => [r[0], r[0]], `0|1|${L}`],
	["[]", "many", () => [], "-|1|-"],
	["[] without links", "none", () => [], `-|1|${L}`],
	["null", "one", () => null, INVALID],
	["connect", "none", (r) => ({ connect: [r[0]] }), `0|1|${L}`],
	["connect one id", "one", (r) => ({ connect: r[0] }), `-|01|${L}`],
	[
		"connect already linked",
		"one",
		(r) => ({ connect: [r[1], r[0]] }),
		`-|01|${L}`,
	],
	[
		"connect the same twice",
		"one",
		(r) => ({ connect: [r[0], r[0]] }),
		`-|01|${L}`,
	],
	["connect []", "one", () => ({ connect: [] }), `-|1|${L}`],
	[
		"disconnect",
		"many",
		(r) => ({ disconnect: [r[2]] }),
		`-|1|${L.replace("2", "")}`,
	],
	["disconnect one id", "one", (r) => ({ disconnect: r[1] }), `-|-|${L}`],
	[
		"disconnect not linked",
		"one",
		(r) => ({ disconnect: [r[0], r[2]] }),
		`-|1|${L}`,
	],
	[
		"disconnect missing",
		"one",
		() => ({ disconnect: [missing()] }),
		`-|1|${L}`,
	],
	["disconnect []", "many", () => ({ disconnect: [] }), `-|1|${L}`],
	["disconnect true", "many", () => ({ disconnect: true }), INVALID],
	["set", "one", (r) => ({ set: [r[0]] }), `-|0|${L}`],
	["set, one stays", "one", (r) => ({ set: [r[0], r[1]] }), `-|01|${L}`],
	["set the same twice", "one", (r) => ({ set: [r[0], r[0]] }), `-|0|${L}`],
	["set []", "many", () => ({ set: [] }), "-|1|-"],
	["set [] without links", "none", () => ({ set: [] }), `-|1|${L}`],
	["create", "none", () => ({ create: NEW }), `n|1|${L}`, "0123n"],
	[
		"create two",
		"one",
		() => ({ create: [NEW, NEWER] }),
		`-|1mn|${L}`,
		"0123mn",
	],
	["create []", "one", () => ({ create: [] }), `-|1|${L}`],
	["update", "many", (r) => ({ update: change(r[2]) }), `-|1|${L}`, "012*3"],
	[
		"update two",
		"many",
		(r) => ({ update: [...L].map((name) => change(r[name])) }),
		`-|1|${L}`,
		[...RECORDS].map((name) => name + (L.includes(name) ? "*" : "")).join(""),
	],
	[
		"delete",
		"many",
		(r) => ({ delete: [r[2]] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	[
		"delete one id",
		"many",
		(r) => ({ delete: r[2] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	["delete []", "many", () => ({ delete: [] }), `-|1|${L}`],
	[
		"delete the same twice",
		"many",
		(r) => ({ delete: [r[2], r[2]] }),
		`-|1|${L.replace("2", "")}`,
		"013",
	],
	["delete missing", "many", () => ({ delete: [missing()] }), NOT_LINKED],
	[
		"delete, one missing",
		"many",
		(r) => ({ delete: [r[2], missing()] }),
		NOT_LINKED,
	],
	[
		"delete, one not linked",
		"many",
		(r) => ({ delete: [r[2], r[0]] }),
		NOT_LINKED,
	],
	["delete of another owner", "one", (r) => ({ delete: r[2] }), NOT_LINKED],
	["delete, no link", "none", (r) => ({ delete: r[1] }), NOT_LINKED],
	[
		"update { id: missing }",
		"many",
		() => ({ update: change(missing()) }),
		NOT_LINKED,
	],
	[
		"update of another owner",
		"one",
		(r) => ({ update: change(r[2]) }),
		NOT_LINKED,
	],
	["update, no link", "none", (r) => ({ update: change(r[1]) }), NOT_LINKED],
	[
		"update two, one not linked",
		"many",
		(r) => ({ update: [change(r[2]), change(r[0])] }),
		NOT_LINKED,
	],
	[
		"update the same twice",
		"many",
		(r) => ({ update: [change(r[2]), change(r[2])] }),
		`-|1|${L}`,
		"012*3",
	],
	[
		"update by list, one not linked",
		"many",
		(r) => ({ update: change({ $in: [r[2], r[0]] }) }),
		NOT_LINKED,
	],
	[
		"update by filter",
		"one",
		() => ({ update: changeWhere(ANY) }),
		`-|1|${L}`,
		"01*23",
	],
	[
		"update by filter, no link",
		"none",
		() => ({ update: changeWhere(ANY) }),
		`-|1|${L}`,
	],
	[
		"update by list and filter",
		"many",
		(r) => ({
			update: changeWhere({
				id: { $in: [...L].map((name) => r[name]) },
				name: "2",
			}),
		}),
		`-|1|${L}`,
		"012*3",
	],
	[
		"connect, update, no link",
		"none",
		(r) => ({ connect: r[0], update: change(r[0]) }),
		`0|1|${L}`,
		"0*123",
	],
	[
		"set, update one that is left out",
		"one",
		(r) => ({ set: [r[0]], update: change(r[1]) }),
		`-|0|${L}`,
		"01*23",
	],
	[
		"disconnect, update",
		"one",
		(r) => ({ disconnect: r[1], update: change(r[1]) }),
		`-|-|${L}`,
		"01*23",
	],
	[
		"connect, delete the same",
		"none",
		(r) => ({ connect: r[0], delete: r[0] }),
		`-|1|${L}`,
		"123",
	],
	[
		"set, delete the same",
		"one",
		(r) => ({ set: [r[0], r[3]], delete: r[0] }),
		`-|3|${L.replace("3", "")}`,
		"123",
	],
	[
		"connect missing, delete the same",
		"one",
		() => ({ connect: missing(), delete: missing() }),
		NOT_LINKED,
	],
	[
		"update, delete the same",
		"one",
		(r) => ({ update: change(r[1]), delete: r[1] }),
		`-|-|${L.replace("1", "")}`,
		"023",
	],
	[
		"create, update by filter",
		"none",
		() => ({ create: NEW, update: changeWhere({ name: "n" }) }),
		`n|1|${L}`,
		"0123n*",
	],
	["delete true", "many", () => ({ delete: true }), INVALID],
	[
		"connect, disconnect",
		"one",
		(r) => ({ connect: [r[0]], disconnect: [r[1]] }),
		`-|0|${L}`,
	],
	[
		"connect, create",
		"one",
		(r) => ({ connect: [r[0]], create: NEW }),
		`-|01n|${L}`,
		"0123n",
	],
	[
		"set, connect",
		"one",
		(r) => ({ set: [r[0]], connect: [r[1]] }),
		`-|01|${L}`,
	],
	[
		"set, create",
		"one",
		(r) => ({ set: [r[0]], create: NEW }),
		`-|0n|${L}`,
		"0123n",
	],
	[
		"set [], create",
		"one",
		() => ({ set: [], create: NEW }),
		`-|n|${L}`,
		"0123n",
	],
	[
		"connect, update",
		"one",
		(r) => ({ connect: [r[0]], update: change(r[0]) }),
		`-|01|${L}`,
		"0*123",
	],
	[
		"create, delete",
		"one",
		(r) => ({ create: NEW, delete: [r[1]] }),
		`-|n|${L.replace("1", "")}`,
		"023n",
	],
	["unknown operation", "one", (r) => ({ conect: [r[0]] }), NOT_VALID],
	["operations in a list", "one", (r) => [{ connect: [r[0]] }], INVALID],
	["empty object", "one", () => ({}), NOT_VALID],
];

const CASES: Record<Kind, readonly Case[]> = {
	belongsTo: [
		...SINGLE,
		["id of another owner", "one", (r) => r[2], "-|2|2"],
		["connect of another owner", "none", (r) => ({ connect: r[2] }), "2|1|2"],
		["disconnect [other id]", "one", (r) => ({ disconnect: [r[3]] }), "-|-|2"],
		["missing id", "one", missing, FOREIGN_KEY],
		["connect missing", "one", () => ({ connect: missing() }), FOREIGN_KEY],
		["set missing", "one", () => ({ set: missing() }), FOREIGN_KEY],
		[
			"connect missing, delete the same",
			"one",
			() => ({ connect: missing(), delete: missing() }),
			FOREIGN_KEY,
		],
	],
	hasOne: [
		...SINGLE,
		[
			"connect missing, delete the same",
			"one",
			() => ({ connect: missing(), delete: missing() }),
			NOT_LINKED,
		],
		["missing id", "one", missing, FOREIGN_KEY],
		["connect missing", "one", () => ({ connect: missing() }), FOREIGN_KEY],
		["set missing", "one", () => ({ set: missing() }), FOREIGN_KEY],
		["missing id, no link", "none", missing, FOREIGN_KEY],
		["id of another owner", "one", (r) => r[2], "-|2|-"],
		["connect of another owner", "none", (r) => ({ connect: r[2] }), "2|1|-"],
		["set of another owner", "many", (r) => ({ set: r[1] }), "-|-|1"],
		["disconnect [other id]", "one", (r) => ({ disconnect: [r[2]] }), "-|1|2"],
	],
	hasMany: [
		...several("23"),
		["missing id", "one", () => [missing()], FOREIGN_KEY],
		["missing id, no link", "none", () => [missing()], FOREIGN_KEY],
		[
			"connect missing",
			"one",
			(r) => ({ connect: [r[0], missing()] }),
			FOREIGN_KEY,
		],
		["set missing", "one", (r) => ({ set: [r[0], missing()] }), FOREIGN_KEY],
		["ids of another owner", "none", (r) => [r[1], r[2]], "12|-|3"],
		["connect of others", "one", (r) => ({ connect: [r[2], r[0]] }), "-|012|3"],
		["set of others", "many", (r) => ({ set: [r[1], r[3]] }), "-|-|13"],
	],
	manyToMany: [
		...several("12"),
		["ids of another owner", "none", (r) => [r[1], r[2]], "12|1|12"],
		[
			"connect of others",
			"one",
			(r) => ({ connect: [r[2], r[0]] }),
			"-|012|12",
		],
		["disconnect shared", "one", (r) => ({ disconnect: [r[1]] }), "-|-|12"],
		["delete shared", "one", (r) => ({ delete: [r[1]] }), "-|-|2", "023"],
		["missing id", "one", () => [missing()], FOREIGN_KEY],
		[
			"connect missing",
			"one",
			(r) => ({ connect: [r[0], missing()] }),
			FOREIGN_KEY,
		],
		["set missing", "one", (r) => ({ set: [r[0], missing()] }), FOREIGN_KEY],
	],
};

export function testRelationWrites(only: Kind): void {
	setupRecords(`relation_write_${only}`);

	describe.each(RELATIONS.filter((relation) => relation.kind === only))(
		"$kind: $field of $model",
		({ kind, model, field, target }) => {
			const isSelf = model === target;

			/** What a case expects: an error code or the complete state */
			const expectation = (
				value: unknown,
				links: string,
				records: string,
			): string | State => {
				// A circular chain is refused, see "nested create" in the docs
				const nests =
					typeof value === "object" &&
					value !== null &&
					["create", "update"].some(
						(key) => [(value as Row)[key] ?? []].flat().length > 0,
					);
				if (isSelf && nests) return INVALID;
				if (!links.includes("|")) return links;
				const state = {
					...START,
					[`${model}.${field}`]: links,
					[target]: records,
				};
				// Deleting a node removes its other links as well
				if (isSelf && records.length < RECORDS.length) {
					const gone = [...RECORDS].filter((name) => !records.includes(name));
					for (const relation of RELATIONS) {
						const key = `${relation.model}.${relation.field}`;
						if (relation.model !== "node" || relation.field === field) continue;
						state[key] = START[key]!.split("|")
							.map((list) => {
								const left = [...list].filter((name) => !gone.includes(name));
								return left.join("") || "-";
							})
							.join("|");
					}
				}
				return state;
			};

			const check = async (
				expected: string | State,
				write: () => Promise<unknown>,
				owner: number,
			) => {
				setDirty(true);
				if (typeof expected === "string") {
					expect(await codeOf(write)).toBe(expected);
					expect(await readState(), "changed nothing").toEqual(START);
					setDirty(false);
					return;
				}
				const result = await write();
				expect(await readState()).toEqual(expected);
				const record = Array.isArray(result) ? result[0] : result;
				expect(linked(record, field), "returned record").toBe(
					expected[`${model}.${field}`]!.split("|")[owner],
				);
			};

			const options = { populate: { [field]: true } } as never;

			it("has cases for every operation of core", () => {
				const used = new Set(
					CASES[kind].flatMap(([, , value]) => {
						const input = value({} as Ids);
						return typeof input === "object" && input !== null
							? Object.keys(input)
							: [];
					}),
				);
				for (const operation of RELATION_OPERATIONS) {
					expect([...used]).toContain(operation);
				}
			});

			describe.each(CASES[kind])(
				"%s on %s",
				(_title, owner, value, links, records = RECORDS) => {
					const index = OWNERS.indexOf(owner);

					it("update", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.update(
									model,
									ids[model]![owner]!,
									{ [field]: input } as never,
									options,
								),
							index,
						);
					});

					it("updateMany", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.updateMany(
									model,
									{ name: owner } as never,
									{ [field]: input } as never,
									options,
								),
							index,
						);
					});

					it("upsert of an existing record", async () => {
						const input = value(ids[target]!);
						await check(
							expectation(input, links, records),
							() =>
								datrix.upsert(
									model,
									{ name: owner, [field]: input } as never,
									{ conflictOn: ["name"], ...(options as object) } as never,
								),
							index,
						);
					});

					// A new record is like the one without links
					if (owner !== "none") return;
					const added = (state: string | State) => {
						if (typeof state === "string") return state;
						const result = { ...state };
						for (const key of Object.keys(result)) {
							if (key.startsWith(`${model}.`)) result[key] += "|-";
						}
						const [mine, ...rest] = links.split("|");
						result[`${model}.${field}`] = ["-", ...rest, mine].join("|");
						result["owners"] = "many many new none none one one";
						return result;
					};

					it.each(["create", "upsert"] as const)("%s", async (method) => {
						const input = value(ids[target]!);
						const data = { name: "new", [field]: input } as never;
						await check(
							added(expectation(input, links, records)),
							() =>
								method === "create"
									? datrix.create(model, data, options)
									: datrix.upsert(model, data, {
											conflictOn: ["name"],
											...(options as object),
										} as never),
							3,
						);
					});
				},
			);
		},
	);
}
