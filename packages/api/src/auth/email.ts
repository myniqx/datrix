/**
 * Emails of accounts
 *
 * Authentication records store the email in lower case. Records of older
 * versions keep the spelling of the registration, so lookups fall back to a
 * search that ignores case.
 */

import type { AuthenticatedUser, Datrix } from "@datrix/core";

/** The longest valid address has 254 characters */
const MAX_SEARCHED_LENGTH = 320;
/** From this many emails on, reading all of them is faster than searching */
const READ_ALL_FROM = 10;
const PAGE_SIZE = 5000;

/** Does not depend on the locale: "I" always becomes "i" */
export function normalizeEmail(email: string): string {
	return email.toLowerCase();
}

/** Finds the authentication records of emails, in any spelling */
export class AccountFinder {
	constructor(
		private readonly datrix: Datrix,
		private readonly authSchemaName: string,
	) {}

	/**
	 * The account someone means who types this email
	 *
	 * The exact spelling wins, then lower case. Any other spelling only counts
	 * when a single account has it.
	 *
	 * `searched` tells whether the slower `search` was needed.
	 */
	async find(email: string): Promise<{
		readonly account: AuthenticatedUser | undefined;
		readonly searched: boolean;
	}> {
		const indexed = await this.lookUp(email);
		if (indexed.length > 0) {
			return { account: pick(indexed, email), searched: false };
		}
		return { account: pick(await this.search(email), email), searched: true };
	}

	/** All accounts with this email, whatever their case */
	async findAll(email: string): Promise<AuthenticatedUser[]> {
		const indexed = await this.lookUp(email);
		return indexed.length > 0 ? indexed : this.search(email);
	}

	/** Which of these emails have an account, in lower case */
	async findTaken(emails: readonly string[]): Promise<Set<string>> {
		const wanted = new Set(emails.map(normalizeEmail));
		const taken = new Set<string>();

		if (wanted.size < READ_ALL_FROM) {
			for (const email of new Set(emails)) {
				if ((await this.findAll(email)).length > 0) {
					taken.add(normalizeEmail(email));
				}
			}
			return taken;
		}

		let last: AuthenticatedUser | undefined;
		do {
			const page: AuthenticatedUser[] =
				await this.datrix.raw.findMany<AuthenticatedUser>(this.authSchemaName, {
					...(last && { where: { id: { $gt: last.id } } }),
					select: ["id", "email"],
					orderBy: [{ field: "id", direction: "asc" }],
					limit: PAGE_SIZE,
				});
			for (const { email } of page) {
				const normalized = normalizeEmail(email);
				if (wanted.has(normalized)) taken.add(normalized);
			}
			last = page.length === PAGE_SIZE ? page.at(-1) : undefined;
		} while (last);
		return taken;
	}

	/** Uses the index: finds the exact spelling and lower case */
	private async lookUp(email: string): Promise<AuthenticatedUser[]> {
		const spellings = [...new Set([email, normalizeEmail(email)])];
		return sameEmail(
			await this.datrix.raw.findMany<AuthenticatedUser>(this.authSchemaName, {
				where: { email: { $in: spellings } },
			}),
			email,
		);
	}

	/** Reads the whole table: only needed for accounts of older versions */
	async search(email: string): Promise<AuthenticatedUser[]> {
		if (email.length > MAX_SEARCHED_LENGTH) return [];
		return sameEmail(
			await this.datrix.raw.findMany<AuthenticatedUser>(this.authSchemaName, {
				where: {
					email: {
						// `$ilike` has no escaping on some databases. As "_" its
						// wildcards only fix the length, `$istartsWith` compares the text.
						$ilike: email.replace(/[%_\\]/g, "_"),
						$istartsWith: email,
					},
				},
			}),
			email,
		);
	}
}

/** Databases can take more for equal than case, such as accents */
function sameEmail(
	accounts: readonly AuthenticatedUser[],
	email: string,
): AuthenticatedUser[] {
	const normalized = normalizeEmail(email);
	return accounts.filter(
		(account) => normalizeEmail(account.email) === normalized,
	);
}

function pick(
	accounts: readonly AuthenticatedUser[],
	email: string,
): AuthenticatedUser | undefined {
	return (
		accounts.find((account) => account.email === email) ??
		accounts.find((account) => account.email === normalizeEmail(email)) ??
		(accounts.length === 1 ? accounts[0] : undefined)
	);
}
