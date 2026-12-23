import { PanelError } from "./errors";

/**
 * Runs everything that looks at or changes the structure of the database one
 * after the other: a plan made during a migration would be wrong.
 */
export class Jobs {
	private last: Promise<unknown> = Promise.resolve();
	private changes = 0;
	private stopped = false;

	/** Something is changing the structure, or waiting to do so */
	get changing(): boolean {
		return this.changes > 0;
	}

	read<T>(job: () => Promise<T>): Promise<T> {
		const result = this.last.then(() => {
			if (this.stopped) {
				throw new PanelError("The panel is stopping", "PANEL_BUSY");
			}
			return job();
		});
		this.last = result.catch(() => {});
		return result;
	}

	async change<T>(job: () => Promise<T>): Promise<T> {
		this.changes++;
		try {
			return await this.read(job);
		} finally {
			this.changes--;
		}
	}

	/** Finishes the running job and starts no other */
	async stop(): Promise<void> {
		this.stopped = true;
		await this.last;
	}
}
