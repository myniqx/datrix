# @datrix/core

The heart of Datrix. Handles schema definition, validation, query building, relation processing, and database migrations — without being tied to a specific database engine.

## Installation

```bash
pnpm add @datrix/core
```

## Setup

Two functions are the entry point to every Datrix project: `defineSchema` and `defineConfig`.

### defineSchema

Validates your schema object against `SchemaDefinition` at the TypeScript level. At runtime it returns the object as-is — it is a type helper, not a factory.

```typescript
import { defineSchema } from "@datrix/core"

export const postSchema = defineSchema({
  name: "post",
  fields: {
    title:   { type: "string", required: true },
    status:  { type: "enum", values: ["draft", "published"] as const, default: "draft" },
    author:  { type: "relation", kind: "belongsTo", model: "user" },
  },
  indexes: [
    { fields: ["status"] },
  ],
})
```

### defineConfig

Creates the Datrix instance factory. Calling the returned function initializes the instance once — subsequent calls return the cached instance.

```typescript
import { defineConfig } from "@datrix/core"
import { PostgresAdapter } from "@datrix/adapter-postgres"
import { postSchema, userSchema } from "./schemas"

const getDatrix = defineConfig(() => ({
  adapter: new PostgresAdapter({
    host:     "localhost",
    port:     5432,
    database: "mydb",
    user:     "postgres",
    password: process.env.DB_PASSWORD,
  }),
  schemas: [userSchema, postSchema],
  plugins: [],
  idType: "int", // primary keys: "int" (default) or "uuid"
  migration: {
    auto:      false,
    directory: "./migrations",
  },
  dev: {
    logging: false,
  },
}))

export default getDatrix
```

## CRUD

```typescript
const datrix = await getDatrix()

// Read
const posts    = await datrix.findMany("post", { where: { status: "published" }, limit: 10 })
const post     = await datrix.findOne("post", { slug: "hello-world" })
const byId     = await datrix.findById("post", 1)
const total    = await datrix.count("post", { status: "draft" })

// Write
const created  = await datrix.create("post", { title: "Hello", status: "draft", author: 1 })
const updated  = await datrix.update("post", created.id, { status: "published" })
const deleted  = await datrix.delete("post", created.id)

// Bulk
const many     = await datrix.createMany("post", [{ title: "A" }, { title: "B" }])
const updated2 = await datrix.updateMany("post", { status: "draft" }, { status: "archived" })
const deleted2 = await datrix.deleteMany("post", { status: "archived" })
```

Every record automatically includes `id`, `createdAt`, and `updatedAt` — these cannot be defined manually.

### Upsert

`upsert` / `upsertMany` insert each row, or update the existing record when it matches on `conflictOn` — a `unique` field, `id`, or the fields of a unique index. A matched record is updated with the row's own incoming values.

```typescript
const product = await datrix.upsert(
  "product",
  { sku: "A-1", name: "Mug", price: 12 },
  { conflictOn: ["sku"] },
)

const products = await datrix.upsertMany(
  "product",
  [{ sku: "A-1", price: 10 }, { sku: "B-2", price: 20 }],
  { conflictOn: ["sku"], update: ["price"] },
)

// Insert if not exists — matched records are left untouched
await datrix.upsertMany("product", rows, { conflictOn: ["sku"], update: [] })
```

- `update` lists the fields overwritten on conflict. Omitted: every field set in all rows (except `id`, `createdAt`, `updatedAt` and the conflict fields). `[]`: matched records are not touched.
- `updatedAt` is refreshed on conflict when `update` is non-empty; `createdAt` is never overwritten.
- Rows are validated as creates, even if they end up updating. Relations follow the bulk `createMany` rules (the first row's relations apply to every record).
- Rejected: a non-unique `conflictOn`, a row missing a `conflictOn` value, duplicate `conflictOn` values within one batch, `update` fields not set in every row.
- `beforeUpsert` / `afterUpsert` fire instead of the create/update hooks. MySQL/MariaDB match on any unique key of the table, not only `conflictOn`.

### raw

Use `datrix.raw` to bypass plugin hooks (`onBeforeQuery` / `onAfterQuery`). Method signatures are identical — the only difference is that schema lifecycle hooks and plugin hooks do not fire.

```typescript
await datrix.raw.create("post", { title: "Silent insert" })
```

## Transactions

`datrix.transaction` runs a group of operations atomically. It commits when the callback resolves and rolls back when it throws — the error is rethrown unchanged. Works on every adapter; nested transactions are not supported.

```typescript
const order = await datrix.transaction(async (tx) => {
  const order = await tx.create("order", { total: 100 })
  await tx.update("stock", stockId, { amount: 9 })

  // Runs only after a successful commit, dropped on rollback
  tx.afterCommit(() => mailer.send(order))

  return order
})
```

`tx` has the same CRUD methods as `datrix`, plus:

| Member                     | Description                                                              |
| -------------------------- | ------------------------------------------------------------------------ |
| `tx.raw`                   | CRUD without hooks, still inside the transaction                         |
| `tx.afterCommit(callback)` | Defer side effects (emails, webhooks, cache) until commit                |
| `tx.rollback()`            | Roll back on purpose — `transaction()` rejects with `DatrixTransactionRollbackError` |

- A failed operation aborts the transaction even if its error is caught; later calls throw `TRANSACTION_ABORTED` and the transaction rolls back.
- Using `tx` after the transaction finished throws `TRANSACTION_CLOSED`.
- `afterCommit` callback errors never fail the transaction. They are logged and passed to the plugin `onAfterCommitError` hook and the `onAfterCommitError` option:

```typescript
await datrix.transaction(fn, { onAfterCommitError: (error) => logger.error(error) })
```

`ctx.createdIds` holds the ids of the records inserted by the current create or upsert, set before after-hooks and `onAfterQuery` run — use it to tell inserted rows from updated ones.

Inside hooks, use `ctx.crud` to run queries that join the caller's transaction, and `ctx.afterCommit` to defer side effects. `ctx.datrix` is the global instance and runs **outside** the transaction.

Inside the callback, use only `tx` (and `ctx.crud` in hooks). Writes through the global `datrix` do not join the transaction: on JSON they wait for the transaction itself and fail with a lock timeout; on Postgres they block if they touch rows the transaction has locked, and otherwise commit independently even if the transaction rolls back.

## Field types

| Type       | Key options                                                           |
| ---------- | --------------------------------------------------------------------- |
| `string`   | `required`, `minLength`, `maxLength`, `unique`, `pattern`, `default`, `validator` |
| `number`   | `required`, `min`, `max`, `integer`, `unique`, `default`, `validator` |
| `boolean`  | `required`, `default`                                                 |
| `date`     | `required`, `min`, `max`, `default`                                   |
| `enum`     | `values` (required), `default`                                        |
| `array`    | `items` (field def), `minItems`, `maxItems`, `unique`                 |
| `json`     | `required`, `default`                                                 |
| `file`     | `allowedTypes`, `maxSize`, `multiple`                                 |
| `relation` | `kind`, `model`, `foreignKey`, `through`, `onDelete`, `onUpdate`      |

## IDs

`idType` in `defineConfig` picks the primary key strategy for every user schema:

| `idType` | `id` value | Generated by |
| -------- | ---------- | ------------ |
| `"int"` (default) | auto-incremented integer | the database |
| `"uuid"` | UUID v7 string (time-ordered, lowercase) | Datrix core, before insert |

Foreign keys and junction tables follow automatically, and every adapter behaves
the same. The relation API does not change — pass uuid strings wherever the
examples use numbers. Uuids are accepted in any case; a number (or malformed
string) where a uuid is expected throws. Internal tables (`_datrix`, migration
history) always keep integer ids.

The public `DatrixId` type is `number` by default. `datrix generate types`
emits the augmentation below for uuid projects, turning `DatrixId` (and every
`id` / relation id) into `string`:

```typescript
declare module "@datrix/core" {
  interface DatrixRegister {
    idType: "uuid"
  }
}
```

Switching `idType` on a database with data is a migration — see
[Migration](#migration).

## Relations

Datrix manages foreign keys and junction tables automatically — you never define them manually.

| Kind          | FK location       | Use when                             |
| ------------- | ----------------- | ------------------------------------ |
| `belongsTo`   | Current schema    | This record owns the FK (N:1)        |
| `hasOne`      | Target schema     | Target owns the FK (1:1)             |
| `hasMany`     | Target schema     | Target owns the FK (1:N)             |
| `manyToMany`  | Junction table    | Junction auto-created unless `through` is set |

```typescript
// belongsTo — adds `authorId` to posts table
author: { type: "relation", kind: "belongsTo", model: "user", onDelete: "restrict" }

// hasMany — adds `postId` to comments table
comments: { type: "relation", kind: "hasMany", model: "comment" }

// manyToMany — creates post_tag junction table
tags: { type: "relation", kind: "manyToMany", model: "tag" }
```

## Querying

### Filtering

```typescript
// Comparison operators
await datrix.findMany("user", {
  where: {
    age:   { $gte: 18, $lte: 65 },
    email: { $like: "%@example.com" },
    role:  { $in: ["admin", "editor"] },
  },
})

// Logical operators
await datrix.findMany("post", {
  where: { $or: [{ status: "published" }, { featured: true }] },
})

// Nested relation filter
await datrix.findMany("post", {
  where: { author: { verified: true } },
})

// belongsTo and hasOne: by id, or without / with a related record
await datrix.findMany("user", { where: { profile: 5 } })
await datrix.findMany("user", { where: { profile: null } })
await datrix.findMany("user", { where: { profile: { $notNull: true } } })
```

All comparison operators: `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$like`, `$ilike`, `$startsWith`, `$endsWith`, `$contains`, `$notContains`, their variants that ignore case `$istartsWith`, `$iendsWith`, `$icontains`, `$regex`, `$null`, `$notNull`, `$exists`.

`$ne`, `$nin`, `$notContains` and `$not` also find records without a value. Add `$notNull: true` to leave them out.

### Populate

```typescript
// All relations
await datrix.findMany("post", { populate: "*" })

// Specific relations with options
await datrix.findMany("post", {
  populate: {
    author:   { select: ["id", "name"] },
    comments: { where: { approved: true }, limit: 5, orderBy: { createdAt: "desc" } },
  },
})
```

### Sorting and pagination

```typescript
await datrix.findMany("post", {
  orderBy: [{ field: "createdAt", direction: "desc", nulls: "last" }],
  limit:   20,
  offset:  40,
})
```

## Display

`display` says how `datrix panel` shows a record: a field or a template as its name, and optionally an image. It never causes a migration.

```typescript
defineSchema({
  name: "payment",
  fields: { ... },
  display: { label: "{kind} · {amount}", image: "receipt" },
})
```

## Lifecycle hooks

Hooks run on every non-raw query. They fire after plugin hooks. Every `before` hook must return the (optionally modified) value.

`ctx.metadata` is a mutable object shared between the `before` and `after` hook of the same operation.

```typescript
defineSchema({
  name: "post",
  fields: { ... },
  hooks: {
    beforeCreate: async (data, ctx) => {
      return { ...data, slug: data.title?.toLowerCase().replace(/ /g, "-") }
    },
    afterCreate: async (record, ctx) => {
      return record
    },
    beforeUpsert: async (query, ctx) => query,
    afterUpsert: async (records, ctx, { created, updated }) => records,
    beforeFind: async (query, ctx) => {
      return { ...query, where: { ...query.where, status: "published" } }
    },
    afterFind: async (results, ctx) => {
      return results
    },
    beforeDelete: async (id, ctx) => id,
    afterDelete:  async (id, ctx) => {},
  },
})
```

## Permissions

Schema and field permissions are defined in the schema and enforced by `@datrix/api`. The core package carries the config — enforcement is in the API layer.

```typescript
defineSchema({
  name: "post",
  permission: {
    create: ["admin", "editor"],
    read:   true,
    update: (ctx) => ctx.user?.id === ctx.record?.authorId,
    delete: ["admin"],
  },
  fields: {
    email: {
      type: "string",
      permission: {
        read:  ["admin"],  // stripped from response for other roles
        write: ["admin"],  // 403 for other roles on create/update
      },
    },
  },
})
```

## Migration

Migrations are managed through the Datrix CLI. The core package exposes `beginMigrate()` which the CLI uses internally.

```bash
datrix migrate   # diff schemas against DB, prompt for ambiguous changes, apply
```

Direct API use is possible but not the intended workflow:

```typescript
const session = await datrix.beginMigrate()

// Rename vs. drop+add and similar decisions
for (const change of session.ambiguous) {
  session.resolveAmbiguous(change.id, change.possibleActions[0].type)
}

// Existing rows that do not fit a new field or relation
for (const conflict of await session.findDataConflicts()) {
  // "set_null", "assign" with the id of an existing record, or "fill" with a
  // value for rows without one; conflict.possibleActions lists what is allowed
  await session.resolveDataConflict(conflict, "assign", 2)
}

await session.apply()
```

A value given with `"fill"` can raise a further conflict in a unique column, so
call `findDataConflicts()` until it returns nothing. `getPlan()` is complete only
after that.

`apply()` throws before changing anything while one of these is unresolved. If
the database refuses a change halfway, it throws a `MigrationFailedError`;
`error.result.operations` tells what happened to each operation.
Duplicates in a field or index that becomes unique (`conflict.kind` is
`"duplicate"`) have no possible action: correct the rows first.
`beginMigrate()` and `diagnose()` refuse older `@datrix/adapter-*` packages, which
do not apply index, unique and foreign key changes completely.

`diagnose(datrix)` and `fixIssues(issues)` are the API behind `datrix doctor`:
they compare the real database structure with the one recorded in `_datrix`, and
find rows without a value in required fields.
A session without changes only means that the schemas match these records;
`session.findUnenforcedUnique()` quickly tells whether unique indexes are missing.

Changing `idType` on existing data is reported separately as
`session.idTypeChange` (`{ from, to }`) and applied with
`session.applyIdTypeChange({ backup, openBackup })` instead of `apply()`: the
database is exported to `backup`, read back with ids, foreign keys and junction
rows rewritten in creation order, then re-imported. It is refused when other
schema changes are pending at the same time. `datrix migrate` wraps this with a
zip backup and an old → new id mapping file.

## Architecture

```text
src/
├── index.ts              # Public exports (defineSchema, defineConfig)
├── datrix.ts              # Datrix class — instance factory, CRUD dispatcher
├── schema-registry.ts    # SchemaRegistry — schema storage and lookup
├── initializer.ts        # Startup sequence — schema finalization, plugin init
├── mixins/
│   └── crud.ts           # CRUD method implementations
├── query/
│   ├── builder.ts        # QueryBuilder — constructs QueryObject from options
│   └── executor.ts       # QueryExecutor — routes QueryObject to the adapter
├── validation/
│   └── validator.ts      # Field-level validation before writes
├── migration/
│   ├── migrator.ts       # MigrationSession — diff and apply logic
│   └── planner.ts        # Change detection and plan generation
└── plugin/
    └── plugin.ts         # BasePlugin — base class for all Datrix plugins
```
