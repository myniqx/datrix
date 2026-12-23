/**
 * The foreign key column of a relation declared on both sides does not depend
 * on the order of the schemas.
 */

import { describe, expect, it } from "vitest";
import { SchemaRegistry } from "../../src/schema";
import type {
	FieldDefinition,
	RelationField,
	SchemaDefinition,
} from "../../src/types/core/schema";

type Options = Partial<RelationField>;

const relation = (
	kind: RelationField["kind"],
	model: string,
	options: Options = {},
): FieldDefinition => ({ type: "relation", kind, model, ...options });

function finalize(schemas: readonly SchemaDefinition[]): SchemaRegistry {
	const registry = new SchemaRegistry();
	registry.registerMany(schemas);
	registry.finalizeRegistry();
	return registry;
}

/** `parentId` of the child, after checking that both orders agree on it */
function column(
	owner: Options | null,
	inverse: Options & { kind: "hasOne" | "hasMany" },
): FieldDefinition {
	const { kind, ...options } = inverse;
	const parent: SchemaDefinition = {
		name: "parent",
		fields: {
			children: relation(kind, "child", { foreignKey: "parentId", ...options }),
		},
	};
	const child: SchemaDefinition = {
		name: "child",
		fields: {
			title: { type: "string" },
			...(owner && { parent: relation("belongsTo", "parent", owner) }),
		},
	};
	const [first, second] = [
		[parent, child],
		[child, parent],
	].map((schemas) => finalize(schemas).get("child")!.fields["parentId"]!);
	expect(first).toEqual(second);
	return first!;
}

describe("Foreign key columns declared on both sides", () => {
	it("follows a required belongsTo", () => {
		expect(column({ required: true }, { kind: "hasMany" })).toEqual({
			type: "number",
			required: true,
			hidden: true,
			references: { table: "parents", column: "id", onDelete: "cascade" },
		});
	});

	it("is optional with setNull by default", () => {
		for (const owner of [null, {}]) {
			expect(column(owner, { kind: "hasMany" })).toMatchObject({
				required: false,
				references: { onDelete: "setNull" },
			});
		}
	});

	it("is unique for hasOne", () => {
		for (const owner of [null, {}, { required: true }]) {
			expect(column(owner, { kind: "hasOne" })).toMatchObject({
				unique: true,
				required: owner !== null && "required" in owner,
			});
		}
		expect(column({}, { kind: "hasMany" })).not.toHaveProperty("unique");
	});

	it("takes onDelete / onUpdate from either side, belongsTo first", () => {
		const actions = (owner: Options, inverse: Options) => {
			const field = column(owner, { kind: "hasMany", ...inverse });
			const { onDelete, onUpdate } = (field as { references: Options })
				.references;
			return { onDelete, onUpdate };
		};
		expect(actions({}, { onDelete: "restrict", onUpdate: "cascade" })).toEqual({
			onDelete: "restrict",
			onUpdate: "cascade",
		});
		expect(
			actions(
				{ onDelete: "cascade", onUpdate: "restrict" },
				{ onDelete: "restrict", onUpdate: "cascade" },
			),
		).toEqual({ onDelete: "cascade", onUpdate: "restrict" });
		// a required column cannot be cleared
		expect(actions({ required: true }, { onDelete: "setNull" })).toMatchObject({
			onDelete: "cascade",
		});
	});

	it("handles relations to the own schema", () => {
		const fields = {
			children: relation("hasMany", "node", { foreignKey: "parentId" }),
			parent: relation("belongsTo", "node", { onDelete: "restrict" }),
		};
		for (const names of [
			["children", "parent"],
			["parent", "children"],
		] as const) {
			const registry = finalize([
				{
					name: "node",
					fields: Object.fromEntries(names.map((n) => [n, fields[n]])),
				},
			]);
			expect(registry.get("node")!.fields["parentId"]).toMatchObject({
				references: { table: "nodes", onDelete: "restrict" },
			});
		}
	});

	it("leaves a column declared as a field alone", () => {
		const declared: FieldDefinition = { type: "number", required: true };
		const registry = finalize([
			{
				name: "parent",
				fields: {
					child: relation("hasOne", "child", { foreignKey: "parentId" }),
				},
			},
			{
				name: "child",
				fields: {
					parent: relation("belongsTo", "parent"),
					parentId: declared,
				},
			},
		]);
		expect(registry.get("child")!.fields["parentId"]).toEqual(declared);
	});
});
