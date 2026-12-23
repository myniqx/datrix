#!/usr/bin/env node

/**
 * Clean-install smoke test, run by `pnpm smoke` after `pnpm build`.
 *
 * Packs every package, installs the tarballs with npm into an empty project
 * outside the repo and uses the real `datrix` binary there. Finds what the
 * workspace hides: missing dependencies, files left out of the package, wrong
 * entry points. Needs the npm registry.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
const COMMAND_TIMEOUT = 60_000;
const INSTALL_TIMEOUT = 300_000;

const CONFIG = `import { JsonAdapter } from "@datrix/adapter-json";
import { defineConfig, defineSchema } from "@datrix/core";

const author = defineSchema({
	name: "author",
	fields: { name: { type: "string", required: true } },
} as const);

const post = defineSchema({
	name: "post",
	fields: {
		title: { type: "string", required: true },
		author: { type: "relation", kind: "belongsTo", model: "author" },
	},
} as const);

export default defineConfig(() => ({
	adapter: new JsonAdapter({ root: "./data" }),
	schemas: [author, post],
}));
`;

/** Settings of the outer pnpm run, and paths into the repo, must not leak in */
const env = Object.fromEntries(
	Object.entries(process.env).filter(
		([name]) =>
			!/^(npm_|pnpm_|NODE_PATH$|NODE_OPTIONS$|INIT_CWD$)/.test(name) ||
			/^npm_config_(registry|userconfig)$/.test(name),
	),
);
env.NO_COLOR = "1";

const run = promisify(execFile);

/** Runs a command and returns its output; a failure includes the output */
async function exec(command, args, cwd, timeout = COMMAND_TIMEOUT) {
	try {
		const { stdout, stderr } = await run(command, args, {
			cwd,
			env,
			timeout,
			shell: WINDOWS,
			maxBuffer: 64 * 1024 * 1024,
		});
		return stdout + stderr;
	} catch (error) {
		throw new Error(
			`\`${path.basename(command)} ${args.join(" ")}\` failed (${error.signal ?? `exit code ${error.code}`})\n${error.stdout ?? ""}${error.stderr ?? ""}`,
		);
	}
}

function check(condition, message) {
	if (!condition) throw new Error(message);
}

async function exists(file) {
	return fs.access(file).then(
		() => true,
		() => false,
	);
}

async function step(name, action) {
	const start = Date.now();
	const result = await action();
	console.log(`✓ ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
	return result;
}

async function readPackages() {
	const root = path.join(REPO, "packages");
	const packages = [];
	for (const name of await fs.readdir(root)) {
		const directory = path.join(root, name);
		const file = path.join(directory, "package.json");
		if (!(await exists(file))) continue;
		const manifest = JSON.parse(await fs.readFile(file, "utf8"));
		if (manifest.private) continue;
		check(
			await exists(path.join(directory, "dist")),
			`${manifest.name} is not built. Run \`pnpm build\` first.`,
		);
		packages.push({ name: manifest.name, directory });
	}
	return packages;
}

async function pack(packages, target) {
	for (const { directory } of packages) {
		await exec("pnpm", ["pack", "--pack-destination", target], directory);
	}
	const tarballs = (await fs.readdir(target)).filter((file) =>
		file.endsWith(".tgz"),
	);
	check(
		tarballs.length === packages.length,
		`Expected ${packages.length} tarballs, got: ${tarballs.join(", ")}`,
	);
	return tarballs.map((file) => path.join(target, file));
}

async function install(project, tarballs) {
	await exec(
		"npm",
		["install", "--no-audit", "--no-fund", ...tarballs],
		project,
		INSTALL_TIMEOUT,
	);
	// A copy from the registry would hide problems of the tarballs
	const lock = JSON.parse(
		await fs.readFile(path.join(project, "package-lock.json"), "utf8"),
	);
	const foreign = Object.entries(lock.packages)
		.filter(
			([location, { resolved }]) =>
				/node_modules\/@datrix\/[^/]+$/.test(location) &&
				!resolved?.startsWith("file:"),
		)
		.map(([location]) => location);
	check(
		foreign.length === 0,
		`Not installed from a tarball: ${foreign.join(", ")}`,
	);
}

/** Paths in `main`, `types`, `exports`, `bin` and the like */
function entryFiles(value) {
	if (typeof value === "string") return [value];
	return Object.values(value ?? {}).flatMap(entryFiles);
}

/** Every file package.json points to has to be in the package */
async function checkEntryFiles(project, packages) {
	const missing = [];
	for (const { name } of packages) {
		const directory = path.join(project, "node_modules", name);
		const { main, module, types, exports, bin } = JSON.parse(
			await fs.readFile(path.join(directory, "package.json"), "utf8"),
		);
		const files = new Set(
			entryFiles([main, module, types, exports, bin]).map((file) =>
				path.normalize(file),
			),
		);
		for (const file of files) {
			if (!(await exists(path.join(directory, file)))) {
				missing.push(`${name}: ${file}`);
			}
		}
	}
	check(
		missing.length === 0,
		`package.json points to missing files:\n${missing.join("\n")}`,
	);
}

/** Loads the entry points of every package. The CLI's entry is its binary. */
async function loadEntries(project, packages) {
	const names = packages
		.map(({ name }) => name)
		.filter((name) => name !== "@datrix/cli");
	await fs.writeFile(
		path.join(project, "load.cjs"),
		names.map((name) => `require("${name}");\n`).join(""),
	);
	await fs.writeFile(
		path.join(project, "load.mjs"),
		names.map((name) => `import "${name}";\n`).join(""),
	);
	await exec(process.execPath, ["load.cjs"], project);
	await exec(process.execPath, ["load.mjs"], project);
}

/** Starts the panel, sends requests to it and stops it */
async function checkPanel(project, bin) {
	const child = spawn(bin, ["panel", "--no-open", "--port", "0"], {
		cwd: project,
		env,
		shell: WINDOWS,
	});
	let output = "";
	const closed = new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code, signal) => resolve({ code, signal }));
	});
	const timer = setTimeout(() => child.kill("SIGKILL"), COMMAND_TIMEOUT);

	try {
		const link = new Promise((resolve) => {
			const onData = (chunk) => {
				output += chunk;
				const match = /(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]+)[^\w-]/.exec(
					output,
				);
				if (match) resolve({ origin: match[1], token: match[2] });
			};
			child.stdout.on("data", onData);
			child.stderr.on("data", onData);
		});
		const started = await Promise.race([link, closed]);
		check(started.origin, "The panel did not start");
		const { origin, token } = started;

		const page = await fetch(`${origin}/`);
		const html = await page.text();
		check(page.status === 200, `GET / answered ${page.status}`);
		const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
		check(script, "The page of the panel has no script");
		const asset = await fetch(origin + script);
		await asset.arrayBuffer();
		check(asset.status === 200, `GET ${script} answered ${asset.status}`);

		const rpc = await fetch(`${origin}/rpc`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ method: "meta.schemas", args: [] }),
		});
		const answer = await rpc.text();
		check(
			rpc.status === 200 && answer.includes('"post"'),
			`meta.schemas answered ${rpc.status}: ${answer.slice(0, 500)}`,
		);

		child.kill("SIGTERM");
		const { code, signal } = await closed;
		// Windows has no signals to handle, the process just ends
		check(
			code === 0 || WINDOWS,
			`The panel did not stop cleanly (${signal ?? `exit code ${code}`})`,
		);
	} catch (error) {
		throw new Error(`${error.message}\n${output}`, { cause: error });
	} finally {
		clearTimeout(timer);
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
		}
	}
}

async function main(root) {
	const project = path.join(root, "project");
	const tarballDirectory = path.join(root, "tarballs");
	await fs.mkdir(project);
	await fs.mkdir(tarballDirectory);
	await fs.writeFile(
		path.join(project, "package.json"),
		JSON.stringify({ name: "smoke", version: "1.0.0", private: true }),
	);
	await fs.writeFile(path.join(project, "datrix.config.ts"), CONFIG);

	const packages = await readPackages();
	const tarballs = await step(`pack ${packages.length} packages`, () =>
		pack(packages, tarballDirectory),
	);
	await step("npm install", () => install(project, tarballs));
	await step("entry files", () => checkEntryFiles(project, packages));
	await step("load every package", () => loadEntries(project, packages));

	const bin = path.join(
		project,
		"node_modules/.bin",
		WINDOWS ? "datrix.cmd" : "datrix",
	);
	const datrix = (...args) => exec(bin, args, project);
	const table = path.join(project, "data/posts.json");

	await step("datrix migrate --dry-run", async () => {
		const output = await datrix("migrate", "--dry-run");
		check(/\+ post\b/.test(output), `The plan has no post table:\n${output}`);
		check(!(await exists(table)), "--dry-run created a table");
	});
	await step("datrix migrate", async () => {
		const output = await datrix("migrate", "--yes");
		check(await exists(table), `The posts table is missing:\n${output}`);
	});
	await step("datrix doctor", () => datrix("doctor"));
	await step("datrix generate types", async () => {
		await datrix("generate", "types");
		const types = await fs.readFile(
			path.join(project, "types/generated.ts"),
			"utf8",
		);
		check(/\bPost\b/.test(types), "The generated types have no Post");
	});
	await step("datrix panel", () => checkPanel(project, bin));
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "datrix-smoke-"));
const cleanUp = () =>
	fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
]) {
	process.once(signal, () => void cleanUp().finally(() => process.exit(code)));
}

try {
	await main(root);
	console.log("\nClean install works.");
} catch (error) {
	console.error(`\n✗ ${error instanceof Error ? error.message : error}`);
	process.exitCode = 1;
} finally {
	await cleanUp();
}
