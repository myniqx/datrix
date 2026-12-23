/**
 * Emails of accounts
 *
 * Authentication records store the email in lower case. Records of older
 * versions can have capitals; they are found by exactly that spelling.
 */

import type { AuthenticatedUser, Datrix } from "@datrix/core";

/** Does not depend on the locale: "I" always becomes "i" */
export function normalizeEmail(email: string): string {
	return email.toLowerCase();
}

/**
 * The account of an email as someone typed it: the one with exactly this
 * spelling, otherwise the one with the lower-case email.
 */
export async function findAccount(
	datrix: Datrix,
	authSchemaName: string,
	email: string,
): Promise<AuthenticatedUser | undefined> {
	const normalized = normalizeEmail(email);
	const accounts = await datrix.raw.findMany<AuthenticatedUser>(
		authSchemaName,
		{ where: { email: { $in: [...new Set([email, normalized])] } } },
	);
	return (
		accounts.find((account) => account.email === email) ??
		accounts.find((account) => account.email === normalized) ??
		// MySQL tables of older versions ignore case, but accents as well
		accounts.find((account) => normalizeEmail(account.email) === normalized)
	);
}
