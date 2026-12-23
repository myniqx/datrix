import { PanelError } from "./errors";

const reloading = (): PanelError =>
	new PanelError("The config is being loaded again", "PANEL_BUSY");

/**
 * Runs everything that looks at or changes the structure of the database one
 * after the other: a plan made during a migration would be wrong.
 */
export class Jobs {
	private last: Promise<unknown> = Promise.resolve();
	private changes = 0;
	private stopped = false;
	private paused = false;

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

	/**
	 * Refused while something is changing the structure. No change can start
	 * while `job` runs, nor after it succeeded: the panel is replaced then.
	 */
	async withoutChanges<T>(job: () => Promise<T>): Promise<T> {
		if (this.changing) {
			throw new PanelError(
				"The structure of the database is being changed. Try again when that is done.",
				"PANEL_BUSY",
			);
		}
		if (this.paused) throw reloading();
		this.paused = true;
		try {
			return await job();
		} catch (error) {
			this.paused = false;
			throw error;
		}
	}

	async change<T>(job: () => Promise<T>): Promise<T> {
		if (this.paused) throw reloading();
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
