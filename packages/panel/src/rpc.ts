/**
 * Runs RPC calls. Only the methods listed here can be reached, there is no
 * lookup of arbitrary names on the datrix instance.
 */

import type { Datrix } from "@datrix/core";
import { SchemaAccess } from "./access";
import { PanelError } from "./errors";
import { Guard } from "./guard";
import { getPanelInfo } from "./info";
import type { MediaFiles } from "./media";
import { describeSchema } from "./schemas";
import {
	DATA_METHODS,
	type DataMethod,
	type MetaResults,
} from "./shared/protocol";

type Handler = (args: readonly unknown[]) => unknown;

export type RpcHandler = (request: unknown) => Promise<unknown>;

export function createRpcHandler(
	datrix: Datrix,
	media: MediaFiles,
): RpcHandler {
	const access = new SchemaAccess(datrix);
	const guard = new Guard(access, media);

	const meta: { [K in keyof MetaResults]: () => MetaResults[K] } = {
		"meta.info": () => getPanelInfo(datrix.getAdapter()),
		"meta.schemas": () => {
			const all = datrix.getAllSchemas();
			return all.map((schema) => describeSchema(schema, all, access, media));
		},
	};

	const methods = new Map<string, Handler>(Object.entries(meta));
	for (const method of Object.keys(DATA_METHODS) as DataMethod[]) {
		methods.set(method, async (args) => {
			const schema = guard.check(method, args);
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
