/**
 * The real `datrix panel` in a project outside of the repository: creating a
 * schema, loading the config again, types, and how the processes end. Uses the
 * built packages, except for the CLI itself.
 */

import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as Protocol from "../../panel/src/shared/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PACKAGES = path.resolve(__dirname, "../..");
const REGISTER = pathToFileURL(
	path.join(PACKAGES, "cli/node_modules/jiti/lib/jiti-register.mjs"),
).href;

const CONFIG = `import { defineConfig } from "@datrix/core";
import { JsonAdapter } from "@datrix/adapter-json";
import { appendFileSync } from "node:fs";
import { userSchema } from "./schemas/user.schema";

appendFileSync("pids.txt", process.pid + "\\n");

export default defineConfig(() => ({
	adapter: new JsonAdapter({ root: "./data" }),
	schemas: [userSchema],
}));
`;

let root: string;
let cli: ChildProcess;
let output: string;
let origin: string;
let token: string;

const file = (name: string): string => path.join(root, name);

beforeEach(async () => {
	root = await fs.realpath(
		await fs.mkdtemp(path.join(os.tmpdir(), "datrix-panel-reload-")),
	);
	await fs.mkdir(file("node_modules/@datrix"), { recursive: true });
	for (const name of ["core", "panel", "adapter-json"]) {
		await fs.symlink(
			path.join(PACKAGES, name),
			file(`node_modules/@datrix/${name}`),
			"junction",
		);
	}
	await fs.mkdir(file("schemas"));
	await fs.writeFile(file("package.json"), "{}");
	await fs.writeFile(file("datrix.config.ts"), CONFIG);
	await fs.writeFile(
		file("schemas/user.schema.ts"),
		`import { defineSchema } from "@datrix/core";
export const userSchema = defineSchema({ name: "user", fields: { name: { type: "string" } } });
`,
	);
});

afterEach(async () => {
	if (cli.exitCode === null && cli.signalCode === null) {
		const exited = new Promise((done) => cli.once("exit", done));
		cli.kill("SIGKILL");
		await exited;
	}
	await runningCount(0);
	await fs.rm(root, { recursive: true, force: true });
});

function start(): void {
	output = "";
	cli = spawn(
		process.execPath,
		[
			"--import",
			REGISTER,
			path.join(PACKAGES, "cli/src/index.ts"),
			"panel",
			"--no-open",
			"--port",
			"0",
		],
		{ cwd: root, stdio: ["ignore", "pipe", "pipe"] },
	);
	for (const stream of [cli.stdout!, cli.stderr!]) {
		stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
	}
}

async function open(): Promise<void> {
	start();
	const link = /(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]+)/;
	await vi.waitFor(() => expect(output).toMatch(link), { timeout: 15_000 });
	[, origin, token] = link.exec(output) as unknown as [string, string, string];
}

/** Processes that have loaded the config and are still there */
async function running(): Promise<number[]> {
	const pids = await fs.readFile(file("pids.txt"), "utf8").catch(() => "");
	return pids
		.split("\n")
		.filter(Boolean)
		.map(Number)
		.filter((pid) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		});
}

const runningCount = (count: number): Promise<void> =>
	vi.waitFor(async () => expect(await running()).toHaveLength(count), {
		timeout: 10_000,
	});

const exitOf = (): Promise<readonly [number | null, string | null]> =>
	new Promise((done) =>
		cli.exitCode !== null || cli.signalCode !== null
			? done([cli.exitCode, cli.signalCode])
			: cli.once("exit", (code, signal) => done([code, signal])),
	);

async function rpc(
	method: string,
	...args: unknown[]
): Promise<Protocol.RpcResponse> {
	const response = await fetch(`${origin}/rpc`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ method, args }),
	});
	return (await response.json()) as Protocol.RpcResponse;
}

async function call<T>(method: string, ...args: unknown[]): Promise<T> {
	const response = await rpc(method, ...args);
	if (!response.ok) throw new Error(JSON.stringify(response.error));
	return response.result as T;
}

/** What the form does: reload, then ask until another instance answers */
async function reload(): Promise<void> {
	const { instance } = await call<{ instance: string }>("project.reload");
	await vi.waitFor(
		async () => {
			const status = await call<Protocol.ProjectStatus>("project.status");
			expect(status.instance).not.toBe(instance);
		},
		{ timeout: 10_000 },
	);
}

const names = async (): Promise<string[]> =>
	(await call<Protocol.PanelSchema[]>("meta.schemas"))
		.filter(({ source }) => source === "user")
		.map(({ name }) => name)
		.sort();

describe("datrix panel", () => {
	it("creates a schema, shows it at the same address and generates types", async () => {
		await open();
		const schema: Protocol.NewSchema = {
			name: "blogPost",
			fields: [
				{ name: "title", type: "string", required: true },
				{ name: "writer", type: "relation", kind: "belongsTo", model: "user" },
			],
			display: { label: "title" },
		};
		const { hash } = await call<Protocol.SchemaPreview>(
			"schema.preview",
			schema,
		);
		await call("schema.create", schema, hash);
		expect(await names()).toEqual(["user"]);
		await reload();
		expect(await names()).toEqual(["blogPost", "user"]);
		await runningCount(1);

		// Not migrated: that is a step of its own
		expect(
			await call<Protocol.MigrationStatus>("migrate.status"),
		).toMatchObject({ pending: true });
		const plan = await call<Protocol.MigrationPlanView>("migrate.plan");
		await call("migrate.apply", plan.id);
		await call("create", "blogPost", { title: "a" });

		expect(await call("project.types")).toMatchObject({ status: "choose" });
		await call("project.types", "types/generated.ts");
		expect(await fs.readFile(file("types/generated.ts"), "utf8")).toContain(
			"BlogPost",
		);
		expect(await call("project.types")).toMatchObject({ changed: false });

		await reload();
		expect(await call("count", "blogPost")).toBe(1);
		cli.kill("SIGTERM");
		expect(await exitOf()).toEqual([0, null]);
	}, 40_000);

	it("leaves the migration to the user after a reload, also with migration.auto", async () => {
		const config = CONFIG.replace(
			"schemas: [userSchema],",
			"schemas: [userSchema],\n\tmigration: { auto: true },",
		);
		await fs.writeFile(file("datrix.config.ts"), config);
		const status = () => call<Protocol.MigrationStatus>("migrate.status");
		await open();
		expect(await status()).toMatchObject({ pending: false });

		const schema: Protocol.NewSchema = {
			name: "tag",
			fields: [{ name: "title", type: "string" }],
		};
		const { hash } = await call<Protocol.SchemaPreview>(
			"schema.preview",
			schema,
		);
		await call("schema.create", schema, hash);
		await reload();
		expect(await names()).toEqual(["tag", "user"]);
		expect(await status()).toMatchObject({ pending: true });
		cli.kill("SIGTERM");
		expect(await exitOf()).toEqual([0, null]);

		// A normal start migrates as before
		await open();
		expect(await status()).toMatchObject({ pending: false });
		expect(await call("count", "tag")).toBe(0);
	}, 40_000);

	it("goes on with the old config when the new one fails", async () => {
		await open();
		await fs.writeFile(
			file("datrix.config.ts"),
			CONFIG.replace("[userSchema]", "[userSchema, missing]"),
		);
		const response = await rpc("project.reload");
		expect(response).toMatchObject({
			ok: false,
			error: { code: "PANEL_RELOAD_FAILED" },
		});
		expect(JSON.stringify(response)).toContain("missing");
		expect(await names()).toEqual(["user"]);

		// A config that ends the process says nothing about why
		await fs.writeFile(file("datrix.config.ts"), "process.exit(0);");
		expect(await rpc("project.reload")).toMatchObject({ ok: false });
		expect(await names()).toEqual(["user"]);

		await fs.writeFile(file("datrix.config.ts"), CONFIG);
		await reload();
		expect(await names()).toEqual(["user"]);
		cli.kill("SIGINT");
		expect(await exitOf()).toEqual([0, null]);
	}, 40_000);

	it("ends while the config is loaded again", async () => {
		await open();
		await fs.writeFile(
			file("datrix.config.ts"),
			`${CONFIG}\nawait new Promise((done) => setTimeout(done, 60_000));`,
		);
		const reloading = rpc("project.reload").catch(() => {});
		await runningCount(2);
		cli.kill("SIGINT");
		expect(await exitOf()).toEqual([0, null]);
		await reloading;
		expect(await running()).toEqual([]);
	}, 40_000);

	it("leaves no process behind when it is killed", async () => {
		await open();
		expect(await running()).toHaveLength(1);
		cli.kill("SIGKILL");
		await runningCount(0);
	}, 40_000);

	it("ends when the process of the panel is gone", async () => {
		await open();
		process.kill((await running())[0]!, "SIGKILL");
		expect(await exitOf()).toEqual([1, null]);
	}, 40_000);

	it("reports a config that does not load at the start", async () => {
		await fs.writeFile(file("datrix.config.ts"), "throw new Error('nope');");
		start();
		expect(await exitOf()).toEqual([1, null]);
		expect(output).toContain("Failed to load config");
		expect(output.match(/nope/g)).toHaveLength(1);
	}, 40_000);
});
