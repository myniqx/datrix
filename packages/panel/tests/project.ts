/**
 * Project the server tests run against: the database under test with the API plugin's
 * authentication, a plugin table, hooks and sensitive fields.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiPlugin } from "@datrix/api";
import type { DatrixPlugin, SchemaDefinition } from "@datrix/core";
import { BasePlugin, type Datrix, defineConfig } from "@datrix/core";
import {
	getAdapter,
	getTestAdapterType,
	getTestIdType,
} from "../../api/tests/data/adapter";
import type { DatrixConfig } from "@datrix/core";

/** Stands in for the upload plugin, without its file handling */
class MediaPlugin extends BasePlugin<object> {
	readonly name = "media-test";
	readonly version = "1.0.0";
	async init(): Promise<void> {}
	async destroy(): Promise<void> {}
	override async getSchemas(): Promise<SchemaDefinition[]> {
		return [{ name: "media", fields: { filename: { type: "string" } } }];
	}
}

const schemas: SchemaDefinition[] = [
	{
		name: "user",
		fields: {
			email: { type: "string", required: true, unique: true },
			name: { type: "string" },
			password: { type: "string", sensitive: true },
			keys: {
				type: "array",
				items: { type: "string", sensitive: true },
			},
			posts: { type: "relation", kind: "hasMany", model: "post" },
			comments: {
				type: "relation",
				kind: "hasMany",
				model: "comment",
				foreignKey: "writerId",
			},
			// Same column as authentication.user
			login: {
				type: "relation",
				kind: "hasOne",
				model: "authentication",
				foreignKey: "userId",
			},
		},
	},
	{
		name: "post",
		fields: {
			title: { type: "string", required: true, minLength: 3 },
			slug: { type: "string" },
			publishedAt: { type: "date" },
			meta: { type: "json" },
			author: { type: "relation", kind: "belongsTo", model: "user" },
			reviewer: {
				type: "relation",
				kind: "belongsTo",
				model: "user",
				sensitive: true,
			},
			tags: { type: "relation", kind: "manyToMany", model: "tag" },
			images: { type: "file", multiple: true },
			cover: { type: "file", allowedTypes: ["image/*"] },
		},
		hooks: {
			beforeCreate: async (query) => ({
				...query,
				data: query.data.map((item) => ({
					...item,
					slug: String((item as { title?: unknown }).title).toLowerCase(),
				})),
			}),
			beforeDelete: async () => {
				throw new Error("Posts cannot be deleted");
			},
		} as NonNullable<SchemaDefinition["hooks"]>,
	},
	{
		name: "comment",
		fields: {
			text: { type: "string" },
			writer: {
				type: "relation",
				kind: "belongsTo",
				model: "user",
				required: true,
			},
		},
	},
	{ name: "tag", fields: { label: { type: "string", default: () => "x" } } },
];

export interface TestProject {
	readonly datrix: Datrix;
	cleanup(): Promise<void>;
}

export async function createProject(): Promise<TestProject> {
	const root = await mkdtemp(join(tmpdir(), "datrix-panel-"));
	const adapter = await getAdapter(getTestAdapterType(), root);
	const datrix = await defineConfig(() => ({
		adapter: adapter as unknown as DatrixConfig["adapter"],
		idType: getTestIdType(),
		schemas,
		plugins: [
			new MediaPlugin({}) as unknown as DatrixPlugin,
			new ApiPlugin({
				auth: {
					roles: ["user"],
					defaultRole: "user",
					defaultPermission: {},
					jwt: { secret: "x".repeat(32) },
				},
			}) as unknown as DatrixPlugin,
		],
	}))();
	await (await datrix.beginMigrate()).apply();
	return {
		datrix,
		cleanup: async () => {
			await datrix.shutdown();
			await rm(root, { recursive: true, force: true });
		},
	};
}
