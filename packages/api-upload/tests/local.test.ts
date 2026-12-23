/**
 * LocalStorageProvider: keys come from the database and from requests, so none
 * of them may lead out of the upload folder.
 */

import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalStorageProvider } from "@datrix/api-upload";
import type { UploadFile } from "@datrix/core";

const file: UploadFile = {
	filename: "a.txt",
	originalName: "../../escape.txt",
	mimetype: "text/plain",
	size: 2,
	buffer: new Uint8Array([104, 105]),
};

describe("LocalStorageProvider", () => {
	let root: string;
	let uploads: string;
	let provider: LocalStorageProvider;

	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(tmpdir(), "datrix-local-"));
		uploads = path.join(root, "uploads");
		await fs.writeFile(path.join(root, "secret.txt"), "secret");
		// A folder with the same start in its name is another folder
		await fs.mkdir(path.join(root, "uploads-old"));
		await fs.writeFile(path.join(root, "uploads-old", "a.txt"), "old");
		provider = new LocalStorageProvider({
			basePath: uploads,
			baseUrl: "https://example.com/files/",
		});
	});
	afterEach(() => fs.rm(root, { recursive: true, force: true }));

	it("writes, finds and deletes a file inside of its folder", async () => {
		const { key } = await provider.upload(file);
		expect(await fs.readdir(uploads)).toEqual([key]);
		expect(await fs.readFile(path.join(uploads, key), "utf-8")).toBe("hi");
		expect(await provider.exists(key)).toBe(true);
		expect(provider.getUrl(key)).toBe(`https://example.com/files/${key}`);

		await provider.delete(key);
		expect(await provider.exists(key)).toBe(false);
		// Deleting what is gone already is no error
		await provider.delete(key);
	});

	it.each([
		"../secret.txt",
		"a/../../secret.txt",
		"..\\secret.txt",
		"../uploads-old/a.txt",
		"/etc/passwd",
		"C:\\secret.txt",
		"",
		".",
	])("refuses the key %j", async (key) => {
		await fs.mkdir(uploads);
		await expect(provider.delete(key)).rejects.toMatchObject({
			code: "UPLOAD_ERROR",
			message: `Invalid storage key: ${key}`,
		});
		expect(await provider.exists(key)).toBe(false);
		if (key !== ".") expect(() => provider.getUrl(key)).toThrow(/Invalid/);
		expect(await fs.readFile(path.join(root, "secret.txt"), "utf-8")).toBe(
			"secret",
		);
	});

	it("reports what the file system answers", async () => {
		const strict = new LocalStorageProvider({
			basePath: uploads,
			baseUrl: "",
			ensureDirectory: false,
		});
		await expect(strict.upload(file)).rejects.toMatchObject({
			code: "UPLOAD_ERROR",
			cause: { code: "ENOENT" },
		});
		await fs.mkdir(path.join(uploads, "folder"), { recursive: true });
		await expect(strict.delete("folder")).rejects.toMatchObject({
			code: "UPLOAD_ERROR",
		});
	});
});
