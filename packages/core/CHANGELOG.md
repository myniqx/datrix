# @datrix/core

## 0.4.0

### Minor Changes

- **Breaking:** queries refuse the generated foreign key of a relation (`authorId` for `author`) with `INVALID_FIELD`, in `where`, `orderBy`, `select`, data, `conflictOn` and `update`. Use the relation: `{ author: 5 }`. `indexes` and `groupBy` still take the column, and one the schema declares itself stays a field.
- **Breaking:** removed the config options `dev` and `migration.directory`, `getDevConfig()` and the type `DevConfig`. They had no effect. Set `DATRIX_DEBUG=1` to log queries.
- **Fixed:** `permission`, `sensitive` and `description` of a `file` field were lost, so that `@datrix/api` did not enforce its permissions.
- **Breaking:** removed the option `schema` of `json` fields. It had no effect; the content is not validated.
- **Breaking:** removed the schema options `timestamps` and `softDelete` from `SchemaDefinition`. They had no effect: `createdAt` and `updatedAt` are always added, and a soft delete needs a plugin.
- **Breaking:** `orderBy` takes records without a value for the lowest value on every database: first with `asc`, last with `desc`. This changes PostgreSQL and json; `nulls` still sets another position.
- **Breaking:** `orderBy` on `json` and `array` fields is refused.
- Records with equal sort values are ordered by id, in the direction of the last field, so that pages do not repeat or skip records.
- The doctor finds indexes of older versions that do not serve `orderBy` on PostgreSQL and MongoDB, and creates them again. `MigrationSession.findOutdatedIndexes()` lists them; adapters support it with `inspector.getSortIndexes`.
- **Breaking:** unlinking a `hasOne` / `hasMany` record whose foreign key is required fails with `VALIDATION_FAILED` on every database, and `disconnect: true` on `hasMany` / `manyToMany` is refused instead of ignored.
- **Breaking:** nested `update` and `delete` only reach records that are linked to the written record, before or by the same write. Any other id fails with `RECORD_NOT_FOUND` instead of changing records of other parents.
- **Breaking:** `connect`, `set` and the short forms with a missing id on `hasOne` / `hasMany` fail with `ADAPTER_FOREIGN_KEY_CONSTRAINT`, as on the other relations. Nothing was linked before, and `set` removed the old links.
- **Fixed:** relation writes: `{ delete: true }` and `{ id }` were refused, the same id twice in a `manyToMany` list failed, `set` lost `connect`, `create` with `disconnect: [id]` on `belongsTo` lost the new record, and an empty `connect` cleared the link.
- **Fixed:** required relations can be created together with the record, from both sides. A required parent can be replaced and deleted in one update without losing the record.
- **Fixed:** `updateMany` that matches nothing no longer writes related records, and `upsert` writes relations to an existing record when they are the only fields to update.
- **Fixed:** dot paths of `populate` that start with the same relation replaced each other, and `select: "name"` left the field out.
- **Fixed:** an unknown operator in `where` was refused with `INVALID_VALUE` and no list of the operators. It is `INVALID_OPERATOR` now.
- **Fixed:** `{ team: 5, teamId: { $ne: 3 } }` in one `where` lost one of the conditions.
- The doctor finds tables of older versions on MySQL / MariaDB that ignore case and accents, and converts them. `MigrationSession.findOutdatedText()` lists them; adapters support it with `inspector.textComparison`.
- **Breaking:** `$startsWith` and `$endsWith` are case-sensitive on every database. PostgreSQL and MongoDB ignored case. Use the new `$istartsWith` and `$iendsWith` for that.
- **Breaking:** on SQL databases, `$ne`, `$nin`, `$notContains` and `$not` on a field also find records without a value, as on MongoDB and json. See the release notes.
- **Breaking:** a null check on only the id of a `hasOne` relation (`{ profile: { id: null } }`) means "without a related record", as on `belongsTo`. It found nothing.
- **Fixed:** the foreign key column of a relation depended on the order of the schemas. A `hasMany` defined before a required `belongsTo` made the column optional with `onDelete: "setNull"` instead of required with `"cascade"`, and a `hasOne` could lack its unique constraint. Existing projects can get a migration from this.
- **Fixed:** schemas whose foreign keys form a circle could not be created or dropped on SQL databases, e.g. a schema with both a single and a multiple file field.
- **Fixed:** renaming a model left the foreign key of its junction tables with the old name, and the next migration failed or offered to drop it. Junction tables, their columns and foreign keys named after a model for `hasMany` / `hasOne` are now renamed with it, and projects left halfway are completed. An `AmbiguousChange` that follows from another one names the tables in `follows` and is answered with it.
- **Fixed:** renaming both models of a `manyToMany` relation, or one related to itself, dropped the junction table.
- Other changes of a renamed table are part of the same migration instead of the next one. They can add to `session.ambiguous` after an answer was given.
- **Fixed:** on SQL databases, renaming a relation field along with its foreign key failed with "column does not exist".
- **Fixed:** new tables can refer to a table that is renamed in the same migration.
- **Fixed:** tables are dropped in the order their foreign keys allow. A drop that fails now fails the migration instead of being ignored.
- **Fixed:** `disconnect` on `hasOne` and `hasMany` also unlinked records that belong to another parent. `set` and `connect` no longer clear links that stay, which failed for required relations.
- **Fixed:** the filters `{ profile: 5 }`, `{ profile: null }`, `$null` and `$notNull` on a `hasOne` relation looked for the foreign key in the wrong table and failed. They are refused with an adapter older than this version.
- **Fixed:** `select` on a junction table asked for timestamps it does not have.
- Migrations look for duplicates before a field or index becomes unique, on every database, and stop with the values and their rows. New conflict kind `"duplicate"` in `findDataConflicts()`.
- `findDataConflicts()` finds rows that do not fit a new or changed relation on MongoDB and json too. Before, a relation could become required there while rows had no value, and `apply()` and `migration.auto` went through; now they throw until the conflict is resolved.
- `findDataConflicts()` finds rows without a value for a field that becomes required (kind `"missing_value"`), resolved with one value for all of them: `resolveDataConflict(conflict, "fill", value)`. Before, PostgreSQL failed halfway, MySQL wrote values such as `''` and `0` into new columns, and MongoDB and json left the rows without one. `apply()` and `migration.auto` throw until it is resolved. A fixed `default` is written without asking, now also when an optional field becomes required.
- The value for empty rows is checked against unique fields and indexes, including those over several fields. **Fixed:** a new field with a `default` in a unique index over several fields was not checked.
- `findDataConflicts()` finds values that do not fit when a field changes its type, loses enum values or gets a shorter `maxLength` (kind `"unfit_value"`, id `values:<table>.<column>`), resolved with `"set_null"` for optional fields. Values that fit are converted by core, with the same result on every database. Before, SQL databases converted them in their own way or failed halfway, MongoDB and json left them as they were.
- `diagnose()` finds enum columns whose constraint does not match the recorded values (check `enum-values`), and `fixIssues()` replaces it. Adapters support it with `inspector.getEnumChecks` and `replaceEnumCheck` of `modifyColumn`.
- New init option `skipAutoMigration`: connects without applying migrations in spite of `migration.auto`. `datrix panel` uses it when it loads the config again.
- `SchemaRegistry`, `SchemaRegistryError` and `validateField` are exported.
- Added `maskAnswer`, and the operation description `fillColumn`.
- `diagnose()` finds unique fields the database does not enforce, and `fixIssues()` creates the index. On MongoDB and json it finds links to missing records.
- `diagnose()` finds unique indexes that let only one row have no value (`PhysicalIndex.emptyAsValue`), and `fixIssues()` creates them again. `findUnenforcedUnique()` marks them with `refusesEmpty`.
- Added `MigrationSession.findUnenforcedUnique()`: unique fields and indexes the database does not enforce, found without reading any rows. For tools that would otherwise report a database as up to date.
- `apply()` throws a `MigrationFailedError` with the result of each operation when the database refuses a change. Results of successful migrations have `operations` too.
- `getPlan()` includes the data transfers between foreign keys and junction tables.
- Added the schema option `display` (`label`, `image`), which tools that show data use to present a record. It is checked when Datrix starts (`INVALID_DISPLAY`) and never causes a migration. `parseDisplayTemplate` and `getTemplateOrigin` read it.
- Added the field option `sensitive`, which tools that show data use to mask a value. It never causes a migration.
- Added `ambiguousQuestion`, `conflictQuestion`, `answerAmbiguous`, `answerConflict`, `describeOperation` and `suggestsStructureMismatch` for tools that run migrations.
- Added the optional `checkLinks` to `IUpload`.
- Added `buildRelationExists` and `buildFieldCondition` for SQL adapters: the condition of a filter on a relation, and of an operator on a column including records without a value.
- Adapter contract: `migrationLevel` 3. Adapters enforce `unique` in every operation that creates or changes a column, handle `setUnique` and `fillForeignKey`, and implement `findDuplicates`, `findRows` (moved from `inspector.foreignKeys`) and `readRows`. `beginMigrate()` and `diagnose()` refuse older adapters; queries still work.
- `diagnose()` finds rows without a value in required fields and relations. They have to be corrected by hand; `emptyField` of the issue names the field.
- Adapters can offer `inspector.getNullableColumns()`, so that columns with NOT NULL are not searched for empty rows.
- **Fixed:** `$and`, `$or` and `$not` with something else than condition objects, e.g. `{ $not: null }`, fail with `INVALID_VALUE` instead of a `TypeError`.
- **Fixed:** `limit` and `offset` that are negative or no whole number are refused on every database. The json adapter and MongoDB took them.
- **Fixed:** `populate` with 6 levels was refused by the database adapters only, not by json; the limit of 5 now applies everywhere.
- A missing filter in `findOne`, `updateMany` and `deleteMany` is refused with an error that says so.
- `orderBy` with `groupBy` or `distinct` takes only fields that are grouped or selected, on every database. MariaDB, MongoDB and json accepted others in some queries and sorted by an arbitrary record.
- Fewer queries for relation writes: `update` and `updateMany` write the foreign keys of `belongsTo` relations with the record or in one update for all records, instead of one per record. `hasOne` / `hasMany` records that are created with a required foreign key are not linked a second time. `connect` on `manyToMany` is one `upsert` instead of a query and an insert.
- Added `noReturning` to `QueryUpsertObject`: adapters need not read the ids back.
- **Fixed:** changing the `tableName` of a schema was taken for a renamed junction table if both names have an underscore and a part in common, e.g. `old_items` and `new_items`, and the migration failed with "Table already exists".
- **Breaking:** Datrix refuses to start when two schemas use the same table (`DUPLICATE_TABLE_NAME`), or when two `manyToMany` relations that are not the two sides of one share a junction table (`JUNCTION_TABLE_COLLISION`), e.g. `tags` and `featuredTags` to the same model without `through`. Their links were mixed.
- **Breaking:** an empty string for a number or an id in `where` fails with `COERCION_FAILED`. It was taken for 0.
- **Breaking:** fields that are `undefined` in the data of `update`, `updateMany`, `upsert` and `upsertMany`, or that a hook sets to `undefined`, keep their value. They were overwritten with null. Use `null` to remove a value.
- Added the schema hook `beforeCount` for `count` and `countMany`. `beforeFind` does not run for them.
- **Fixed:** `noReturning` had no effect on `create`, `createMany`, `upsert` and `upsertMany`. After hooks get only the ids with it.
- **Fixed:** calls that came in while `migration.auto` was running could query tables that did not exist yet. They wait now.
- **Fixed:** after the config function threw once, every later call failed with the same error. After `shutdown()`, a project with plugins could not be started again, and a plugin that failed to shut down left the connection open.
- **Fixed:** a commit that failed was followed by a rollback on a connection that was already released, and a failed rollback hid the original error.
- **Fixed:** field names such as `constructor` and `toString` were accepted in data and queries without being in the schema.
- **Fixed:** `{ id: undefined }` in `where` fails with `INVALID_VALUE` instead of a `TypeError`.
- Validation errors of `pattern` and custom validators no longer contain the value, which can be a password.
- Fewer queries for `manyToMany`: the links of all records are written together, and nothing is deleted for new records. Writes that match nothing do not read or delete anything afterwards.
- For a `delete`, adapters return the number of records that matched in `metadata.affectedRows`, including those a cascade of the same statement removed first.

## 0.3.2

### Patch Changes

- **Fixed:** index changes and relations on existing tables. The differ now detects changed foreign key references and drops an index before recreating it; adapters record index changes and maintain the constraint (requires `@datrix/adapter-*` 0.3.2).
- **Fixed:** changing the model of a relation with `drop_and_recreate` kept the old column values; renaming a table used the model name instead of `tableName`; a failed rollback hid the original migration error.
- Added `MigrationSession.findDataConflicts()` / `resolveDataConflict()`: finds rows that do not fit a new or changed relation before anything is changed. `apply()` (and `migration.auto`) throws while a conflict is unresolved.
- Added `diagnose(datrix)` and `fixIssues(issues, options)`, the API behind `datrix doctor`: compare columns, indexes and foreign keys with the structure recorded in `_datrix`.
- Adapter contract: added `migrationLevel`, the optional `inspector`, and the `addMetaIndex`, `dropMetaIndex`, `setForeignKey` and `fillForeignKey` alter operations. `beginMigrate()` and `diagnose()` refuse adapters below level 2; queries still work.

## 0.3.1

### Patch Changes

- **WHERE typing:** scalar fields whose type equals `DatrixId` (string fields in uuid mode, number fields in int mode) were taken for relations and required a nested WHERE. Scalars are now resolved before the relation check.
- **Untyped results:** calls without a generic that pass a WHERE or options (`datrix.findOne("post", { slug })`) inferred `T` from that argument and returned `DatrixEntry`, so fields were not accessible. WHERE/options parameters are now `NoInfer`, and untyped calls return `DatrixRecord` on `datrix` and `datrix.raw` alike.
- **Typed field lists now match what the query builder accepts:** `select`, `orderBy`, `groupBy` and upsert `conflictOn` / `update` take scalar fields only (relations were accepted by the types and rejected at runtime); `populate` takes relation fields only. Populate dot notation (`"posts.comments"`) now type-checks, with the first two segments checked against the relation graph; `orderBy` inside populate accepts every `OrderByClause` form and is checked against the related model.
- Added the `ScalarFieldKeys`, `RelationFieldKeys`, `RelatedEntity` and `ScalarFieldList` helper types.
- Type-tests (`packages/core/type-tests`, `pnpm type-test`) compile queries against generated-style models in both id modes, typed and untyped.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Added `idType: "int" | "uuid"` to `defineConfig` (default `"int"`). In uuid mode every user schema's `id`, foreign key and junction column is a `uuid`; core generates UUID v7 ids before insert (creates, upserts, junction links, migration data transfers), never the database. Internal `_datrix` schemas always keep integer ids. `int` mode produces byte-for-byte the previous schema definitions, so existing projects see no migration diff.
- Added the `DatrixId` type and `DatrixRegister` module augmentation (emitted by `datrix generate types` in uuid mode); public APIs (`DatrixEntry.id`, relation refs, `findById`/`update`/`delete`, `QueryContext.createdIds`) use `DatrixId`.
- Added the `uuid` field type (canonical lowercase UUID); relation id shortcuts accept integer or uuid ids. The query builder canonicalizes relation ids and `where` values per target schema id kind (numeric coercion for int, lowercase for uuid) and rejects ids of the wrong kind.
- Added `parseIdParam(segment, schema)` for parsing path ids per schema id kind.
- UUID v7 ids are monotonic within the same millisecond (RFC 9562 counter), so ordering by `id` follows insertion order.
- Added the idType migration: switching `idType` on an existing database is detected from the stored schema snapshot and applied via `MigrationSession.applyIdTypeChange` (export → id/FK/junction rewrite in creation order → import). It is refused when combined with other schema changes.
- **Schema defaults are now applied by the executor:** on create (`create`, `createMany`, nested relation creates, raw mode, and the insert path of `upsert`), fields the caller did not provide get their `default` **before** validation. Previously a `required` field with a `default` was rejected as missing, and defaults only existed as DB-level `DEFAULT`. Only `undefined` is filled — an explicit `null` is kept — and updates (including the conflict path of `upsert`) never re-apply defaults. Defaults are validated like any other value.
- Function defaults (`default: () => value`) are now called once per row; previously they were silently dropped (adapters cannot express them in DDL). Object/array defaults are cloned per row.

## 0.2.2

### Patch Changes

- Added `upsert(model, data, { conflictOn, update? })` and `upsertMany(...)` on `datrix`, `datrix.raw` and `tx`: inserts rows, or updates the row matching `conflictOn` with the incoming values. `update` limits the overwritten fields; `update: []` leaves matched rows (and their relations) untouched.
- `conflictOn` must be a `unique: true` field or exactly the fields of a unique index; every row must set it, rows may not conflict with each other in one batch, and `update` fields must be set in every row (query builder errors otherwise). Rows are validated as creates.
- Added `beforeUpsert` / `afterUpsert` schema hooks (`afterUpsert` receives the records split into `created` / `updated`); create/update hooks do not fire for upserts.
- Adapter contract: new `upsert` QueryObject type; adapters return one `{ id }` per row and the inserted ids in `metadata.insertIds`.
- Added `QueryContext.createdIds`: the ids of the records inserted by a create or upsert, set before plugin `onAfterQuery` and schema after-hooks run (`undefined` in before-hooks and for find/count/update/delete). `afterUpsert`'s `created` / `updated` split is derived from it.
- README: added the Transactions section.

## 0.2.1

### Patch Changes

- Added `datrix.transaction(fn, options?)` for running CRUD operations atomically: commits when `fn` resolves, rolls back when it throws. Works on every adapter through the existing `Transaction` contract; nested transactions are not supported.
- Added `tx.rollback()` for intentional rollback (`transaction()` rejects with `DatrixTransactionRollbackError`); a failed operation aborts the transaction even if its error is caught (`TRANSACTION_ABORTED`), and using `tx` after it finished throws `TRANSACTION_CLOSED`.
- Added `tx.afterCommit()` / `context.afterCommit()` to defer side effects until commit (dropped on rollback). Callback errors are logged and forwarded to the new `onAfterCommitError` plugin hook and the `onAfterCommitError` transaction option; they never fail the committed operation.
- Added `context.crud` to `QueryContext`: CRUD bound to the current session, so queries from hooks join the caller's transaction (`context.datrix` still runs outside it).
- Executor now runs on an internal session (`AdapterSession` / `TransactionSession`) instead of the adapter directly; standalone writes keep their per-operation transaction.

## 0.2.0

### Minor Changes

- Fixed query builder validation gaps: `clone()`/`reset()` state leaks, unvalidated `orderBy`/`groupBy`/`having`, silent `NaN`/`0` id coercion, dropped relation-array inputs, `populate: { rel: false }` behaving like `true`, and unbounded dot-notation populate depth.
- Added `UPDATE` without WHERE guard (matches the existing `DELETE` guard); enforced number-only ID policy consistently across builder/executor/validator.
- Fixed nested-update relations re-creating child records once per matched row instead of once per update; fixed post-write refetch crashing on `select: undefined`.
- Fixed self-referential manyToMany junctions (`friends`-style relations) generating colliding FK column names.
- Fixed `onCreateQueryContext` plugin failures failing open instead of aborting the query.
- Fixed self-referential hasOne/hasMany losing their FK field, FK-name collisions between multiple relations to the same model, and junction FK `references.table` ignoring custom `tableName`.
- Added `tableName → modelName` index for O(1) lookups; fixed schema-extension registration, retry-after-failed-init, and adapter `connect()` ordering.
- Added `countMany`/`groupBy`/`having`/`distinct` query API with builder-level validation.
- Fixed regex `pattern` validation statefulness, string-ID/number-ID inconsistency across validator layers, discarded validator output, falsy-value FK fallback, and `Infinity` passing number validation.
- Fixed migration differ false positives (reference-equality comparison of `pattern`/`items`/`default`, `required`/`unique` normalization), `renameTable` running post-commit, junction data-transfer FK name mismatches, and non-executable generated `dataTransfer` stubs.
- Added `hasOne` hidden FK `unique: true` constraint so adapters can enforce one-to-one at the DB level.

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

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
