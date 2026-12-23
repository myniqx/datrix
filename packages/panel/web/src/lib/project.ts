/** Files of the project, and loading its config again */

import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { ProjectStatus } from "../../../src/shared/protocol";
import { callAction, ConnectionError } from "./client";
import { infoQuery, schemasQuery } from "./queries";

/** Another process answers after a reload, which drops this as well */
export const projectQuery = queryOptions({
	queryKey: ["project", "status"],
	queryFn: () => callAction("project.status"),
	staleTime: Infinity,
});

const POLL_INTERVAL = 250;
const RESTART_TIMEOUT = 30_000;

/** What `reloadConfig` needs, replaced in tests */
export interface ReloadCalls {
	readonly status: () => Promise<ProjectStatus>;
	readonly reload: () => Promise<unknown>;
	readonly wait: (milliseconds: number) => Promise<void>;
	readonly now: () => number;
}

const CALLS: ReloadCalls = {
	status: () => callAction("project.status"),
	reload: () => callAction("project.reload"),
	wait: (milliseconds) =>
		new Promise((resolve) => setTimeout(resolve, milliseconds)),
	now: () => Date.now(),
};

/**
 * Loads the config again and waits for the panel that uses it. Fails with the
 * error of the config, in which case the old panel goes on.
 */
export async function reloadConfig(calls = CALLS): Promise<void> {
	const { instance } = await calls.status();
	try {
		await calls.reload();
	} catch (error) {
		// The answer can get lost when the old panel ends
		if (!(error instanceof ConnectionError)) throw error;
	}
	const until = calls.now() + RESTART_TIMEOUT;
	for (;;) {
		try {
			if ((await calls.status()).instance !== instance) return;
		} catch (error) {
			if (!(error instanceof ConnectionError)) throw error;
		}
		if (calls.now() >= until) {
			throw new Error(
				`The panel did not come back within ${RESTART_TIMEOUT / 1000} seconds. The terminal it runs in shows why.`,
			);
		}
		await calls.wait(POLL_INTERVAL);
	}
}

/** Nothing that was loaded with the old config is used again */
export async function refreshAll(client: QueryClient): Promise<void> {
	await client.invalidateQueries({ refetchType: "none" });
	// Every page builds on these two
	await Promise.all([
		client.fetchQuery(infoQuery),
		client.fetchQuery(schemasQuery),
	]);
	void client.refetchQueries({ type: "active", stale: true });
}
