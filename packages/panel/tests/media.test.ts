import type { Datrix, SchemaDefinition } from "@datrix/core";
import { describe, expect, it } from "vitest";
import { MediaFiles } from "../src/media";

function files(getUrl: (key: string) => string): MediaFiles {
	const upload = { getModelName: () => "media", getUrl };
	return new MediaFiles({
		getPlugins: () => [{}, { upload }],
	} as unknown as Datrix);
}

describe("media files", () => {
	it("adds the address to a record and its variants", () => {
		const media = files((key) => `https://cdn.example/${key}`);
		expect(
			media.addUrls({
				id: 1,
				key: "a.png",
				variants: { small: { key: "s.png", width: 10 }, broken: null },
			}),
		).toEqual({
			id: 1,
			key: "a.png",
			url: "https://cdn.example/a.png",
			variants: {
				small: { key: "s.png", width: 10, url: "https://cdn.example/s.png" },
				broken: null,
			},
		});
		expect(media.addUrls({ id: 1 })).toEqual({ id: 1 });
	});

	it("leaves the address out when the provider refuses the key", () => {
		const media = files(() => {
			throw new Error("Invalid storage key");
		});
		expect(media.addUrls({ key: "../a" })).toEqual({ key: "../a" });
		expect(media.origin()).toBeNull();
	});

	it("knows the origin of absolute http addresses only", () => {
		const origin = (base: string) => files((key) => base + key).origin();
		expect(origin("https://cdn.example:8443/x/")).toBe(
			"https://cdn.example:8443",
		);
		expect(origin("/uploads/")).toBeNull();
		expect(origin("javascript:")).toBeNull();
	});

	it("does nothing without an upload plugin", () => {
		const media = new MediaFiles({
			getPlugins: () => [],
		} as unknown as Datrix);
		expect(media.origin()).toBeNull();
		expect(media.isMedia({ name: "media" } as SchemaDefinition)).toBe(false);
	});
});
