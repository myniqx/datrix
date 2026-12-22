/**
 * Reads what the panel is connected to from the adapter's config, which has a
 * different shape in every adapter.
 */

import { resolve } from "node:path";
import type { DatabaseAdapter } from "@datrix/core";
import type { PanelInfo } from "./shared/protocol";

type Config = Record<string, unknown>;

function configOf(adapter: DatabaseAdapter): Config {
	return (adapter.config ?? {}) as Config;
}

function text(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}

function withPort(host: unknown, port: unknown): string | null {
	const name = text(host);
	if (name === null) return null;
	return typeof port === "number" ? `${name}:${port}` : name;
}

/**
 * Host and database of a connection string, without the user info.
 *
 * Unescaped `/`, `?` or `#` in a password move the end of the authority into
 * the password. Then an `@` is left after it, and nothing is returned instead
 * of showing a part of the password as the host.
 */
export function parseConnectionTarget(uri: string): {
	host: string | null;
	database: string | null;
} {
	const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)(.*)$/is.exec(uri);
	if (!match) return { host: null, database: null };
	const [, authority = "", path = "", rest = ""] = match;
	if (path.includes("@") || rest.includes("@")) {
		return { host: null, database: null };
	}

	let database = path.slice(1);
	try {
		database = decodeURIComponent(database);
	} catch {
		// Keep the undecoded name
	}
	return {
		host: text(authority.slice(authority.lastIndexOf("@") + 1)),
		database: text(database),
	};
}

export function getPanelInfo(adapter: DatabaseAdapter): PanelInfo {
	const config = configOf(adapter);

	switch (adapter.name) {
		case "json": {
			const root = text(config["root"]);
			return {
				adapter: adapter.name,
				host: null,
				database: root === null ? null : resolve(root),
			};
		}
		case "mongodb": {
			const uri = text(config["uri"]);
			const target = uri === null ? null : parseConnectionTarget(uri);
			return {
				adapter: adapter.name,
				host: target?.host ?? null,
				database: text(config["database"]) ?? target?.database ?? null,
			};
		}
		default: {
			// The postgres config is a driver, which describes itself in `target`
			const target = (config["target"] ?? config) as Config;
			return {
				adapter: adapter.name,
				host: withPort(target["host"], target["port"]),
				database: text(target["database"]),
			};
		}
	}
}

/**
 * Strings that must never appear in a response, longest first so that a
 * connection string is replaced before the password inside it.
 */
export function getSecrets(adapter: DatabaseAdapter): readonly string[] {
	const config = configOf(adapter);
	const secrets = new Set<string>();
	// Replacing a password like "postgres" would only garble error messages
	const guessable = [adapter.name, config["user"], config["database"]];
	const addPassword = (value: string | null | undefined): void => {
		if (value && value.length >= 8 && !guessable.includes(value)) {
			secrets.add(value);
		}
	};

	addPassword(text(config["password"]));
	for (const key of ["uri", "connectionString"]) {
		const uri = text(config[key]);
		if (uri === null) continue;
		secrets.add(uri);
		const password = /^[^:]+:\/\/[^:@]*:(.*)@/s.exec(uri)?.[1];
		addPassword(password);
		try {
			addPassword(password && decodeURIComponent(password));
		} catch {
			// Not percent-encoded
		}
	}
	return [...secrets].sort((a, b) => b.length - a.length);
}
