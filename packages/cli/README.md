# @datrix/cli

Command-line interface for the [Datrix](https://datrix.dev) database management framework. Provides tools for running migrations, generating TypeScript types, and exporting/importing data.

## Installation

```bash
npm install -D @datrix/cli
```

## Usage

```bash
datrix <command> [options]
```

## Commands

### `doctor`

Compares the real database structure (columns, indexes, unique fields, foreign keys) with what Datrix recorded in `_datrix`, and finds rows without a value in required fields. Reports only, unless `--fix` is given.

```bash
datrix doctor
datrix doctor --fix                  # Repair the problems found
datrix doctor --fix --null-orphans   # Also set foreign keys pointing at missing records to NULL
                                     # (optional onDelete: "setNull" relations only)
```

Exits with `1` while unresolved problems are left.

### `migrate`

Runs pending database migrations based on your current schema definitions.

```bash
datrix migrate
datrix migrate --dry-run   # Preview what would be applied without executing
datrix migrate --status    # Show current migration status
datrix migrate --yes       # Skip the confirmation prompt
datrix migrate --dry-run --json   # Open questions, possible answers and plan as JSON
datrix migrate --yes --resolve "users.name->fullName=rename" --resolve "orders.customerId=assign:2"
```

| Option | Description |
|---|---|
| `--dry-run` | Show what would be done without applying changes |
| `--status` | Display pending and applied migrations |
| `--yes` | Apply without asking (required when stdin is not a TTY) |
| `--resolve "<id>=<answer>"` | Answer a question up front instead of being asked. Repeatable |
| `--json` | With `--dry-run`: print open questions, their possible answers and the plan as JSON |

#### Questions

When a model was renamed, one answer is enough: its junction tables and the foreign keys named after it are renamed in the same migration.

`migrate` asks when a change is ambiguous (rename or drop + add) and when existing rows do not fit it (a required field or relation added to a table with rows, or foreign keys pointing at records the target table does not have). Without a terminal, answer with `--resolve`; `--dry-run --json` lists the exact values. An answer can reveal a further question, so repeat until `ready` is `true`. While an answer is missing or invalid, nothing is changed.

For rows without a value in a field that becomes required, the answer is `--resolve "items.status=value:draft"`. A fixed `default` is written into them without asking.

#### Missing unique indexes

If nothing is left to migrate but the database lacks a unique index Datrix has recorded, or has one that refuses a second row without a value, `migrate` lists the columns and refers to `datrix doctor`. The exit code stays `0`. In `--dry-run --json` they are in `unenforcedUnique` (`null` while there are changes to apply).

The same goes for indexes of older versions that do not help with `orderBy` on PostgreSQL and MongoDB, in `outdatedIndexes`.

#### Changing `idType`

When `idType` in the config differs from the database (`int` ↔ `uuid`), `migrate` runs a dedicated conversion instead of a regular migration:

1. Asks for confirmation (`--yes` skips, `--dry-run` only prints the plan).
2. Exports the database to `datrix-idtype-backup_<timestamp>.zip` in the current directory.
3. Rewrites every id, foreign key and junction row — int → uuid: UUID v7 from `createdAt`; uuid → int: sequential by `createdAt`. Creation order is preserved.
4. Drops, recreates and re-imports the managed tables.
5. Writes the old → new id mapping to `datrix-idtype-mapping_<timestamp>.json`.

It stops if other schema changes are pending — apply them with the old `idType` first. Ids stored outside Datrix (json fields, external systems) are not updated; use the mapping file. Dangling foreign keys are set to `null`, junction rows with a missing side are dropped. On failure, restore with `datrix import <backup.zip>`. Auto-migrate on startup never converts ids.

---

### `panel`

Opens a local web panel to browse and edit data, apply migrations and repair the database. It is a separate package:

```bash
npm install -D @datrix/panel
datrix panel
```

| Option | Description |
|---|---|
| `--port <n>` | Port to listen on (default: `4680`, or the next free one) |
| `--no-open` | Print the link without opening the browser |

---

### `generate schema <Name>`

Generates a schema template file for a new model.

```bash
datrix generate schema User
datrix generate schema Post --output ./src/schemas
```

| Option | Description |
|---|---|
| `--output <path>` | Output directory (default: `./schemas`) |
| `--force` | Overwrite an existing file |

---

### `generate config <db>`

Generates a `datrix.config.ts` template for `postgres`, `mysql`, `mongodb`, `json` or `postgres-core`.

```bash
datrix generate config postgres
```

| Option | Description |
|---|---|
| `--output <path>` | Output file path (default: `./datrix.config.ts`) |
| `--force` | Overwrite an existing file |

---

### `generate types`

Generates TypeScript type definitions from your registered schemas.

```bash
datrix generate types
datrix generate types --output ./src/types/datrix.ts
```

| Option | Description |
|---|---|
| `--output <path>` | Output file path (default: `./types/generated.ts`) |

With `idType: "uuid"` the file also contains a `declare module "@datrix/core" { interface DatrixRegister { idType: "uuid" } }` block, so `DatrixId` and every id in the generated types become `string`.

---

### `export`

Exports all database data to a zip file.

```bash
datrix export
datrix export --output ./backups/backup.zip
datrix export --include-files
datrix export --include-files --pack-files
datrix export --resume ./export_2024-01-01   # Resume an interrupted file export
```

| Option | Description |
|---|---|
| `--output <path>` | Output file path (default: `./export_<timestamp>.zip`) |
| `--include-files` | Also export media files (requires `@datrix/api-upload` plugin) |
| `--pack-files [size]` | Pack downloaded files into zip chunks, e.g. `500mb` (default: `1gb`) |
| `--resume <dir>` | Resume an interrupted file export from a previous run |

---

### `import <file.zip>`

Imports data from a previously exported zip file. **This drops all existing data.**

```bash
datrix import ./backup.zip
datrix import ./backup.zip --agree           # Skip confirmation prompt
datrix import ./export_dir --with-files      # Import data + media files
datrix import ./export_dir --only-files      # Import media files only
datrix import ./export_dir --resume <dir>    # Resume an interrupted file import
```

| Option | Description |
|---|---|
| `--agree [scope]` | Skip all confirmation prompts, or only one: `drop-db` or `missing-files` |
| `--with-files` | Import database and media files from an export directory |
| `--only-files` | Import media files only, skip database import |
| `--resume <dir>` | Resume an interrupted file import |

---

## Global Options

| Option | Description |
|---|---|
| `--config <path>` | Config file path (default: `./datrix.config.ts`) |
| `--verbose` | Enable verbose output |
| `--help`, `-h` | Show help message |
| `--version`, `-v` | Print the version |

## Configuration

The CLI looks for a `datrix.config.ts` file in the current directory by default.

```ts
import { defineConfig } from "@datrix/core";
import { createPostgresAdapter } from "@datrix/adapter-postgres";

export default defineConfig(() => ({
  adapter: createPostgresAdapter({
    connectionString: process.env.DATABASE_URL!,
  }),
  schemas: [userSchema, postSchema],
}));
```

## License

MIT
