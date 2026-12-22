/** localStorage that does not throw when the browser blocks it */

const PREFIX = "datrix-panel.";

export function readStorage(key: string): string | null {
	try {
		return localStorage.getItem(PREFIX + key);
	} catch {
		return null;
	}
}

export function writeStorage(key: string, value: string): void {
	try {
		localStorage.setItem(PREFIX + key, value);
	} catch {
		// Not remembered
	}
}

export function removeStorage(key: string): void {
	try {
		localStorage.removeItem(PREFIX + key);
	} catch {
		// Nothing was stored either
	}
}
