/**
 * Panel Command Tests: resolving `@datrix/panel` from the project, options and
 * the lifetime of the server.
 */

import fs from "node:fs/promises";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import type { Datrix } from "@datrix/core";
import type * as Panel from "@datrix/panel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getInstallCommand,
	loadPanel,
	panelCommand,
	parsePort,
} from "../src/commands/panel";
import { CLIError } from "../src/types";

let root: string;

beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "datrix-panel-cli-"));
	vi.spyOn(process, "cwd").mockReturnValue(root);
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await fs.rm(root, { recursive: true, force: true });
});

async function installPanel(directory: string): Promise<void> {
	const target = path.join(directory, "node_modules/@datrix/panel");
	await fs.mkdir(target, { recursive: true });
	await fs.writeFile(
		path.join(target, "package.json"),
		JSON.stringify({ name: "@datrix/panel", main: "index.js" }),
	);
	await fs.writeFile(
		path.join(target, "index.js"),
		"exports.startPanel = () => 'started';",
	);
}

describe("loadPanel", () => {
	it("loads the package of the project", async () => {
		await installPanel(root);
		expect((await loadPanel()).startPanel).toBeTypeOf("function");
	});

	it("looks next to the config file first", async () => {
		const app = path.join(root, "apps/shop");
		await installPanel(app);
		const panel = await loadPanel("apps/shop/datrix.config.ts");
		expect(panel.startPanel).toBeTypeOf("function");
	});

	it("prints the install command when it is missing", async () => {
		// `pnpm vitest` puts the packages of this repository on NODE_PATH
		vi.stubEnv("NODE_PATH", "");
		const { _initPaths } = Module as unknown as { _initPaths(): void };
		_initPaths();
		await fs.writeFile(path.join(root, "pnpm-lock.yaml"), "");
		const error = await loadPanel().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CLIError);
		expect((error as CLIError).message).toContain("pnpm add -D @datrix/panel");
	});
});

describe("getInstallCommand", () => {
	it("finds the lock file of a parent directory", async () => {
		const nested = path.join(root, "a/b");
		await fs.mkdir(nested, { recursive: true });
		await fs.writeFile(path.join(root, "yarn.lock"), "");
		expect(getInstallCommand(nested)).toBe("yarn add -D @datrix/panel");
	});
});

describe("parsePort", () => {
	it("accepts port numbers only", () => {
		expect(parsePort("4680")).toBe(4680);
		expect(parsePort("0")).toBe(0);
		for (const value of ["", "abc", "-1", "65536", "80.5", "1e3"]) {
			expect(() => parsePort(value)).toThrow(CLIError);
		}
	});
});

describe("panelCommand", () => {
	it("runs until the process is stopped, then closes the server", async () => {
		const close = vi.fn().mockResolvedValue(undefined);
		const startPanel = vi.fn().mockResolvedValue({
			url: "http://127.0.0.1:1/#token=t",
			info: { adapter: "json", host: null, database: "./data" },
			close,
		});
		const datrix = {} as Datrix;
		const before = process.listenerCount("SIGINT");

		let done = false;
		const running = panelCommand(
			{ startPanel } as unknown as typeof Panel,
			datrix,
			{ port: 1, open: false },
		).then(() => (done = true));
		await vi.waitFor(() =>
			expect(process.listenerCount("SIGINT")).toBe(before + 1),
		);
		expect(startPanel).toHaveBeenCalledWith(datrix, {
			port: 1,
			convertIds: expect.any(Function),
		});
		expect(done).toBe(false);
		expect(close).not.toHaveBeenCalled();

		process.emit("SIGINT");
		await running;
		expect(close).toHaveBeenCalledOnce();
		expect(process.listenerCount("SIGINT")).toBe(before);
	});
});
