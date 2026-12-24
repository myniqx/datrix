import fs from "node:fs/promises";
import path from "node:path";
import type { Datrix, DatrixConfig, DatrixEntry } from "@datrix/core";
import type { ApiPlugin } from "../../src/api";
import type { AuthConfig } from "../../src/auth/types";
import { createTestConfigWithAuth, type TestRoles } from "./config-auth";
import { getRunId } from "./adapter";
import { createRequest } from "./helper";

export interface ApiAnswer {
	readonly status: number;
	/** Code of the error, if the answer is one */
	readonly code: string | undefined;
	readonly body: Record<string, any>;
	readonly text: string;
}

export interface AuthRecord extends DatrixEntry {
	email: string;
	password: string;
	passwordSalt: string;
	role: string;
	resetToken: string | null;
	resetTokenExpiry: Date | null;
}

type RequestOptions = NonNullable<Parameters<typeof createRequest>[1]>;

/** An API with authentication and an empty database, called over HTTP requests */
export async function startAuthApi(
	name: string,
	auth: Partial<AuthConfig<TestRoles>> = {},
	schemas?: DatrixConfig["schemas"],
) {
	const dir = path.join(
		process.cwd(),
		`packages/api/tests/.tmp-${name}-${getRunId()}`,
	);
	await fs.rm(dir, { recursive: true, force: true });
	await fs.mkdir(dir, { recursive: true });

	const datrix: Datrix = await (
		await createTestConfigWithAuth(dir, auth, schemas)
	)();
	await (await datrix.beginMigrate()).apply();
	const plugin = datrix.getPlugin("api") as unknown as ApiPlugin<TestRoles>;

	const send = async (request: Request): Promise<ApiAnswer> => {
		const response = await plugin.handleRequest(request, datrix);
		const text = await response.text();
		const body = JSON.parse(text);
		return { status: response.status, code: body.error?.code, body, text };
	};
	const call = (url: string, options?: RequestOptions) =>
		send(createRequest(url, options));
	const post = (url: string, body: Record<string, unknown>) =>
		call(url, { method: "POST", body });

	return {
		datrix,
		plugin,
		send,
		call,
		post,
		register: (email: string, password: string) =>
			post("/api/auth/register", { email, password, name: "Test user" }),
		login: (email: string, password: string) =>
			post("/api/auth/login", { email, password }),
		authRecord: (email: string) =>
			datrix.raw.findOne<AuthRecord>("authentication", { email }),
		stop: async () => {
			await datrix.shutdown();
			await fs.rm(dir, { recursive: true, force: true });
		},
	};
}

export type AuthApi = Awaited<ReturnType<typeof startAuthApi>>;
