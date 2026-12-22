/** Text for values in tables and links */

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** Day in the time zone of the browser, as `<input type="date">` uses it */
export function formatDay(date: Date): string {
	return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Date and time in the time zone of the browser: 2026-01-31 14:05:09 */
export function formatDate(date: Date): string {
	if (Number.isNaN(date.getTime())) return "Invalid date";
	const time = [date.getHours(), date.getMinutes(), date.getSeconds()];
	return `${formatDay(date)} ${time.map((part) => pad(part)).join(":")}`;
}

const integer = new Intl.NumberFormat("en-US");

/** For counts. Values of records are shown without separators. */
export function formatCount(value: number): string {
	return integer.format(value);
}

/** Cuts text that is longer than a cell can show anyway */
export function truncate(text: string, length = 120): string {
	return text.length > length ? `${text.slice(0, length)}…` : text;
}

export function toJson(value: unknown, indent?: number): string {
	try {
		return JSON.stringify(value, null, indent) ?? String(value);
	} catch {
		return String(value);
	}
}
