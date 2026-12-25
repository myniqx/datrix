# @datrix/api

## 0.4.0

### Minor Changes

- **Fixed:** functions in `permission.read` of a field did not get the `record`, and `id` was the one from the URL: missing in lists, and the id of the outer record for populated ones. Both now belong to the record whose field is read.
- **Fixed:** permissions of `file` fields were not enforced, see `@datrix/core`.
- **Fixed:** lists could be filtered and sorted by fields the caller may not read, which reveals their values, also through relations and in `populate`. They are empty now (**breaking**); with a function in `permission.read`, only records it allows are found and counted, up to the new option `maxPermissionScan` (1000 records).
- **Fixed:** the foreign key of a relation or file (`documentId` for `document`) could be read and written without the permission of the field. Requests that name it are answered with 400 (**breaking**), see `@datrix/core`.
- Query strings accept `$istartsWith`, `$iendsWith` and `$icontains`. `$startsWith` and `$endsWith` are case-sensitive on every database now (**breaking** on PostgreSQL and MongoDB).
- Calls the new `checkLinks` of `upload` before every write, which checks linked files against `allowedTypes` and `maxSize` of the field.
- The `password`, `passwordSalt` and `resetToken` fields of the authentication schema are marked `sensitive`, so tools such as `datrix panel` mask them. No migration is needed.
- **Behavior change:** emails of accounts are stored in lower case, and register, login and forgot-password accept them in any case. Existing accounts with capitals open with their exact spelling only, until the script in the auth docs lowers them.
- **Fixed:** of two registrations with the same email at the same moment, one was answered with 400 instead of 409.
- **Fixed:** `toWebRequest`, `sendWebResponse` and the types `SessionStore`, `SessionData`, `SessionConfig`, `JwtConfig` and `AuthConfig` were documented but not exported.
- `toWebRequest` reads the body of requests that no body parser has read, such as those of a plain `http` server.
- A password reset ends the sessions of the account. Custom session stores need the new optional method `deleteByUser(userId)` for it.
- **Fixed:** `forgot-password` answered with an error when `onForgotPassword` failed. The error is logged now, and the answer is the same as always.
- **Fixed:** the auth endpoints answered 500 instead of 400 to a body that is not a JSON object.
- **Fixed:** some invalid filters were answered with 500 instead of 400: two values for the same field, an index such as `[00]`, a logical operator without conditions, and very deep nesting.
- `page` and `pageSize` have to be whole numbers. `page=2abc` was read as `2` and is a 400 now.
- **Fixed:** changing the email of a user with `noReturning`, or with a `select` without the email, left the old email in the authentication record.

## 0.3.3

### Patch Changes

- **Security:** the authentication schema has no CRUD routes anymore; `/api/authentications` answers 404. Accounts are managed by the auth endpoints. To change a role, use `datrix.update("authentication", ...)` in your own code.
- **Security:** relation names in `populate` query parameters are validated before they are used; invalid ones answer 400.

## 0.3.2

### Patch Changes

- Released alongside `@datrix/core` 0.3.2; no changes in this package.

## 0.3.1

### Patch Changes

- Internal type adjustment for the stricter `select` typing of `@datrix/core` 0.3.1; no behavior change.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): route ids follow the schema's id type (malformed ids return 404); authentication record creation, email sync, JWT and session guards accept uuid user ids.
- The authentication schema's `role` field now has `maxLength: 64`, so it maps to `VARCHAR(64)`. Auth could not be migrated on MySQL/MariaDB before (MySQL rejects `DEFAULT` on `TEXT` columns). On PostgreSQL this shows up once as a column type change (`TEXT` → `VARCHAR(64)`) in the next migration; role names longer than 64 characters are rejected.

## 0.2.1

### Patch Changes

- Authentication records are now created for users inserted through `upsert` / `upsertMany` (only for inserted rows, matched to the input row by email), and the authentication email is synced for non-inserted rows when the email changes (update, or upsert with the email field in `update`).

## 0.2.0

### Breaking / behavior changes

- **JWT signature format fixed:** signatures were double-encoded
  (`base64url(base64(hmac))`); they are now standard `base64url(hmac)`.
  Previously issued tokens are invalidated — users must log in again.
- **Invalid `jwt.expiresIn` now throws at startup** instead of silently
  defaulting to 1 hour.
- **Default permission hardened:** when neither `schema.permission` nor
  `defaultPermission` defines a value for an action, `read` stays open but
  `create`/`update`/`delete` now require an authenticated user (previously
  fully open, including anonymous writes).
- **`ctx.user` resolution (D1):** email/role now come from the authentication
  record in the DB on every authenticated request (role changes apply
  immediately) and the populated user record is exposed as `ctx.user.user`.
  Adds one DB query per authenticated request.
- **Logout always succeeds** (200 + cookie clear), including JWT-only setups
  (previously 400/500 without a session).
- **Auto auth-record sync (D3):** passwords from user inserts are hashed
  (never stored in plaintext), `role` always comes from `defaultRole`, and
  bulk inserts sync every row.
- **Non-numeric ids in CRUD paths return 404** (previously treated as list
  requests or partially parsed).

### Features

- **`QUERY` HTTP method** (and `POST /api/:schema/query` alias): read queries
  with a JSON `ParsedQuery` body — validated at the API boundary (key
  whitelist, page/pageSize limits, where depth/length limits, recursive field
  name validation including populate-level `where`/`orderBy`).
- Reset tokens are stored as SHA-256 digests; auth schema gained
  `resetToken`/`resetTokenExpiry` columns (the reset flow now actually works).
- Session cookies honor `session.maxAge` and set `Secure` on HTTPS.
- Concurrent request identity is isolated via `AsyncLocalStorage` (fixes
  cross-request user leakage under load).

### Fixes

- `/auth/me` no longer leaks the password hash/salt in its response.
- Register no longer allows mass-assignment of `id`/timestamps/email-field
  through raw mode, and is now transactional (an auth-record failure rolls
  back the created user instead of leaving it orphaned).
- Login no longer allows user enumeration via response-timing differences.
- Field-level read/write permissions are now enforced recursively into
  populated relations and nested relation create/update payloads.
- Fixed several routing edge cases: config-driven `defaultPageSize`/
  `maxPageSize`/`maxPopulateDepth` were previously ignored, custom auth
  endpoint prefixes could misroute, and malformed JSON bodies produced a
  generic error instead of a clear 400.

## 0.1.2

### Patch Changes

- 7d7915b: Add password reset flow to auth system, fix WhereClause optional fields, update adapter-json readme
  - `AuthenticatedUser` extended with `resetToken` and `resetTokenExpiry` fields
  - `AuthConfig` now accepts a second generic `TUser extends DatrixEntry` for typed user population in callbacks
  - `AuthConfig.passwordReset` block added: `tokenExpirySeconds` and `onForgotPassword` callback
  - `DEFAULT_API_AUTH_CONFIG` updated with `forgotPassword` and `resetPassword` endpoint defaults
  - `WhereClause` fix: optional scalar fields (`field?: string`) no longer resolve to `never` in typed where clauses
  - New endpoints: `POST /auth/forgot-password` and `POST /auth/reset-password`
  - `AuthManager` and `AuthHandlerConfig` updated with `TUser` generic
  - `@datrix/adapter-json` README updated

- Updated dependencies [7d7915b]
  - @datrix/core@0.1.2

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
