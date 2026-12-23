/**
 * Authentication Plugin Types
 *
 * Type definitions for the authentication plugin including JWT and Session.
 * Permission/RBAC types are now in @datrix/core.
 */

import type {
	DatrixId,
	DefaultPermission,
	AuthenticatedUser,
	DatrixEntry,
} from "@datrix/core";
import type { PasswordConfig } from "./password";

/**
 * Whether a value is a user id (integer or uuid string — the id type is
 * whatever the user schema uses)
 */
function isIdValue(value: unknown): boolean {
	return (
		(typeof value === "number" && Number.isInteger(value)) ||
		(typeof value === "string" && value.length > 0)
	);
}

/**
 * JWT payload (base)
 */
export interface JwtPayload {
	readonly userId: DatrixId;
	readonly role: string;
	readonly iat: number;
	readonly exp: number;
	readonly iss?: string;
	readonly aud?: string;
	readonly [key: string]: unknown;
}

/**
 * Session store interface
 *
 * Implement this to use a custom session backend (Redis, database, etc.)
 */
export interface SessionStore {
	get(sessionId: string): Promise<SessionData | undefined>;
	set(sessionId: string, data: SessionData): Promise<void>;
	delete(sessionId: string): Promise<void>;
	/**
	 * Delete all sessions of a user. Called after a password reset; without it
	 * the sessions of the user stay valid until they expire.
	 */
	deleteByUser?(userId: DatrixId): Promise<void>;
	cleanup(): Promise<number>;
	clear(): Promise<void>;
}

/**
 * Session data
 */
export interface SessionData {
	readonly id: string;
	readonly userId: DatrixId;
	readonly role: string;
	readonly createdAt: Date;
	readonly expiresAt: Date;
	readonly lastAccessedAt: Date;
	readonly [key: string]: unknown;
}

/**
 * JWT algorithm types
 */
export type JwtAlgorithm = "HS256" | "HS512";

/**
 * Time unit for expiration
 */
export type TimeUnit = "s" | "m" | "h" | "d";

/**
 * Expiry string format (e.g., "1h", "7d", "30m")
 */
export type ExpiryString = `${number}${TimeUnit}`;

/**
 * JWT configuration
 */
export interface JwtConfig {
	readonly secret: string;
	readonly expiresIn?: ExpiryString | number; // String like "1h" or seconds as number
	readonly algorithm?: JwtAlgorithm;
	readonly issuer?: string;
	readonly audience?: string;
}

/**
 * JWT header
 */
export interface JwtHeader {
	readonly alg: JwtAlgorithm;
	readonly typ: "JWT";
}

/**
 * Session configuration
 */
export interface SessionConfig {
	/**
	 * Session storage backend.
	 * Pass a custom SessionStore implementation for Redis, database, etc.
	 * Defaults to in-memory store.
	 */
	readonly store?: "memory" | SessionStore;
	readonly maxAge?: number; // seconds
	readonly checkPeriod?: number; // cleanup interval in seconds
	readonly prefix?: string; // session key prefix (only used with default memory store)
}

/**
 * Authentication configuration
 *
 * When auth is defined in ApiConfig, authentication is enabled.
 * When auth is undefined, authentication is disabled.
 *
 * @template TRole - Union type of valid role names
 */
export interface AuthConfig<
	TRole extends string = string,
	TUser extends DatrixEntry = DatrixEntry,
> {
	/**
	 * Available roles in the application
	 */
	readonly roles: readonly TRole[];

	/**
	 * Default role for new users
	 */
	readonly defaultRole: TRole;

	/**
	 * Default permission applied to schemas without explicit permissions
	 */
	readonly defaultPermission?: DefaultPermission<TRole>;

	/**
	 * JWT configuration (required if not using session)
	 */
	readonly jwt?: JwtConfig;

	/**
	 * Session configuration (required if not using JWT)
	 */
	readonly session?: SessionConfig;

	/**
	 * Password hashing configuration (PBKDF2)
	 * @default { iterations: 100000, keyLength: 64, minLength: 8 }
	 */
	readonly password?: PasswordConfig;

	/**
	 * Name for the authentication schema/table
	 * @default 'authentication'
	 */
	readonly authSchemaName?: string;

	/**
	 * User schema configuration
	 */
	readonly userSchema?: {
		/** User schema name @default 'user' */
		readonly name?: string;
		/** Email field name @default 'email' */
		readonly email?: string;
	};

	/**
	 * Auth endpoint configuration
	 */
	readonly endpoints?: {
		readonly login?: string;
		readonly register?: string;
		readonly logout?: string;
		readonly me?: string;
		readonly forgotPassword?: string;
		readonly resetPassword?: string;
		readonly disableRegister?: boolean;
	};

	/**
	 * Password reset configuration.
	 * If onForgotPassword is not provided, the forgot-password endpoint will throw.
	 */
	readonly passwordReset?: {
		/**
		 * Reset token expiry in seconds.
		 * @default 3600 (1 hour)
		 */
		readonly tokenExpirySeconds?: number;

		/**
		 * Called after a reset token is generated.
		 * Use this to send an email, Telegram message, or any notification.
		 */
		readonly onForgotPassword?: (
			user: Omit<AuthenticatedUser<TRole, TUser>, "password" | "passwordSalt">,
			token: string,
		) => Promise<void>;
	};
}

/**
 * Type guard for JWT payload
 */
export function isJwtPayload(value: unknown): value is JwtPayload {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const obj = value as Record<string, unknown>;

	return (
		"userId" in obj &&
		"role" in obj &&
		"iat" in obj &&
		"exp" in obj &&
		isIdValue(obj["userId"]) &&
		typeof obj["role"] === "string" &&
		typeof obj["iat"] === "number" &&
		typeof obj["exp"] === "number"
	);
}
