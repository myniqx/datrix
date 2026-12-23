/**
 * Auth Handlers
 *
 * HTTP handlers for authentication endpoints:
 * - POST /auth/register - Register new user
 * - POST /auth/login - Login user
 * - POST /auth/logout - Logout user
 * - GET /auth/me - Get current user
 *
 * Authentication data is stored in the 'authentication' table,
 * separate from user business data in the 'user' table.
 */

import { createHash, randomBytes } from "node:crypto";
import type { Datrix, SelectClause } from "@datrix/core";
import { DEFAULT_API_AUTH_CONFIG } from "@datrix/core";
import { AccountFinder, normalizeEmail } from "../auth/email";
import { AuthManager } from "../auth/manager";
import type { AuthConfig } from "../auth/types";
import { jsonResponse, extractSessionId, datrixErrorResponse } from "./utils";
import { authError } from "../errors/auth-error";
import { handlerError } from "../errors/api-error";
import { DatrixError } from "@datrix/core";
import { AuthenticatedUser } from "@datrix/core";
import { DatrixEntry } from "@datrix/core";
import { AuthUser } from "@datrix/core";
import { FallbackInput } from "@datrix/core";
import { LoginResult } from "@datrix/core";

/**
 * Fixed-format credentials used to equalize the timing of the "account not
 * found" and "wrong password" paths (PBKDF2 runs in both cases).
 */
const DUMMY_HASH = "0".repeat(128);
const DUMMY_SALT = "0".repeat(64);

/**
 * Reset tokens are bearer credentials — only their SHA-256 digest is stored.
 */
function hashResetToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
	return (
		error instanceof DatrixError && error.code === "ADAPTER_UNIQUE_CONSTRAINT"
	);
}

/**
 * MongoDB refuses a write (error 112) while another transaction writes the same
 * unique value. Once that one is done, the write works or is a duplicate.
 */
async function retryWriteConflict<T>(write: () => Promise<T>): Promise<T> {
	for (let delay = 10; ; delay *= 2) {
		try {
			return await write();
		} catch (error) {
			const isConflict =
				error instanceof DatrixError && error.context?.["mongoCode"] === 112;
			if (!isConflict || delay > 500) throw error;
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
}

/**
 * Read the JSON object a client sent
 *
 * @throws {DatrixApiError} 400 for anything else
 */
async function readBody(request: Request): Promise<Record<string, unknown>> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw handlerError.invalidBody("Malformed JSON");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		throw handlerError.invalidBody("Expected a JSON object");
	}
	return body as Record<string, unknown>;
}

/**
 * Auth Handler Configuration
 */
export interface AuthHandlerConfig<
	TRole extends string = string,
	TUser extends DatrixEntry = DatrixEntry,
> {
	readonly datrix: Datrix;
	readonly authManager: AuthManager<TRole, TUser>;
	readonly authConfig: AuthConfig<TRole, TUser>;
}

/**
 * Auth Handlers Factory
 *
 * Creates authentication endpoint handlers
 */
export function createAuthHandlers<
	TRole extends string = string,
	TUser extends DatrixEntry = DatrixEntry,
>(config: AuthHandlerConfig<TRole, TUser>) {
	const { datrix, authManager, authConfig } = config;

	const userSchemaName = authConfig.userSchema?.name ?? "user";
	const authSchemaName = authConfig.authSchemaName ?? "authentication";
	const userEmailField = authConfig.userSchema?.email ?? "email";
	const defaultRole = authConfig.defaultRole;
	const accounts = new AccountFinder(datrix, authSchemaName);

	function emailTaken() {
		return handlerError.conflict("User with this email already exists");
	}

	function isSecureRequest(request: Request): boolean {
		return new URL(request.url).protocol === "https:";
	}

	function sessionCookie(sessionId: string, request: Request): string {
		const maxAge =
			authConfig.session?.maxAge ?? DEFAULT_API_AUTH_CONFIG.session.maxAge;
		const secure = isSecureRequest(request) ? "; Secure" : "";
		return `sessionId=${sessionId}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Strict${secure}`;
	}

	function clearSessionCookie(request: Request): string {
		const secure = isSecureRequest(request) ? "; Secure" : "";
		return `sessionId=; HttpOnly; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Strict${secure}`;
	}

	function loginResponse(
		authUser: AuthUser,
		loginResult: LoginResult,
		request: Request,
		status: number,
	): Response {
		const responseBody = {
			data: {
				user: authUser,
				token: loginResult.token,
				sessionId: loginResult.sessionId,
			},
		};

		if (loginResult.sessionId) {
			return new Response(JSON.stringify(responseBody), {
				status,
				headers: {
					"Content-Type": "application/json",
					"Set-Cookie": sessionCookie(loginResult.sessionId, request),
				},
			});
		}

		return jsonResponse(responseBody, status);
	}

	/**
	 * POST /auth/register - Register new user
	 */
	async function register(request: Request): Promise<Response> {
		try {
			if (authConfig.endpoints?.disableRegister) {
				throw handlerError.permissionDenied("Registration is disabled");
			}

			const body = await readBody(request);
			const { email: typedEmail, password, ...extraData } = body;

			if (!typedEmail || typeof typedEmail !== "string") {
				throw handlerError.invalidBody("Email is required");
			}
			const email = normalizeEmail(typedEmail);

			if (!password || typeof password !== "string") {
				throw handlerError.invalidBody("Password is required");
			}

			// Raw mode skips the reserved-field check — strip auto-managed fields
			// and the email field so the checked email cannot be overridden.
			delete extraData["id"];
			delete extraData["createdAt"];
			delete extraData["updatedAt"];
			delete extraData[userEmailField];

			// As typed: databases compare "İ" with itself, but not with JavaScript's
			// lower case of it
			if ((await accounts.findAll(typedEmail)).length > 0) {
				throw emailTaken();
			}

			const { hash, salt } = await authManager.hashPassword(password);

			const userData = {
				[userEmailField]: email,
				...extraData,
			} as FallbackInput;

			let user: DatrixEntry;
			try {
				user = await retryWriteConflict(() =>
					datrix.raw.create(userSchemaName, userData),
				);
			} catch (error) {
				// Another registration can have been faster. The error does not tell
				// which field is taken.
				if (
					isUniqueViolation(error) &&
					(await datrix.raw.findOne(userSchemaName, {
						[userEmailField]: email,
					}))
				) {
					throw emailTaken();
				}
				if (error instanceof DatrixError) {
					throw error;
				}
				const message =
					error instanceof Error ? error.message : "Failed to create user";
				throw handlerError.invalidBody(message);
			}

			const authData = {
				user: { set: [{ id: user.id }] },
				email: email,
				password: hash,
				passwordSalt: salt,
				role: defaultRole,
			};

			let authRecord: AuthenticatedUser;
			try {
				authRecord = await retryWriteConflict(() =>
					datrix.raw.create<AuthenticatedUser>(authSchemaName, authData),
				);
			} catch (error) {
				// Not transactional — roll back the user row so it isn't orphaned
				// (e.g. unique-email race on the authentication table).
				await datrix.raw.delete(userSchemaName, user.id);
				throw isUniqueViolation(error) ? emailTaken() : error;
			}

			const authUser: AuthUser = {
				id: authRecord.id,
				email: authRecord.email,
				role: authRecord.role,
			};

			const loginResult = await authManager.login(authUser);

			return loginResponse(authUser, loginResult, request, 201);
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	/**
	 * POST /auth/login - Login user
	 */
	async function login(request: Request): Promise<Response> {
		try {
			const { email, password } = await readBody(request);

			if (!email || typeof email !== "string") {
				throw handlerError.invalidBody("Email is required");
			}

			if (!password || typeof password !== "string") {
				throw handlerError.invalidBody("Password is required");
			}

			const { account: authRecord, searched } = await accounts.find(email);

			// Passwordless accounts (auto-synced, see D3) must activate via the
			// reset-password flow — reject login explicitly.
			const hasPassword = authRecord?.password && authRecord.passwordSalt;

			// Unknown emails burn the same PBKDF2 cost as the real verification, so
			// the response time does not reveal whether the email exists.
			const matches = await authManager.verifyPassword(
				password,
				hasPassword ? authRecord.password : DUMMY_HASH,
				hasPassword ? authRecord.passwordSalt : DUMMY_SALT,
			);

			if (!hasPassword || !matches) {
				// For the same reason: unknown emails were searched for already
				if (!searched) await accounts.search(email);
				throw authError.invalidCredentials();
			}

			const authUser: AuthUser = {
				id: authRecord.id,
				email: authRecord.email,
				role: authRecord.role,
			};

			const loginResult = await authManager.login(authUser);

			return loginResponse(authUser, loginResult, request, 200);
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	/**
	 * POST /auth/logout - Logout user
	 *
	 * Always succeeds: session (if any) is deleted, the cookie is cleared.
	 * JWT invalidation is client-side by design.
	 */
	async function logout(request: Request): Promise<Response> {
		try {
			const sessionId = extractSessionId(request);

			if (sessionId && authManager.getSessionStrategy()) {
				await authManager.logout(sessionId);
			}

			return new Response(JSON.stringify({ data: { success: true } }), {
				status: 200,
				headers: {
					"Content-Type": "application/json",
					"Set-Cookie": clearSessionCookie(request),
				},
			});
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	/**
	 * GET /auth/me - Get current user
	 */
	async function me(request: Request): Promise<Response> {
		try {
			const authContext = await authManager.authenticate(request);

			if (!authContext || !authContext.user) {
				throw authError.invalidToken();
			}

			// Never return password, passwordSalt, resetToken, resetTokenExpiry.
			const authenticatedUser = await datrix.raw.findById<AuthenticatedUser>(
				authSchemaName,
				authContext.user.id,
				{ select: ["email", "role"], populate: { user: "*" } },
			);

			if (!authenticatedUser) {
				throw handlerError.recordNotFound(
					userSchemaName,
					String(authContext.user.id),
				);
			}

			return jsonResponse({ data: authenticatedUser });
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	/**
	 * POST /auth/forgot-password - Request password reset token
	 */
	async function forgotPassword(request: Request): Promise<Response> {
		try {
			const onForgotPassword = authConfig.passwordReset?.onForgotPassword;

			if (!onForgotPassword) {
				throw handlerError.permissionDenied("Password reset is not configured");
			}

			const body = await readBody(request);
			const { email } = body;

			if (!email || typeof email !== "string") {
				throw handlerError.invalidBody("Email is required");
			}

			const { account } = await accounts.find(email);
			const authRecord =
				account &&
				(await datrix.raw.findById<AuthenticatedUser<TRole, TUser>>(
					authSchemaName,
					account.id,
					{
						populate: true,
						// field lists are filtered to scalar keys, which stays deferred
						// while TRole/TUser are open generics
						select: ["email", "role"] as unknown as SelectClause<
							AuthenticatedUser<TRole, TUser>
						>,
					},
				));

			if (!authRecord) {
				return jsonResponse({ data: { success: true } });
			}

			const token = randomBytes(32).toString("hex");

			const expirySeconds =
				authConfig.passwordReset?.tokenExpirySeconds ??
				DEFAULT_API_AUTH_CONFIG.passwordReset.tokenExpirySeconds;

			const expiry = new Date(Date.now() + expirySeconds * 1000);

			// Only the digest is persisted; the raw token goes to the callback.
			await datrix.raw.update(authSchemaName, authRecord.id, {
				resetToken: hashResetToken(token),
				resetTokenExpiry: expiry,
			});

			// A failure must not be visible: it would tell that the email exists
			try {
				await onForgotPassword(authRecord, token);
			} catch (error) {
				console.error("[Datrix API] onForgotPassword failed:", error);
			}

			return jsonResponse({ data: { success: true } });
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	/**
	 * POST /auth/reset-password - Reset password using token
	 */
	async function resetPassword(request: Request): Promise<Response> {
		try {
			const body = await readBody(request);
			const { token, password } = body;

			if (!token || typeof token !== "string") {
				throw handlerError.invalidBody("Token is required");
			}

			if (!password || typeof password !== "string") {
				throw handlerError.invalidBody("Password is required");
			}

			const authRecord = await datrix.raw.findOne<AuthenticatedUser>(
				authSchemaName,
				{ resetToken: hashResetToken(token) },
			);

			if (
				!authRecord ||
				!authRecord.resetTokenExpiry ||
				new Date(authRecord.resetTokenExpiry) < new Date()
			) {
				throw handlerError.invalidBody("Invalid or expired reset token");
			}

			const { hash, salt } = await authManager.hashPassword(password);

			await datrix.raw.update(authSchemaName, authRecord.id, {
				password: hash,
				passwordSalt: salt,
				resetToken: null,
				resetTokenExpiry: null,
			});

			await authManager.logoutUser(authRecord.id);

			return jsonResponse({ data: { success: true } });
		} catch (error) {
			if (error instanceof DatrixError) {
				return datrixErrorResponse(error);
			}
			const message =
				error instanceof Error ? error.message : "Internal server error";
			return datrixErrorResponse(
				handlerError.internalError(
					message,
					error instanceof Error ? error : undefined,
				),
			);
		}
	}

	return { register, login, logout, me, forgotPassword, resetPassword };
}

/**
 * Create unified auth handler (handles routing internally)
 */
export function createUnifiedAuthHandler<
	TRole extends string = string,
	TUser extends DatrixEntry = DatrixEntry,
>(config: AuthHandlerConfig<TRole, TUser>, apiPrefix: string = "/api") {
	const handlers = createAuthHandlers(config);
	const { authConfig } = config;

	const endpoints = {
		register:
			authConfig.endpoints?.register ??
			DEFAULT_API_AUTH_CONFIG.endpoints.register,
		login:
			authConfig.endpoints?.login ?? DEFAULT_API_AUTH_CONFIG.endpoints.login,
		logout:
			authConfig.endpoints?.logout ?? DEFAULT_API_AUTH_CONFIG.endpoints.logout,
		me: authConfig.endpoints?.me ?? DEFAULT_API_AUTH_CONFIG.endpoints.me,
		forgotPassword:
			authConfig.endpoints?.forgotPassword ??
			DEFAULT_API_AUTH_CONFIG.endpoints.forgotPassword,
		resetPassword:
			authConfig.endpoints?.resetPassword ??
			DEFAULT_API_AUTH_CONFIG.endpoints.resetPassword,
	};

	return async function authHandler(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname.slice(apiPrefix.length);
		const method = request.method;

		if (path === endpoints.register && method === "POST") {
			return handlers.register(request);
		}

		if (path === endpoints.login && method === "POST") {
			return handlers.login(request);
		}

		if (path === endpoints.logout && method === "POST") {
			return handlers.logout(request);
		}

		if (path === endpoints.me && method === "GET") {
			return handlers.me(request);
		}

		if (path === endpoints.forgotPassword && method === "POST") {
			return handlers.forgotPassword(request);
		}

		if (path === endpoints.resetPassword && method === "POST") {
			return handlers.resetPassword(request);
		}

		return datrixErrorResponse(
			handlerError.recordNotFound("Auth Route", url.pathname),
		);
	};
}
