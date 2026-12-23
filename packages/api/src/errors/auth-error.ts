/**
 * Auth Specific Errors
 */

import { DatrixApiError } from "./api-error";

/**
 * Auth Error Helper
 */
export const authError = {
	invalidCredentials(): DatrixApiError {
		return new DatrixApiError("Invalid email or password", {
			code: "INVALID_CREDENTIALS",
			status: 401,
			suggestion: "Please check your email and password and try again.",
		});
	},

	invalidToken(reason?: string): DatrixApiError {
		return new DatrixApiError("Invalid or expired authentication token", {
			code: "INVALID_TOKEN",
			status: 401,
			context: { reason },
			suggestion: "Please log in again to obtain a new session.",
		});
	},
};
