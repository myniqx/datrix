# @datrix/cli

## 0.4.0

### Minor Changes

- Added `datrix panel`, which starts the local web panel of `@datrix/panel`. It runs in a process of its own, so that it can load a changed config again while the link stays the same. Loading it again does not apply migrations, also with `migration.auto`.
- `datrix doctor` finds tables on MySQL / MariaDB that ignore case and accents, and `--fix` converts them. `datrix migrate` points to it when nothing is left to migrate, also as `outdatedText` with `--dry-run --json`.
- `datrix migrate` points to `datrix doctor` when nothing is left to migrate but indexes of an older version make sorting slow on PostgreSQL or MongoDB, also as `outdatedIndexes` with `--dry-run --json`.
- **Fixed:** `jiti`, which loads `datrix.config.ts`, was not a dependency. In a clean install the commands failed with "Cannot find package 'jiti'" unless another package brought it.
- `datrix migrate` stops before changing anything when a field or index becomes unique and rows share a value; the values and their rows are listed, also with `--dry-run --json`.
- `datrix migrate` asks about empty required relations and links to missing records on MongoDB and json too, and `datrix doctor` finds such links there.
- `datrix migrate` asks for a value when a field becomes required and rows have none, on every database: `--resolve "items.status=value:draft"`. A fixed `default` is used without asking.
- `datrix migrate` checks existing values when a field changes its type, loses enum values or gets a shorter `maxLength`, and converts them the same way on every database. Values that do not fit stop it before anything is changed; in optional fields they can be cleared: `--resolve "values:items.price=set_null"`.
- `datrix doctor` finds enum fields whose constraint in the database is outdated or missing, and replaces it with `--fix`.
- `datrix migrate` points to `datrix doctor` when nothing is left to migrate but a unique index is missing in the database, also with `--status` and as `unenforcedUnique` with `--dry-run --json`. The exit code stays `0`.
- `datrix migrate` needs only one answer for a renamed model. The plan lists what is renamed.
- `datrix doctor` finds unique indexes on MongoDB that allow only one document without a value, and `--fix` creates them again. `datrix migrate` points to it; in `unenforcedUnique` they have `refusesEmpty: true`.
- `datrix doctor` finds `unique` fields the database does not enforce, and creates the index with `--fix`.
- The plan of `--dry-run --json` includes data that moves between foreign keys and junction tables.
- `datrix doctor` finds rows without a value in required fields. `--fix` does not fill them, so it exits with `1` until they are corrected.
- **Fixed:** archives exported from the json adapter could not be imported into MySQL, and those from MongoDB not into SQL databases.
- **Fixed:** strings such as `"1"` in `json` fields became a number after export and import.

## 0.3.2

### Patch Changes

- Added `datrix doctor`: finds columns, indexes and foreign keys that differ from the records in `_datrix`. `--fix` repairs them, `--null-orphans` also clears foreign keys pointing at missing records. Exits with `1` while problems are left.
- `datrix migrate` checks existing rows before changing anything and asks how to correct the ones that do not fit (`NULL`, one existing record, or cancel).
- Added `--resolve "<id>=<answer>"` (repeatable) to answer migration questions without a terminal, and `--dry-run --json` to list them with their possible answers.
- `migrate` points to `datrix doctor` when the database does not match Datrix's records.

## 0.3.1

### Patch Changes

- `datrix generate types` emits `XRelationUpdate` as a type alias instead of an interface. Interfaces have no implicit index signature, so `CreateXInput` / `UpdateXInput` did not satisfy the input constraint of `create<X, CreateXInput>()` / `update<X, UpdateXInput>()`. Regenerate your types after upgrading.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0): `generate types` emits the `DatrixRegister` augmentation in uuid mode and types uuid fields as `string`.
- `datrix migrate` handles an `idType` switch: it refuses to combine it with other schema changes, writes a zip backup and an old → new id mapping file, then converts the database.
- Fixed file import resolving record ids with `Number()`, which broke media relinking for uuid ids; ids are now parsed per schema id kind.

## 0.2.0

### Minor Changes

- Fixed scoped `--agree` values being coerced to full consent, boolean flags swallowing the next positional argument, and single-dash arguments being silently ignored.
- Added `--version`, `--force` (for `generate schema`), and `--yes` (non-interactive `migrate`); help text now matches actual behavior.
- Fixed CSV/zip data integrity: ISO-date auto-detect corrupting string fields, `\N` round-tripping to `null`, embedded newlines breaking record parsing, and silently-skipped missing chunk files.
- Fixed media export/import: filename collisions across different keys, ledger entries with spaces being dropped, resumed `--pack-files` overwriting chunks, and partially-downloaded files being treated as complete on resume.
- Added `datrix generate config` (including a MongoDB template) and offline (no-DB) `generate types` support.
- Fixed schema/type generator casing bugs (`toPascalCase`, `toCamelCase`), dangling relation targets producing non-compiling output, and unescaped enum values.
- Added `datrix.shutdown()` call on process exit; consolidated duplicate interactive-prompt helpers.

## 0.1.1

### Patch Changes

- Initial release of @datrix/\* packages and small fixes
- Updated dependencies
  - @datrix/core@0.1.1
