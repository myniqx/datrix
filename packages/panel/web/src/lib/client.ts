/**
 * Browser side of the RPC interface. `datrix` has the same methods as the
 * server's instance: `datrix.findMany("user", { limit: 20 })`.
 */

import type { IRawCrud } from "@datrix/core";
import { decode, encode } from "../../../src/shared/codec";
import {
	type ActionMethods,
	DATA_METHODS,
	type DataMethod,
	type MetaResults,
	RPC_PATH,
	type RpcError,
	type RpcMethod,
	type RpcRequest,
	type RpcResponse,
} from "../../../src/shared/protocol";
import { getToken } from "./token";

/** Error returned by the server. `details` is the serialized DatrixError. */
export class DatrixRpcError extends Error {
	readonly code: string;

	constructor(
		readonly details: RpcError,
		readonly status: number,
	) {
		super(details.message);
		this.name = details.type;
		this.code = details.code;
	}
}

/** The panel process does not answer, usually because it was stopped */
export class ConnectionError extends Error {}

async function call(
	method: RpcMethod,
	args: readonly unknown[],
): Promise<unknown> {
	const request: RpcRequest = { method, args };
	let status: number;
	let text: string;
	try {
		const response = await fetch(RPC_PATH, {
			method: "POST",
			headers: {
				authorization: `Bearer ${getToken()}`,
				"content-type": "application/json",
			},
			body: encode(request),
		});
		status = response.status;
		text = await response.text();
	} catch (error) {
		throw new ConnectionError("The panel does not respond", { cause: error });
	}

	let response: RpcResponse;
	try {
		response = decode(text) as RpcResponse;
	} catch (error) {
		throw new ConnectionError("Unexpected response", { cause: error });
	}
	if (!response.ok) throw new DatrixRpcError(response.error, status);
	return response.result;
}

/** Fails to compile when the list of methods and `IRawCrud` differ */
type Crud = { [K in DataMethod]: IRawCrud[K] } & {
	[K in Exclude<keyof IRawCrud, DataMethod>]: never;
};

export const datrix = Object.fromEntries(
	Object.keys(DATA_METHODS).map((method) => [
		method,
		(...args: unknown[]) => call(method as DataMethod, args),
	]),
) as Crud as IRawCrud;

export function callMeta<K extends keyof MetaResults>(
	method: K,
): Promise<MetaResults[K]> {
	return call(method, []) as Promise<MetaResults[K]>;
}

/** Methods of the migrate and doctor pages */
export function callAction<K extends keyof ActionMethods>(
	method: K,
	...args: Parameters<ActionMethods[K]>
): Promise<ReturnType<ActionMethods[K]>> {
	return call(method, args) as Promise<ReturnType<ActionMethods[K]>>;
}
