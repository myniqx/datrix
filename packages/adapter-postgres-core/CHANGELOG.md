# @datrix/adapter-postgres

## Unreleased

### Patch Changes

- Added `inspector.getSortIndexes()`, with which `datrix migrate` finds indexes that `datrix doctor --fix` should replace.
- **Breaking:** `orderBy` places records without a value first with `asc` and last with `desc`, as on the other databases. New indexes have this order as well; `datrix doctor --fix` replaces existing ones.
- **Fixed:** a foreign key that is in `select` was missing if its relation was populated.
- **Breaking:** `$ne`, `$nin`, `$notContains` and `$not` on a field also find records without a value, as on MongoDB and json. Add `$notNull: true` to leave them out. A null in the list of `$in` or `$nin` stands for "no value"; `$nin` with a null found nothing before.
- **Fixed:** `$regex` ignored the `i` flag of a `RegExp`.
- **Breaking:** `$not` around a filter on a relation also finds records without a related one, and a null check on a related record no longer finds them, as on MongoDB and json. `{ $not: { team: 5 } }` includes records without a team, `{ team: { motto: null } }` does not.
- **Breaking:** `$startsWith` and `$endsWith` are case-sensitive, like on the other databases. Use the new `$istartsWith` and `$iendsWith` to ignore case.
- **Fixed:** removing `unique` from a field failed after its column or table was renamed.
- **Fixed:** a relation filter together with a populated relation failed with "could not identify an equality operator for type json".
- **Fixed:** filters on the id of a `hasOne` or `hasMany` relation (`{ posts: { id: 1 } }`) looked for the foreign key in the wrong table.
- **Fixed:** filters that lead to the same model again (`{ parent: { parent: { name: "x" } } }`) failed with a duplicate table name.
- **Fixed:** conditions of `$and` on the same `hasMany` or `manyToMany` relation had to match the same related record, so `{ $and: [{ tags: { name: "a" } }, { tags: { name: "b" } }] }` found nothing. Now it finds records with both, as on MongoDB and json.
- Filters on relations are written as `EXISTS` instead of `LEFT JOIN` with `DISTINCT`.
- **Fixed:** the `where` of `populate` refused filters on relations.
- Filters for records with or without a related `hasOne` record: `{ profile: { $null: true } }`, also in `update`, `delete`, `count` and the `where` of `populate`.
- Added the optional `target` (host, port and database, without credentials) to `PostgresCoreConfig`, for tools that show the connection.
- `findRows` moved from `inspector.foreignKeys` to the adapter, next to the new `findDuplicates`.
- Added `readRows`, with which `datrix migrate` checks and converts existing values when a field changes its type.
- Added `inspector.getEnumChecks()`, with which `datrix doctor` finds outdated constraints of enum fields.
- Declares `migrationLevel: 3`; the new `@datrix/core` refuses to migrate with older versions of this package.
- Added `inspector.getNullableColumns()` for `datrix doctor`.
- **Fixed:** `json` fields take every JSON value. Strings such as `"text"` were refused, and `"1"` or `"true"` came back as a number or boolean. Drivers must return `json` and `jsonb` columns parsed, as `pg`, `postgres.js` and Neon do.
- **Fixed:** a default of a `json` or `array` field with an apostrophe in it broke `CREATE TABLE`.
- **Fixed:** `datrix import` into an empty database failed with `relation "_datrix" does not exist`.
- **Fixed:** after an enum field or its table was renamed, a changed list of values kept the old constraint, so that new values were refused.
- **Fixed:** a shorter `maxLength` cut existing values that are longer. `datrix migrate` finds them before anything is changed.
- **Fixed:** indexes and constraints of tables and fields with long names could not be created, because their generated names were longer than 63 characters.
- **Fixed:** a connection whose `BEGIN`, `COMMIT` or `ROLLBACK` failed went back to the pool, possibly with an open transaction. Now it is closed: `PgConnection.release()` is called with `true`. `rollback()` after a failed `commit()` does nothing instead of running on a connection that may be in use again.

## 0.3.2

### Patch Changes

- **Fixed:** index changes on existing tables are now recorded in `_datrix`. Before, every following migration repeated them. This could fail with `relation "idx_..." already exists`.
- **Fixed:** relations added to an existing table now get their `FOREIGN KEY` constraint, and changes to `onDelete`, `onUpdate` or the target model replace it.
- Generated index names are kept when a table is renamed, so the index can still be dropped later.
- Added `inspector` (real columns, indexes and foreign keys) for `datrix doctor` and the data check of `datrix migrate`.
- Declares `migrationLevel: 2`; `@datrix/core` 0.3.2 refuses to migrate with older versions of this package.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): uuid ids and foreign keys map to `UUID`, uuid ids are kept from `RETURNING`, and import skips sequence resets for uuid tables.
- Fixed import failing on tables with mixed-case names (e.g. junction tables): the sequence reset now passes a quoted identifier to `pg_get_serial_sequence`.

## 0.2.1

### Patch Changes

- Implemented the `upsert` query type with `INSERT ... ON CONFLICT DO UPDATE` (requires `@datrix/core` 0.2.2).

## 0.2.0

### Minor Changes

- Fixed `$icontains`, LIKE metacharacter escaping, `integer: true` column typing, and table-qualified ORDER BY/GROUP BY (fixes ambiguous-column errors under populate joins).
- Fixed COUNT overcounting with relation-WHERE joins, `renameTable` stale schema metadata, and connection leaks in the transaction lifecycle.
- Fixed UPDATE/DELETE with relation-WHERE joins (id-subquery translation replaces the broken JOIN→FROM/USING rewrite).
- Fixed `select: undefined` refetch crashes, batched-strategy populate `where`/`orderBy`, and hasOne row duplication (correlated subquery instead of JOIN+GROUP BY).
- Added per-relation `limit`/`offset` support via window functions; self-referential manyToMany populate now resolves junction FKs from the schema.
- Added `modifyColumn` support for TYPE/NOT NULL/DEFAULT/UNIQUE changes and enum CHECK constraints.
- Scoped export/import to datrix-managed tables, escaped identifiers in the exporter/importer, and wrapped import in a transaction.
- Removed dead lateral-join/aggregation code paths; gated debug SQL logging behind an explicit env var.

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
