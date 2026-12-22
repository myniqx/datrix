/**
 * Addresses of uploaded files. Media records store only a storage key; the
 * storage provider of the upload plugin turns it into a URL.
 */

import type { Datrix, IUpload, SchemaDefinition } from "@datrix/core";

type PlainObject = Record<string, unknown>;

function findUpload(datrix: Datrix): IUpload | undefined {
	for (const plugin of datrix.getPlugins()) {
		const { upload } = plugin as { upload?: Partial<IUpload> };
		if (
			typeof upload?.getModelName === "function" &&
			typeof upload.getUrl === "function"
		) {
			return upload as IUpload;
		}
	}
	return undefined;
}

export class MediaFiles {
	private readonly upload: IUpload | undefined;
	private readonly model: string | undefined;

	constructor(datrix: Datrix) {
		this.upload = findUpload(datrix);
		this.model = this.upload?.getModelName();
	}

	isMedia(schema: SchemaDefinition): boolean {
		return schema.name === this.model;
	}

	/** Where the browser loads the files from, null when it is not absolute */
	origin(): string | null {
		const url = this.url("file");
		if (url === undefined || !URL.canParse(url)) return null;
		const { origin, protocol } = new URL(url);
		return protocol === "http:" || protocol === "https:" ? origin : null;
	}

	/**
	 * Adds `url` to a media record and to its variants. Media is read-only in the
	 * panel, so the additions cannot be written back.
	 */
	addUrls(record: PlainObject): PlainObject {
		const { variants } = record;
		return {
			...this.withUrl(record),
			...(isObject(variants) && {
				variants: Object.fromEntries(
					Object.entries(variants).map(([name, variant]) => [
						name,
						isObject(variant) ? this.withUrl(variant) : variant,
					]),
				),
			}),
		};
	}

	private withUrl(value: PlainObject): PlainObject {
		const { key } = value;
		const url = typeof key === "string" ? this.url(key) : undefined;
		return url === undefined ? value : { ...value, url };
	}

	private url(key: string): string | undefined {
		try {
			return this.upload?.getUrl(key);
		} catch {
			// The provider refuses the key; the record is still worth showing
			return undefined;
		}
	}
}

function isObject(value: unknown): value is PlainObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
