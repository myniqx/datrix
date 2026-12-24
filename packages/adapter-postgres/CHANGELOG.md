# @datrix/adapter-postgres

## Unreleased

### Patch Changes

- **Breaking:** `PostgresAdapter` takes the same config as `createPostgresAdapter`, as documented. It took a driver and failed with "this.config.ping is not a function" otherwise. With your own driver, use `PostgresCoreAdapter` from `@datrix/adapter-postgres-core`.
- Added `connectionString` to the config, in place of `host`, `port`, `database`, `user` and `password`.
- **Breaking:** `orderBy` places records without a value first with `asc` and last with `desc`, as on the other databases; see `@datrix/adapter-postgres-core`.
- **Fixed:** the package had no type declarations although its `package.json` pointed to them.
- **Breaking:** `$startsWith` and `$endsWith` are case-sensitive, like on the other databases. Use the new `$istartsWith` and `$iendsWith` to ignore case.
- **Breaking:** `$ne`, `$nin`, `$notContains` and `$not` on a field also find records without a value; see `@datrix/adapter-postgres-core`.
- **Breaking:** `$not` around a filter on a relation also finds records without a related one; see `@datrix/adapter-postgres-core`.
- **Fixed:** the process ended when the server closed an idle connection, e.g. because it was restarted.
- Sets the `target` of its config to the host, port and database.
- Updated dependencies: `@datrix/adapter-postgres-core` fixes unique fields and relation filters.
- **Fixed:** a connection whose transaction could not be ended is closed instead of going back to the pool.

## 0.3.2

### Patch Changes

- Updated dependencies: `@datrix/adapter-postgres-core` 0.3.2 fixes index and foreign key changes on existing tables.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Updated dependencies
  - @datrix/adapter-postgres-core@0.3.0
  - @datrix/core@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies
  - @datrix/adapter-postgres-core@0.2.0
  - @datrix/core@0.2.0

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
