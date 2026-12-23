/**
 * `allowedTypes` and `maxSize` of file fields, for every way to link a file.
 * Runs against the database selected with `ADAPTER` / `ID_TYPE`.
 */

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { ApiPlugin } from "@datrix/api";
import { LocalStorageProvider, Upload } from "@datrix/api-upload";
import { defineConfig, defineSchema } from "@datrix/core";
import type { Datrix, DatrixId } from "@datrix/core";
import fs from "node:fs/promises";
import path from "node:path";
import {
	getMissingId,
	getTestEnv,
	getTmpDir,
} from "../../core/tests/end-to-end/setup";
import { isMimeTypeAllowed } from "../src/file-limits";

const post = defineSchema({
	name: "post",
	fields: {
		title: { type: "string", required: true },
		cover: { type: "file", allowedTypes: ["image/*"], maxSize: 1000 },
		attachment: { type: "file" },
		gallery: {
			type: "file",
			multiple: true,
			allowedTypes: ["image/png", "application/pdf"],
		},
		author: { type: "relation", kind: "belongsTo", model: "author" },
	},
} as const);

const author = defineSchema({
	name: "author",
	fields: {
		name: { type: "string", required: true },
		photo: { type: "file", maxSize: 1000 },
		posts: { type: "relation", kind: "hasMany", model: "post" },
	},
} as const);

describe("limits of file fields", () => {
	const tmpDir = getTmpDir("file_limits");
	let datrix: Datrix;
	const files: Record<string, DatrixId> = {};

	beforeAll(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
		await fs.mkdir(tmpDir, { recursive: true });
		const { adapter, idType } = await getTestEnv(tmpDir);
		const upload = new Upload({
			provider: new LocalStorageProvider({
				basePath: path.join(tmpDir, "uploads"),
				baseUrl: "http://localhost/uploads",
			}),
		});
		datrix = await defineConfig(() => ({
			adapter,
			idType,
			schemas: [post, author],
			plugins: [new ApiPlugin({ upload })],
		}))();
		// Files and posts refer to each other
		await (await datrix.beginMigrate()).apply();
		for (const [name, mimeType, size] of [
			["png", "image/png", 1000],
			["large", "image/png", 1001],
			["pdf", "application/pdf", 10],
			["text", "text/plain", 10],
		] as const) {
			const file = await datrix.raw.create("media", {
				filename: name,
				originalName: name,
				key: name,
				mimeType,
				size,
			} as never);
			files[name] = file.id;
		}
	});

	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await datrix.shutdown();
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	const file = (name: string) => files[name]!;
	const create = (data: object) =>
		datrix.create("post", { title: "t", ...data } as never);
	const refused = (field: string, reason: RegExp) => ({
		code: "VALIDATION_FAILED",
		message: expect.stringMatching(reason),
		errors: [expect.objectContaining({ field })],
	});

	it.each<[string, (id: DatrixId) => object]>([
		["an id", (id) => ({ cover: id })],
		["a list", (id) => ({ cover: { connect: [id] } })],
		["connect", (id) => ({ cover: { connect: id } })],
		["set", (id) => ({ cover: { set: id } })],
		["the foreign key", (id) => ({ coverId: id })],
	])("checks a single file given as %s", async (_title, link) => {
		const before = await datrix.count("post");
		await expect(create(link(file("pdf")))).rejects.toMatchObject(
			refused("cover", /'cover'.*application\/pdf, allowed: image\/\*/),
		);
		await expect(create(link(file("large")))).rejects.toMatchObject(
			refused("cover", /'cover'.*1001 bytes, at most 1000/),
		);
		expect(await datrix.count("post")).toBe(before);
		const { id } = await create(link(file("png")));
		await expect(
			datrix.update("post", id, link(file("pdf")) as never),
		).rejects.toMatchObject(refused("cover", /application\/pdf/));
		await datrix.update("post", id, link(file("png")) as never);
	});

	it.each<[string, (ids: DatrixId[]) => object]>([
		["ids", (ids) => ({ gallery: ids })],
		["objects", (ids) => ({ gallery: ids.map((id) => ({ id })) })],
		["connect", (ids) => ({ gallery: { connect: ids } })],
		["set", (ids) => ({ gallery: { set: ids } })],
	])("checks several files given as %s", async (_title, link) => {
		const bad = link([file("png"), file("text"), file("pdf")]);
		await expect(create(bad)).rejects.toMatchObject(
			refused("gallery", /text\/plain, allowed: image\/png, application\/pdf/),
		);
		const { id } = await create(link([file("png"), file("pdf")]));
		await expect(datrix.update("post", id, bad as never)).rejects.toMatchObject(
			refused("gallery", /text\/plain/),
		);
	});

	it("reports every field", async () => {
		await expect(
			create({ cover: file("pdf"), gallery: [file("text")] }),
		).rejects.toMatchObject({
			errors: [{ field: "cover" }, { field: "gallery" }],
		});
	});

	it("checks other write methods", async () => {
		const bad = { title: "t", cover: file("pdf") };
		await expect(
			datrix.createMany("post", [bad, bad] as never),
		).rejects.toMatchObject(refused("cover", /application\/pdf/));
		await expect(
			datrix.updateMany("post", {}, { cover: file("pdf") } as never),
		).rejects.toMatchObject(refused("cover", /application\/pdf/));
	});

	it("checks nested records", async () => {
		await expect(
			create({ author: { create: { name: "a", photo: file("large") } } }),
		).rejects.toMatchObject(refused("author.photo", /'author\.photo'/));
		await expect(
			datrix.create("author", {
				name: "a",
				posts: { create: [{ title: "x", gallery: [file("text")] }] },
			} as never),
		).rejects.toMatchObject(refused("posts.gallery", /text\/plain/));
		const { id } = await datrix.create("author", {
			name: "a",
			posts: { create: [{ title: "x", cover: file("png") }] },
		} as never);
		await expect(
			datrix.update("author", id, {
				posts: {
					update: [{ where: { title: "x" }, data: { cover: file("pdf") } }],
				},
			} as never),
		).rejects.toMatchObject(refused("posts.cover", /application\/pdf/));
	});

	it("checks a file record created along with its owner", async () => {
		const data = { filename: "f", originalName: "f", key: "f", size: 1 };
		await expect(
			create({ cover: { create: { ...data, mimeType: "text/plain" } } }),
		).rejects.toMatchObject(refused("cover", /text\/plain/));
		await create({ cover: { create: { ...data, mimeType: "image/gif" } } });
	});

	it("reads all files in one query, and only if needed", async () => {
		const find = vi.spyOn(datrix.raw, "findMany");
		await create({ attachment: file("text") });
		const { id } = await create({ title: "x" });
		await datrix.update("post", id, { title: "y" } as never);
		await datrix.update("post", id, { cover: null } as never);
		await datrix.findMany("post");
		await datrix.delete("post", id);
		expect(find).not.toHaveBeenCalled();
		await create({
			cover: file("png"),
			gallery: [file("pdf")],
			author: { create: { name: "a", photo: file("text") } },
		});
		expect(find).toHaveBeenCalledTimes(1);
	});

	it("works in a transaction", async () => {
		await expect(
			datrix.transaction(async (tx) => {
				await tx.create("post", { title: "ok", cover: file("png") } as never);
				await tx.create("post", { title: "no", cover: file("pdf") } as never);
			}),
		).rejects.toMatchObject(refused("cover", /application\/pdf/));
		expect(await datrix.count("post", { title: "ok" } as never)).toBe(0);
	});

	it("leaves a missing file to the database", async () => {
		await expect(create({ cover: getMissingId() })).rejects.toThrow(
			/foreign key/i,
		);
	});
});

it.each<[string, string[], boolean]>([
	["image/png", ["image/*"], true],
	["image/png", ["image/jpeg", "image/png"], true],
	["image/png", ["*/*"], true],
	["image/png", ["*"], true],
	["imagex/png", ["image/*"], false],
	["image/png", ["image/jpeg"], false],
])("%s with %j: %s", (type, allowed, expected) => {
	expect(isMimeTypeAllowed(type, allowed)).toBe(expected);
});
