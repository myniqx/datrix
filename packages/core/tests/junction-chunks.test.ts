/**
 * Junction rows are written for all parents at once, but in several queries
 * where one statement would have too many parameters.
 */

import { describe, expect, it } from "vitest";
import { writeRelations } from "../src/query-executor/relations";
import { SchemaRegistry } from "../src/schema";
import type { QueryRunner } from "../src/types/adapter";

type Query = {
	type: string;
	data?: readonly Record<string, unknown>[];
	where?: Record<string, { $in: readonly number[] }>;
};

const PARENTS = Array.from({ length: 6_000 }, (_, index) => index + 1);

function setup() {
	const registry = new SchemaRegistry();
	registry.register({
		name: "post",
		fields: { tags: { type: "relation", kind: "manyToMany", model: "tag" } },
	});
	registry.register({ name: "tag", fields: { name: { type: "string" } } });
	registry.finalizeRegistry();

	const queries: Query[] = [];
	const runner = {
		executeQuery: async (query: Query) => {
			queries.push(query);
			return { rows: [], metadata: { rowCount: 0, affectedRows: 0 } };
		},
	} as unknown as QueryRunner;
	const write = (
		tags: Record<string, readonly number[]>,
		parentIds: readonly number[],
		inserted?: ReadonlySet<number>,
	) =>
		writeRelations(
			{ tags } as never,
			parentIds,
			registry.get("post")!,
			runner,
			registry,
			false,
			inserted ? { inserted } : {},
		);
	return { queries, write };
}

const rowsOf = (queries: readonly Query[]) =>
	queries.flatMap(({ data = [] }) =>
		data.map((row) => `${row["postId"]}>${row["tagId"]}`),
	);

describe("Junction rows of many parents", () => {
	it("splits the inserted rows, new parents need no delete", async () => {
		const { queries, write } = setup();
		await write({ set: [1, 2] }, PARENTS, new Set(PARENTS));
		expect(queries.map(({ type, data }) => [type, data?.length])).toEqual([
			["insert", 10_000],
			["insert", 2_000],
		]);
		expect(rowsOf(queries)).toEqual(
			PARENTS.flatMap((id) => [`${id}>1`, `${id}>2`]),
		);
	});

	it("splits the parents of a delete", async () => {
		const { queries, write } = setup();
		const parents = Array.from({ length: 10_001 }, (_, index) => index + 1);
		await write({ disconnect: [7] }, parents);
		expect(queries.map(({ type }) => type)).toEqual(["delete", "delete"]);
		expect(queries.flatMap(({ where }) => where!["postId"]!.$in)).toEqual(
			parents,
		);
		expect(queries.map(({ where }) => where!["tagId"])).toEqual([
			{ $in: [7] },
			{ $in: [7] },
		]);
	});

	it("deletes the links of existing parents only", async () => {
		const { queries, write } = setup();
		await write({ set: [1] }, [1, 2, 3], new Set([2]));
		expect(queries.map(({ type }) => type)).toEqual(["delete", "insert"]);
		expect(queries[0]!.where).toEqual({ postId: { $in: [1, 3] } });
		expect(rowsOf(queries)).toEqual(["1>1", "2>1", "3>1"]);
	});

	it("writes the links of a parent that is listed twice once", async () => {
		const { queries, write } = setup();
		await write({ set: [1] }, [1, 2, 1]);
		expect(rowsOf(queries)).toEqual(["1>1", "2>1"]);
	});
});
