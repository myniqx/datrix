/**
 * Access token of the running panel. It arrives in the URL fragment, is
 * removed from the address bar and kept in localStorage, so that records can
 * be opened in new tabs. It stops working when the panel is restarted.
 */

import { readStorage, writeStorage } from "./storage";

const KEY = "token";
let token = readStorage(KEY);

function takeFromFragment(): boolean {
	const given = new URLSearchParams(location.hash.slice(1)).get("token");
	if (!given) return false;
	token = given;
	writeStorage(KEY, given);
	history.replaceState(null, "", location.pathname + location.search);
	return true;
}

/** Call once, before the router reads the location */
export function initToken(): void {
	takeFromFragment();
	// A new link opened in this tab changes only the fragment
	window.addEventListener("hashchange", () => {
		if (takeFromFragment()) location.reload();
	});
}

export function getToken(): string {
	return token ?? "";
}
