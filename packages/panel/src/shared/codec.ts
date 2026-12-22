/**
 * Codec for RPC payloads, used by the server and the browser client.
 *
 * JSON loses `Date`, `RegExp`, `undefined`, `bigint` and non-finite numbers.
 * They are sent as `{ "$datrix": <kind>, ... }`. User data with a key that
 * looks like the tag (`$datrix`, `$$datrix`, ...) gets one more `$` on that key,
 * which decoding removes again, so a decoded value is never mistaken for a tag.
 */

const TAG = "$datrix";
const TAG_LIKE = /^\$+datrix$/;

type JsonObject = Record<string, unknown>;

/** Plain assignment would call the `__proto__` setter */
function setKey(target: JsonObject, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		configurable: true,
		writable: true,
	});
}

function toWire(value: unknown): unknown {
	switch (typeof value) {
		case "undefined":
			return { [TAG]: "undefined" };
		case "bigint":
			return { [TAG]: "bigint", value: value.toString() };
		case "number":
			return Number.isFinite(value) && !Object.is(value, -0)
				? value
				: { [TAG]: "number", value: Object.is(value, -0) ? "-0" : `${value}` };
		case "function":
		case "symbol":
			throw new TypeError(`Cannot encode a ${typeof value}`);
		case "object":
			break;
		default:
			return value;
	}

	if (value === null) return null;
	if (value instanceof Date) {
		const time = value.getTime();
		return {
			[TAG]: "date",
			value: Number.isNaN(time) ? null : value.toISOString(),
		};
	}
	if (value instanceof RegExp) {
		return { [TAG]: "regexp", source: value.source, flags: value.flags };
	}
	if (Array.isArray(value)) {
		// Array.from also visits the holes of a sparse array
		return Array.from(value, toWire);
	}
	if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
		return toWire((value as { toJSON(): unknown }).toJSON());
	}

	const result: JsonObject = {};
	for (const [key, item] of Object.entries(value)) {
		setKey(result, TAG_LIKE.test(key) ? `$${key}` : key, toWire(item));
	}
	return result;
}

function fromTag(tagged: JsonObject): unknown {
	const { value } = tagged;
	switch (tagged[TAG]) {
		case "undefined":
			return undefined;
		case "bigint":
			if (typeof value === "string") return BigInt(value);
			break;
		case "number":
			if (typeof value === "string") return Number(value);
			break;
		case "date":
			if (value === null) return new Date(NaN);
			if (typeof value === "string") return new Date(value);
			break;
		case "regexp": {
			const { source, flags } = tagged;
			if (typeof source === "string" && typeof flags === "string") {
				return new RegExp(source, flags);
			}
			break;
		}
	}
	throw new TypeError(`Invalid ${TAG} value`);
}

function fromWire(value: unknown): unknown {
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) return value.map(fromWire);
	if (Object.hasOwn(value, TAG)) return fromTag(value as JsonObject);

	const result: JsonObject = {};
	for (const [key, item] of Object.entries(value)) {
		setKey(result, TAG_LIKE.test(key) ? key.slice(1) : key, fromWire(item));
	}
	return result;
}

/**
 * Serialize a value. Throws a TypeError for functions and symbols.
 */
export function encode(value: unknown): string {
	return JSON.stringify(toWire(value));
}

/**
 * Restore a value written by `encode`. Throws on malformed input.
 */
export function decode(text: string): unknown {
	return fromWire(JSON.parse(text));
}
