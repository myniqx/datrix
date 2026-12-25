/**
 * Runs RPC calls. Only the methods listed here can be reached, there is no
 * lookup of arbitrary names on the datrix instance.
 */

import type { Datrix } from "@datrix/core";
import { SchemaAccess } from "./access";
import { imageOrigins } from "./display";
import { PanelError } from "./errors";
import { Doctor } from "./doctor";
import { Guard } from "./guard";
import { getPanelInfo } from "./info";
import type { Jobs } from "./jobs";
import type { MediaFiles } from "./media";
import { type ConvertIds, Migrations } from "./migrations";
import { Project, type ProjectOptions } from "./project/project";
import { describeSchema } from "./schemas";
import {
	type ActionMethods,
	DATA_METHODS,
	type DataMethod,
	isWriteMethod,
	type MetaResults,
} from "./shared/protocol";

type Handler = (args: readonly unknown[]) => unknown;

type Unchecked<T extends readonly unknown[]> = { [I in keyof T]: unknown };

export type RpcHandler = (request: unknown) => Promise<unknown>;

export function createRpcHandler(
	datrix: Datrix,
	media: MediaFiles,
	jobs: Jobs,
	options: {
		readonly secrets: readonly string[];
		readonly convertIds?: ConvertIds | undefined;
		readonly project?: ProjectOptions | undefined;
	},
): RpcHandler {
	const access = new SchemaAccess(datrix);
	const guard = new Guard(access, media);

	const meta: { [K in keyof MetaResults]: () => MetaResults[K] } = {
		"meta.info": () => getPanelInfo(datrix.getAdapter()),
		"meta.schemas": () => {
			const all = datrix.getAllSchemas();
			const origins = imageOrigins(datrix, media);
			return all.map((schema) =>
				describeSchema(schema, all, access, media, origins),
			);
		},
	};

	const migrations = new Migrations(datrix, jobs, options);
	const doctor = new Doctor(datrix, jobs, options.secrets);
	const project = new Project(datrix, jobs, options.project, options.secrets);
	// The arguments come from outside, each method checks its own
	const actions: {
		[K in keyof ActionMethods]: (
			...args: Unchecked<Parameters<ActionMethods[K]>>
		) => Promise<ReturnType<ActionMethods[K]>>;
	} = {
		"records.countReferences": async (name, column, ids) => {
			const { table, where } = guard.checkReferences(name, column, ids);
			const { metadata } = await datrix
				.getAdapter()
				.executeQuery({ type: "count", table, where });
			return metadata.count ?? 0;
		},
		"migrate.status": () => migrations.status(),
		"migrate.plan": () => migrations.plan(),
		"migrate.resolve": (id, answers) => migrations.resolve(id, answers),
		"migrate.apply": (id) => migrations.apply(id),
		"doctor.diagnose": () => doctor.diagnose(),
		"doctor.fix": (id, keys, fixOptions) => doctor.fix(id, keys, fixOptions),
		"project.status": async () => project.status(),
		"schema.preview": (schema) => project.preview(schema),
		"schema.create": (schema, hash) => project.create(schema, hash),
		"project.reload": () => project.reload(),
		"project.types": (path) => project.generateTypes(path),
	};

	const methods = new Map<string, Handler>(Object.entries(meta));
	for (const [method, run] of Object.entries(actions)) {
		methods.set(method, (args) =>
			(run as (...a: unknown[]) => unknown)(...args),
		);
	}
	for (const method of Object.keys(DATA_METHODS) as DataMethod[]) {
		methods.set(method, async (args) => {
			const schema = guard.check(method, args);
			if (isWriteMethod(method) && jobs.changing) {
				throw new PanelError(
					"The structure of the database is being changed. Try again when that is done.",
					"PANEL_BUSY",
				);
			}
			const call = datrix[method] as (...args: unknown[]) => Promise<unknown>;
			const result = await call.apply(datrix, [...args]);
			return guard.mask(schema, result);
		});
	}

	return async (request) => {
		const { method, args } = (request ?? {}) as {
			method?: unknown;
			args?: unknown;
		};
		if (typeof method !== "string" || !Array.isArray(args)) {
			throw new PanelError(
				"Expected { method, args }",
				"PANEL_INVALID_REQUEST",
			);
		}
		const handler = methods.get(method);
		if (!handler) {
			throw new PanelError(`Unknown method: ${method}`, "PANEL_UNKNOWN_METHOD");
		}
		return handler(args);
	};
}
