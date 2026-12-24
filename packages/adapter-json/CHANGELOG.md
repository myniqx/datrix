# @datrix/adapter-json

## Unreleased

### Patch Changes

- **Breaking:** `orderBy` places records without a value first with `asc`, as on the other databases.
- New option `locale` sorts text by the rules of a language, e.g. `"tr"`.
- **Fixed:** `limit` and `offset` with `distinct` or `groupBy` counted the records instead of the rows of the result.
- **Fixed:** deleting a record left links to it in other records of the same table, and `onDelete: "cascade"` in a circle never ended.
- **Fixed:** fields that never had a value were missing in the result instead of `null`.
- **Fixed:** the foreign key a `hasOne` or `hasMany` relation adds to the other model accepted ids of missing records.
- **Breaking:** a record without a value matches no positive filter. `{ active: false }`, `{ stock: 0 }` and patterns such as `%` found it. A null in the list of `$in` or `$nin` stands for "no value", also for records that never had one.
- **Fixed:** `{ team: { id: null } }` found nothing instead of the records without a team.
- **Fixed:** `$eq` and `$ne` on `json` and `array` fields never found an equal value.
- **Fixed:** below a relation, filters on dates, numbers stored as text and `manyToMany` relations used the schema of the outer model and could miss records.
- **Fixed:** filters on the id of a `hasOne` or `hasMany` relation (`{ posts: { id: 1 } }`) looked for the foreign key in the wrong table; `hasOne` never matched.
- **Fixed:** after a model was renamed, populating a relation to it failed with "Target model not found", filters on the relation matched nothing and links to missing records were accepted.
- **Fixed:** `{ $eq: null }` did not match records that never had a value, and `{ $ne: null }` did.
- **Fixed:** a unique index on a relation was not enforced.
- Keeps the name of an index when its table is renamed, like the other adapters.
- New operators `$istartsWith` and `$iendsWith`, which ignore case.
- Filters for records with or without a related `hasOne` record: `{ profile: { $null: true } }`, also in `update`, `delete`, `count` and the `where` of `populate`.
- Added `findDuplicates`, `findRows` and the `fillForeignKey` operation for the data checks of `datrix migrate` and `datrix doctor`.
- Added `readRows`, with which `datrix migrate` checks and converts existing values when a field changes its type.
- Declares `migrationLevel: 3`; the new `@datrix/core` refuses to migrate with older versions of this package.
- **Fixed:** `date` fields in `groupBy` were returned as text by `findMany` and `countMany`.
- **Fixed:** a field called `toString` or `constructor` that has no value was not taken for empty.
- **Fixed:** a transaction that failed while writing its files left some of them changed. They are restored now.

## 0.3.2

### Patch Changes

- **Fixed:** index changes on existing tables are now recorded in `_datrix`. Before, every following migration repeated them.
- Declares `migrationLevel: 2`; `@datrix/core` 0.3.2 refuses to migrate with older versions of this package.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): stored ids are compared without forcing numbers, uuid tables skip the auto-increment counter, and `onDelete` follows uuid foreign keys.

## 0.2.1

### Patch Changes

- Implemented the `upsert` query type (requires `@datrix/core` 0.2.2).
- The lock-timeout error now hints to use the `tx` argument when the global `datrix` is called from inside `datrix.transaction()`.
- Fixed concurrent writers both acquiring the lock: an empty or unreadable lock file (still being written by its holder) is no longer treated as stale until it has not changed for `staleTimeout`, and acquirers within one process now queue so only one competes for the lock file.

## 0.2.0

### Minor Changes

- Fixed WHERE operator gaps (`$icontains`, `$regex`, LIKE metachar escaping) and sort-before-projection ordering.
- Fixed hasOne/belongsTo populate filtering, relation FK resolution, and self-referential manyToMany junction lookups.
- Fixed double lock release, `renameTable` stale schema metadata, and corrupt-file error reporting.
- Added ownership-token + heartbeat locking, atomic (write-then-rename) file writes, and a staged/atomic importer.
- Added `AsyncLocalStorage`-based transaction context; concurrent transactions now queue instead of throwing.
- Added copy-at-boundary row handling so populate/select no longer mutate the shared cache.
- Normalized date fields to ISO storage with correct comparison/coercion on read.
- Added an in-memory schema index (`_datrix` lookups) for O(1) model/table resolution.
- `groupBy`/`having` now throw a clear error instead of silently ignoring the clause; later added full support in count/select.
- Fixed batch-update unique-constraint checks and junction insert dedup to use upsert semantics.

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
