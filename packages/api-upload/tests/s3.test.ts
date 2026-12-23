/**
 * S3StorageProvider against a stand-in for S3 that checks requests the way S3
 * does: it computes the signature again from what arrives.
 */

import { createHash, createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3StorageProvider } from "@datrix/api-upload";
import type { S3ProviderOptions, UploadFile } from "@datrix/core";

interface Request {
	readonly hostname: string;
	readonly path: string;
	readonly method: string;
	readonly headers: Record<string, string | number>;
	readonly body: Buffer;
}

const requests: Request[] = [];
let answer: { status: number; body?: string } | Error;

vi.mock("https", () => ({
	request: (
		options: Omit<Request, "body">,
		onResponse: (response: EventEmitter) => void,
	) => {
		const chunks: Uint8Array[] = [];
		return Object.assign(new EventEmitter(), {
			write: (chunk: Uint8Array) => chunks.push(chunk),
			end(this: EventEmitter) {
				requests.push({ ...options, body: Buffer.concat(chunks) });
				if (answer instanceof Error) {
					this.emit("error", answer);
					return;
				}
				const response = Object.assign(new EventEmitter(), {
					statusCode: answer.status,
					resume: () => undefined,
				});
				onResponse(response);
				if (answer.body) response.emit("data", Buffer.from(answer.body));
				response.emit("end");
			},
		});
	},
}));

const options: S3ProviderOptions = {
	bucket: "photos",
	region: "eu-central-1",
	accessKeyId: "AKID",
	secretAccessKey: "secret/key",
};

const sha256 = (data: string | Uint8Array) =>
	createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) =>
	createHmac("sha256", key).update(data).digest();

/** AWS Signature Version 4, from the headers of the request */
function expectSigned({ method, path, headers, body }: Request): void {
	const lower = Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
	);
	const [, key, day, region, names, signature] =
		/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
			String(lower["authorization"]),
		)!;
	expect(key).toBe(options.accessKeyId);
	expect(region).toBe(options.region);
	const date = String(lower["x-amz-date"]);
	expect(date).toMatch(new RegExp(`^${day}T\\d{6}Z$`));
	expect(lower["x-amz-content-sha256"]).toBe(sha256(body));

	// S3 requires these to be part of the signature
	const signed = names!.split(";");
	expect(signed).toEqual([...signed].sort());
	for (const name of Object.keys(lower)) {
		if (name === "host" || name.startsWith("x-amz-")) {
			expect(signed).toContain(name);
		}
	}

	const canonical = [
		method,
		path,
		"",
		...signed.map((name) => `${name}:${lower[name]}`),
		"",
		names,
		sha256(body),
	].join("\n");
	const scope = `${day}/${region}/s3/aws4_request`;
	const signingKey = [day!, region!, "s3", "aws4_request"].reduce<
		string | Buffer
	>(hmac, `AWS4${options.secretAccessKey}`);
	expect(signature).toBe(
		hmac(
			signingKey,
			["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n"),
		).toString("hex"),
	);
}

const file: UploadFile = {
	filename: "a.png",
	originalName: "../My Photo (1).png",
	mimetype: "image/png",
	size: 3,
	buffer: new Uint8Array([1, 2, 3]),
};

describe("S3StorageProvider", () => {
	beforeEach(() => {
		requests.length = 0;
		answer = { status: 200 };
	});
	afterEach(() => vi.useRealTimers());

	it("uploads under the prefix with a safe name", async () => {
		const result = await new S3StorageProvider(options).upload(file);
		expect(result).toMatchObject({ size: 3, mimetype: "image/png" });
		expect(result.key).toMatch(/^uploads\/[^/]+\.png$/);
		expect(result.key).not.toContain("..");

		const [request] = requests;
		expect(request).toMatchObject({
			method: "PUT",
			hostname: "photos.s3.eu-central-1.amazonaws.com",
			path: `/${result.key}`,
			headers: { "Content-Type": "image/png", "Content-Length": 3 },
		});
		expect([...request!.body]).toEqual([1, 2, 3]);
		expectSigned(request!);
	});

	it("gives two files with the same name different keys", async () => {
		const provider = new S3StorageProvider({ ...options, pathPrefix: "" });
		const [a, b] = [await provider.upload(file), await provider.upload(file)];
		expect(a.key).not.toBe(b.key);
		expect(a.key).not.toContain("/");
	});

	it("signs keys with characters that S3 encodes", async () => {
		await new S3StorageProvider(options).delete("a b/ş(1)!*'.png");
		expect(requests[0]).toMatchObject({
			method: "DELETE",
			path: "/a%20b/%C5%9F%281%29%21%2A%27.png",
		});
		expectSigned(requests[0]!);
	});

	it("uses the endpoint of another service and temporary credentials", async () => {
		const provider = new S3StorageProvider({
			...options,
			endpoint: "storage.example.com",
			forcePathStyle: true,
			sessionToken: "token",
		});
		expect(await provider.exists("a.png")).toBe(true);
		expect(requests[0]).toMatchObject({
			method: "HEAD",
			hostname: "storage.example.com",
			path: "/photos/a.png",
			headers: { "x-amz-security-token": "token" },
		});
		expectSigned(requests[0]!);
		expect(provider.getUrl("b c.png")).toBe(
			"https://storage.example.com/photos/b%20c.png",
		);
	});

	it("builds the address of a file in the bucket", () => {
		expect(new S3StorageProvider(options).getUrl("uploads/a.png")).toBe(
			"https://photos.s3.eu-central-1.amazonaws.com/uploads/a.png",
		);
	});

	it("reports what S3 answers", async () => {
		const provider = new S3StorageProvider(options);
		answer = { status: 403, body: "<Code>AccessDenied</Code>" };
		await expect(provider.upload(file)).rejects.toThrow(/403.*AccessDenied/);
		await expect(provider.delete("a.png")).rejects.toMatchObject({
			code: "UPLOAD_ERROR",
		});
		expect(await provider.exists("a.png")).toBe(false);
	});

	it("reports a connection that fails", async () => {
		answer = new Error("getaddrinfo ENOTFOUND");
		await expect(
			new S3StorageProvider(options).upload(file),
		).rejects.toMatchObject({ code: "UPLOAD_ERROR", cause: answer });
	});
});
