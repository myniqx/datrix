import { DatrixError } from "@datrix/core";
import type { RpcError } from "./shared/protocol";

export type PanelErrorCode =
	| "PANEL_INVALID_REQUEST"
	| "PANEL_UNKNOWN_METHOD"
	| "PANEL_SCHEMA_NOT_FOUND"
	| "PANEL_READ_ONLY"
	| "PANEL_SENSITIVE_FIELD"
	| "PANEL_UNAUTHORIZED"
	| "PANEL_FORBIDDEN"
	| "PANEL_NOT_FOUND"
	| "PANEL_PORT_IN_USE"
	| "PANEL_OUTDATED"
	| "PANEL_UNANSWERED"
	| "PANEL_BUSY"
	| "PANEL_INVALID_SCHEMA"
	| "PANEL_PATH_REFUSED"
	| "PANEL_FILE_EXISTS"
	| "PANEL_UNSUPPORTED"
	| "PANEL_RELOAD_FAILED";

/** A request the panel itself refuses */
export class PanelError extends DatrixError {
	constructor(
		message: string,
		code: PanelErrorCode,
		context?: Record<string, unknown>,
	) {
		super(message, { code, context });
	}
}

/**
 * The config may load a different copy of `@datrix/core` than the panel, so
 * errors are recognized by shape instead of `instanceof`.
 */
function isDatrixErrorLike(
	error: unknown,
): error is Error & { code: string; toJSON(): RpcError } {
	return (
		error instanceof Error &&
		typeof (error as { code?: unknown }).code === "string" &&
		typeof (error as { toJSON?: unknown }).toJSON === "function"
	);
}

/** `scheme://user:password@` up to the last `@` before a space or quote */
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^\s"'`]*@/gi;

/** Replaces connection credentials in every string of `value` */
export function redact(value: unknown, secrets: readonly string[]): unknown {
	if (typeof value === "string") {
		let text = value;
		for (const secret of secrets) text = text.replaceAll(secret, "***");
		return text.replace(URL_CREDENTIALS, "$1***@");
	}
	if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
	if (value !== null && typeof value === "object") {
		const proto: unknown = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return value;
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, redact(item, secrets)]),
		);
	}
	return value;
}

/**
 * Error as it is sent to the browser: no stack, no connection credentials and
 * no query parameters, which can hold values the user did not send (a password
 * hash written by a hook).
 */
export function serializeError(
	error: unknown,
	secrets: readonly string[],
): RpcError {
	if (!isDatrixErrorLike(error)) {
		const known = error instanceof Error;
		return redact(
			{
				type: known ? error.name : "Error",
				message: known ? error.message : String(error),
				code: "UNKNOWN_ERROR",
			},
			secrets,
		) as RpcError;
	}

	const json = { ...error.toJSON() } as Record<string, unknown>;
	const context = json["context"];
	if (context !== null && typeof context === "object") {
		const { params: _params, ...rest } = context as Record<string, unknown>;
		json["context"] = rest;
	}
	return {
		...(redact(json, secrets) as RpcError),
		type: String(json["type"]),
		code: error.code,
	};
}
