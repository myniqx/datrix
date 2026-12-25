# @datrix/adapter-mongodb

## 0.4.0

### Minor Changes

- Added `inspector.getSortIndexes()`, with which `datrix migrate` finds indexes that `datrix doctor --fix` should replace.
- New option `collation` for the collections Datrix creates, to sort text by the rules of a language, e.g. `{ locale: "tr" }`. Options that make different texts equal are refused.
- Entries in `indexes` without `unique` end with the id, so that they serve `orderBy`. `datrix doctor --fix` replaces existing ones.
- **Fixed:** nested `populate`: `hasOne` and `hasMany` were empty if the relation back to the parent was populated below them, and foreign keys that were not asked for were in the result.
- **Fixed:** `limit: 0` in `populate` failed, and `nulls` in `orderBy` was ignored.
- **Fixed:** a foreign key that is in `select` was missing if its relation was populated in a nested `populate`.
- **Fixed:** a link to a missing record fails with `ADAPTER_FOREIGN_KEY_CONSTRAINT` instead of `ADAPTER_QUERY_ERROR`.
- **Fixed:** the package had no type declarations although its `package.json` pointed to them.
- **Breaking:** `$startsWith` and `$endsWith` are case-sensitive, like on the other databases. Use the new `$istartsWith` and `$iendsWith` to ignore case.
- **Fixed:** several operators on one field could replace each other: `{ $ne: 1, $notNull: true }` ignored the 1. `$and` next to a field with several patterns replaced some of them.
- **Fixed:** `{ team: { id: { $in: [5, null] } } }` also found records without a team, unlike the other databases.
- **Fixed:** `unique: true` was not enforced. Every unique field now gets a unique index, which any number of documents without a value fit into. Run `datrix doctor --fix` for existing collections.
- **Fixed:** a unique entry in `indexes` allowed only one document without a value. As in SQL, documents without a value in one of the fields are no longer compared. Run `datrix doctor --fix` for existing collections. Indexes on required fields only do not change.
- **Fixed:** renaming a column of a unique index failed with a duplicate key error.
- **Fixed:** null checks on `json` and `array` fields also matched lists that contain null, and their negation left them out.
- **Fixed:** filters on the id of a `hasOne` or `hasMany` relation (`{ posts: { id: 1 } }`) looked for the foreign key in the wrong table.
- **Fixed:** the `where` of `populate` refused filters on relations.
- **Fixed:** `$ne` and `$nin` on the id of a `belongsTo` relation (`{ team: { id: { $ne: 5 } } }`) also found records without a related one, unlike the other databases.
- Filters for records with or without a related `hasOne` record: `{ profile: { $null: true } }`, also in `update`, `delete`, `count` and the `where` of `populate`.
- **Fixed:** `$endsWith` also matched text followed by a line break.
- Added `findDuplicates`, `findRows` and the `fillForeignKey` operation for the data checks of `datrix migrate` and `datrix doctor`.
- Added `readRows`, with which `datrix migrate` checks and converts existing values when a field changes its type.
- Declares `migrationLevel: 3`; the new `@datrix/core` refuses to migrate with older versions of this package.
- **Fixed:** `affectedRows` of a `delete` left out matching records that a cascade of the same statement removed first.
- **Fixed:** the session stayed open when a commit or rollback failed.
- **Fixed:** a field called `toString` or `constructor` that has no value was not taken for empty.

## 0.3.2

### Patch Changes

- **Fixed:** index changes on existing tables are now recorded in `_datrix`. Before, every following migration repeated them.
- `dropIndex` tolerates an index that is already gone; generated index names are kept when a collection is renamed.
- Added `inspector` (real indexes) for `datrix doctor`.
- Declares `migrationLevel: 2`; `@datrix/core` 0.3.2 refuses to migrate with older versions of this package.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): uuid collections skip id counters; foreign-key checks and `onDelete` follow uuid foreign keys; import skips counter resets for uuid tables.

## 0.2.1

### Patch Changes

- Implemented the `upsert` query type with `bulkWrite` `updateOne` + `upsert: true` (requires `@datrix/core` 0.2.2).

## 0.2.0

### Minor Changes

- Fixed `$icontains`, `$exists`/`$notNull` semantics, and multiple pattern operators on the same field silently overwriting each other.
- Fixed relation-shortcut WHERE conditions silently vanishing, and unvalidated field/operator keys reaching MongoDB (`$where` injection).
- Fixed `select: undefined` hidden-column leakage, populated-refetch losing scalar fields, and hasOne `$unwind` row duplication.
- Fixed DELETE returning no rows, `limit: 0` with populate, nested-relation WHERE on `id` dropping conditions, and `renameTable` stale schema metadata.
- Fixed `alterTable` not honoring its transaction session, `getNextIds` upsert races, and infinite recursion on cyclic cascade deletes.
- Added `distinct`/`groupBy`/`having` support via aggregation pipeline; per-relation `limit`/`offset` now windows in-memory per parent.
- Added nested-relation filter resolution (and rejection with a clear error) for populate-level `where`.
- Scoped export/import to datrix-managed collections with staged/atomic rename-based import.
- Gated debug logging behind an explicit env var; removed dead code.

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
