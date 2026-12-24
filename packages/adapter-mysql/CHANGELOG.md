# @datrix/adapter-mysql

## Unreleased

### Patch Changes

- **Fixed:** TypeScript asked for `database`, `user` and `password` next to `connectionString`. `adapter.config` has the type `ResolvedMySQLConfig`.
- `nulls` in `orderBy` no longer keeps MySQL from using an index if it asks for the default position or the field is required.
- **Fixed:** populated records had an additional `_fk` field with a nested `populate`, `where`, `orderBy`, `limit` or `offset`, and a nested `belongsTo` relation was missing instead of `null` if no record had one.
- **Fixed:** a foreign key that is in `select` was missing if its relation was populated.
- **Breaking:** new tables respect case and accents in `$eq`, `$ne`, `$in`, `$nin`, `groupBy` and `unique`, as on the other databases (collation `utf8mb4_0900_as_cs`, on MariaDB `utf8mb4_uca1400_nopad_as_cs`). Convert existing tables with `datrix doctor --fix`.
- **Breaking:** MariaDB 10.11 or newer is needed.
- **Breaking:** `$ilike`, `$icontains`, `$istartsWith`, `$iendsWith` and `$regex` with the `i` flag respect accents, as on the other databases.
- New option `collation` for the rules of a language, e.g. `utf8mb4_tr_0900_as_cs`.
- **Fixed:** a changed column lost a collation that was set by hand.
- **Fixed:** connections stayed open when `connect()` failed.
- **Breaking:** `$ne`, `$nin`, `$notContains` and `$not` on a field also find records without a value, as on MongoDB and json. Add `$notNull: true` to leave them out. A null in the list of `$in` or `$nin` stands for "no value"; `$nin` with a null found nothing before.
- **Fixed:** `$eq` and `$ne` on `json` and `array` fields never found an equal value on MySQL, and depended on spaces on MariaDB.
- **Breaking:** `$not` around a filter on a relation also finds records without a related one, and a null check on a related record no longer finds them, as on MongoDB and json. `{ $not: { team: 5 } }` includes records without a team, `{ team: { motto: null } }` does not.
- **Fixed:** `unique: true` was not enforced when it was added to an existing field, and stayed when it was removed. Run `datrix doctor --fix` to create missing indexes.
- **Fixed:** filters on the id of a `hasOne` or `hasMany` relation (`{ posts: { id: 1 } }`) looked for the foreign key in the wrong table.
- **Fixed:** filters that lead to the same model again (`{ parent: { parent: { name: "x" } } }`) failed with a duplicate table name.
- **Fixed:** conditions of `$and` on the same `hasMany` or `manyToMany` relation had to match the same related record, so `{ $and: [{ tags: { name: "a" } }, { tags: { name: "b" } }] }` found nothing. Now it finds records with both, as on MongoDB and json.
- Filters on relations are written as `EXISTS` instead of `LEFT JOIN` with `DISTINCT`.
- New operators `$istartsWith` and `$iendsWith`, which ignore case.
- Filters for records with or without a related `hasOne` record: `{ profile: { $null: true } }`, also in `update`, `delete`, `count` and the `where` of `populate`.
- `findRows` moved from `inspector.foreignKeys` to the adapter, next to the new `findDuplicates`.
- Added `readRows`, with which `datrix migrate` checks and converts existing values when a field changes its type.
- Added `inspector.getEnumChecks()`, with which `datrix doctor` finds outdated constraints of enum fields.
- Declares `migrationLevel: 3`; the new `@datrix/core` refuses to migrate with older versions of this package.
- Added `inspector.getNullableColumns()` for `datrix doctor`.
- **Fixed:** `json` fields take every JSON value. MySQL refused numbers, booleans and strings, and on MariaDB `"1"` came back as `1` and `true` as `1`.
- **Fixed:** a changed list of enum values was not applied to the `CHECK` constraint, so that new values were refused by the database. `datrix doctor --fix` corrects tables where this happened.
- **Fixed:** renaming an enum field or its table and changing the values afterwards kept the old constraint; on MySQL the rename itself failed.
- `string` fields without `maxLength` can have a `default`.
- **Fixed:** indexes and constraints of tables and fields with long names could not be created, because their generated names were longer than 64 characters.
- **Fixed:** `affectedRows` of a `delete` left out matching records that a cascade of the same statement removed first. Tables that can cascade to themselves are counted before the delete.
- **Fixed:** a connection whose `BEGIN`, `COMMIT` or `ROLLBACK` failed went back to the pool, possibly with an open transaction. Now it is closed, also if `datrix import` cannot turn foreign key checks on again. `rollback()` after a failed `commit()` does nothing instead of running on a connection that may be in use again.

## 0.3.2

### Patch Changes

- **Fixed:** index changes on existing tables are now recorded in `_datrix`. Before, every following migration repeated them. This could fail with "Duplicate key name".
- **Fixed:** relations added to an existing table now get their `FOREIGN KEY` constraint, and changes to `onDelete`, `onUpdate` or the target model replace it.
- Generated index names are kept when a table is renamed, so the index can still be dropped later.
- Added `inspector` (real columns, indexes and foreign keys) for `datrix doctor` and the data check of `datrix migrate`.
- `dropIndex` tolerates an index that is already gone, and keeps a plain index where a foreign key needs one.
- Declares `migrationLevel: 2`; `@datrix/core` 0.3.2 refuses to migrate with older versions of this package.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): uuid ids and foreign keys map to `CHAR(36)`, inserted ids are read from the data instead of `insertId`, and import skips `AUTO_INCREMENT` resets for uuid tables.
- Fixed object/array `default` values on JSON columns failing on MariaDB (`CAST(... AS JSON)` is MySQL-only); they now render as a parenthesized JSON string literal, which works on MySQL 8.0.13+ and MariaDB 10.2+.

## 0.2.1

### Patch Changes

- Implemented the `upsert` query type with `INSERT ... ON DUPLICATE KEY UPDATE` (requires `@datrix/core` 0.2.2). MySQL matches on any unique key of the table, not only the `conflictOn` target.

## 0.2.0

### Minor Changes

- Fixed `$icontains`, LIKE metacharacter escaping, populate `orderBy` `NULLS FIRST/LAST` (invalid MySQL syntax), and LIMIT/OFFSET bound as DOUBLE params.
- Fixed savepoints using the prepared-statement protocol, connection leaks in the transaction lifecycle, and COUNT overcounting with relation-WHERE joins.
- Fixed `renameTable` stale schema metadata, referential-action mapping (`noAction`/`setDefault`), and FK constraint error codes.
- Fixed import's `FOREIGN_KEY_CHECKS` toggling the wrong pooled connection, and identifier escaping in the exporter/importer.
- Scoped export/import to datrix-managed tables; migration DDL implicit-commit is now tracked and surfaced as a partial-rollback error.
- Added per-relation `limit`/`offset` via window functions; batched-strategy populate `where`/`orderBy` now applies to belongsTo/hasOne.
- Added date/DECIMAL type conversion on read (`decimalNumbers: true` + schema-driven date coercion) and case-sensitive LIKE via binary collation.
- Fixed TEXT column defaults/uniques, JSON/array column defaults, `modifyColumn` dropping constraints, and enum CHECK constraints.
- Removed the never-actually-lateral "lateral-joins" strategy in favor of batched queries; self-referential manyToMany populate now resolves junction FKs from the schema.

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
