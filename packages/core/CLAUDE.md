# Datrix Core - Development Guidelines

## Overview

The core package contains the fundamental building blocks of Datrix:
- **Schema System** - Type definitions and registry
- **Query Builder** - Database-agnostic query construction
- **Executor** - Query execution with validation
- **Validator** - Field-level and schema-level validation
- **Migration** - Schema diff and migration generation

---

## Validation Layer Model

Datrix uses a layered validation architecture. Each layer has specific responsibilities:

```
┌─────────────────────────────────────────────────────────┐
│ Query Builder (core/query-builder/)                     │
│ ✓ Schema existence validation                           │
│ ✓ Field existence (WHERE, SELECT, POPULATE)             │
│ ✓ Operator validity ($eq, $gt, $in, etc.)               │
│ ✓ Type coercion (string → number for query params)      │
│ ✓ Depth limits (nested relations, logical operators)    │
│ ✓ Relation normalization (shortcuts → full format)      │
└────────────────────────┬────────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────────┐
│ Executor (core/query-executor/)                         │
│ ✓ Reserved field checks (id, createdAt, updatedAt)      │
│ ✓ Timestamp injection (automatic timestamps)            │
│ ✓ Full field validation (type, min, max, pattern)       │
│ ✓ Required field checks                                 │
│ ✓ Enum value validation                                 │
│ ✓ Array constraints (minItems, maxItems, unique)        │
│ ✓ Custom validators                                     │
└────────────────────────┬────────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────────┐
│ Adapter (adapter-postgres/, adapter-mysql/, etc.)       │
│ ✓ SQL generation (translate QueryObject → SQL)          │
│ ✓ SQL injection prevention (parameterized queries)      │
│ ✓ Type conversion for database (Date → timestamp)       │
│ ✓ Database-specific identifier rules                    │
│ ✗ NO DATA VALIDATION - Already done by Executor         │
└─────────────────────────────────────────────────────────┘
```

---

## Query Builder Validations

**Location:** `src/query-builder/`

### Structural Validations

| File | Validation | Error |
|------|------------|-------|
| `builder.ts` | Schema exists in registry | `throwSchemaNotFound()` |
| `builder.ts` | DELETE must have WHERE clause | `throwDeleteWithoutWhere()` |
| `builder.ts` | UPDATE must have WHERE clause (use `.where({})` for intentional full-table update) | `throwUpdateWithoutWhere()` |
| `builder.ts` | groupBy fields exist and are not relations | `throwInvalidField()` |
| `builder.ts` | having goes through the WHERE validate/normalize pipeline | (same as where) |
| `builder.ts` | Bulk insert items must share identical relation ops | `throwInvalidValue()` |
| `where.ts` | Field exists in schema (incl. nested relation WHERE, all relation kinds) | `throwInvalidField()` |
| `where.ts` | Operator is valid | `throwInvalidOperator()` |
| `where.ts` | Depth limit (max 10 levels) | `throwMaxDepthExceeded()` |
| `where.ts` | id / FK / relation IDs match the target schema's id kind (integer, or uuid → lowercased) | `throwCoercionFailed()` |
| `where.ts` | Primitive/`$null` shortcuts only on belongsTo/hasOne | `throwInvalidValue()` |
| `orderby.ts` | orderBy fields exist and have a single value (no relation, json, array), direction is `asc\|desc` | `throwInvalidField()` / `throwInvalidValue()` |
| `select.ts` | Field exists in schema | `throwInvalidFields()` |
| `where.ts`, `orderby.ts`, `select.ts`, `data.ts`, upsert lists | A generated foreign key (`authorId`) counts as unknown, the relation is its name (`getQueryField`). A column the schema declares itself is a field | `throwInvalidField()` |
| `select.ts` | Relation fields not in SELECT | `throwRelationInSelect()` |
| `populate.ts` | Field is a relation | `throwInvalidValue()` |
| `populate.ts` | Populate options (`where`/`orderBy`/`limit`/`offset`) validated against target schema; unknown option keys rejected | `throwInvalidField()` / `throwInvalidValue()` |
| `data.ts` | Field exists in schema | `throwInvalidField()` |
| `data.ts` | Nested depth (max 5 levels) | `throwInvalidValue()` |
| `data.ts` | No circular relations | `throwInvalidValue()` |
| `data.ts` | Relation IDs match the target schema's id kind — integers (no `NaN`/`0` fallbacks) or uuids (lowercased) | `throwInvalidValue()` |
| `data.ts` | belongsTo/hasOne accept a single reference only | `throwInvalidValue()` |
| `data.ts` | Nested update `where` validated/normalized against target schema | (same as where) |

### Identifier Safety (SQL injection)

Adapters can parameterize **values** but never **identifiers** (field/column
names). Every identifier that reaches an adapter — WHERE fields (including
nested relation WHERE), SELECT fields, orderBy/groupBy/having fields, populate
options — is therefore whitelisted against the schema in the Query Builder.
Adapters must still quote identifiers, but they can rely on core having
validated them.

### Bulk Insert Relations Contract

Bulk insert (`insertInto(model, [item1, item2, ...])`) takes the relation
operations from the **first** item and applies them to **every** inserted
record ("these 5 products, all in this category"). Per-item relations would
force an N-query loop and defeat the purpose of bulk insert. `build()` throws
if later items carry relation ops that differ from the first item's; users who
need per-item relations should call single `create` in their own loop.

The same contract applies to **nested relations in `update`**: when an update
matches N rows, nested create/update/delete operations are resolved **once**
(`resolveRelationCUD`), then only ID-based linking runs per matched row, or in
one update for all rows where the foreign key is on the row (belongsTo). One
shared nested-relation set applies to all matched rows — no N-query loops in
core. Users who need per-row behavior loop single-record `update` themselves.

### Normalization (Not Validation)

- Relation shortcuts: `category: 2` → `{ set: [2] }`
- Foreign key inlining for belongsTo
- hasOne in `where`: `profile: 2` → `{ profile: { id: { $eq: 2 } } }`; `null`,
  `$null` and `$notNull` → `{ profile: { $null: true | false } }`. The FK is in
  the related table, so adapters translate this one (`[NOT] EXISTS`).
- Type coercion for query parameters (string "5" → number 5)
- `orderBy` ends with the id (`completeOrderBy`), so records with equal values
  have a fixed order. Without `nulls`, adapters take null for the lowest value;
  their indexes must serve exactly that order.
- uuid ids canonicalized to lowercase (the only place ids are normalized —
  everything downstream treats ids as opaque)

### ID Policy (`idType: "int" | "uuid"`)

- The id kind is decided **per schema** from its `id` field type
  (`getSchemaIdKind(schema)` in `src/schema/id.ts`), never from global config.
  FK and junction columns follow the referenced schema's id type.
- Internal schemas (`_isInternal`: `_datrix`, migration history) always keep
  integer ids.
- `int` mode registry output is byte-for-byte the legacy one
  (`type: "number"`, `autoIncrement`) — no migration diff for existing users.
- uuid ids are **generated by core** (UUID v7, `assignIds`) for inserts,
  upserts, junction rows and migration data transfers — never by the database.
- Public types use `DatrixId` (number, or string via the `DatrixRegister`
  augmentation emitted by `datrix generate types`); internals and adapters use
  `IdValue = string | number`.
- Switching idType on existing data is a dedicated migration
  (`src/migration/id-type.ts`): export → rewrite ids/FKs/junction rows in
  creation order → import. It is refused when combined with other schema
  changes.

---

## Executor Validations

**Location:** `src/query-executor/`

### Data Validation Flow

```typescript
// executeInsert() / executeUpdate() flow:
1. checkReservedFields(data, isRawMode)   // Prevent manual id/timestamps
2. addTimestamps(data, options)           // Inject createdAt/updatedAt
3. validateSchema(data, schema)           // Full field validation
```

Nested relation payloads (create/update inside relation ops) are validated
with the **parent operation's** raw-mode flag — raw mode is a caller decision,
never a nested-processing default.

### Executor Contracts

- **Read consistency:** All returning-reads run **inside** the write
  transaction — DELETE prefetches rows before deleting, INSERT/UPDATE refetch
  full records (with select/populate) before COMMIT.
- **count and hooks:** `count` and `countMany` run `beforeCount`, never
  `beforeFind` (its query has another type), and no after-hook (count resolves
  to a scalar).
- **Commit:** a failed `commit()` is never followed by `rollback()`. Adapters
  clean up (connection, session, files) themselves when a commit fails.
- **Context construction fails closed:** a plugin throwing in
  `onCreateQueryContext` aborts the query (`HOOK_PLUGIN_ERROR`) instead of
  proceeding with an unenriched context.

### Lifecycle Contracts (Datrix init)

- Config is validated (`validateConfig`) before anything else; an empty
  `schemas` array is valid (plugin-only / internal-only setups).
- `adapter.connect()` runs **after** `finalizeRegistry()` — adapters receive a
  complete registry at connect time.
- `finalizeRegistry()` refuses two schemas with one table
  (`DUPLICATE_TABLE_NAME`) and junction tables shared by relations that are not
  two sides of one (`JUNCTION_TABLE_COLLISION`). `linkManyToMany` relies on the
  latter: it deletes no links of records inserted by the same write.
- A failed init disconnects the adapter and resets the instance, so a retry
  starts clean (no `DUPLICATE_SCHEMA` masking the real error).
- Plugin schema extensions go through the internal `registry.replace()` (not
  `register()`); a missing `targetSchema` is a hard error.

### Field-Level Validations (via Validator)

**Location:** `src/validator/field-validator.ts`

| Field Type | Validations |
|------------|-------------|
| `string` | type, minLength, maxLength, pattern (regex), custom validator |
| `number` | type, isInteger, min, max, custom validator |
| `boolean` | type |
| `date` | type, isValid, min, max |
| `enum` | type, value in allowed values |
| `array` | type, minItems, maxItems, uniqueItems, recursive item validation |
| `json` | valid JSON type (not undefined, not Date) |
| `uuid` | canonical lowercase UUID string |
| `relation` | ID shortcut (integer or uuid) OR valid RelationInput object |

### Validation Error Codes

Defined in `@datrix/core`:

- `REQUIRED` - Required field missing
- `TYPE_MISMATCH` - Wrong type
- `MIN_LENGTH` / `MAX_LENGTH` - String length
- `MIN_VALUE` / `MAX_VALUE` - Number range
- `MIN_ITEMS` / `MAX_ITEMS` - Array length
- `PATTERN` - Regex pattern mismatch
- `UNIQUE` - Array items not unique
- `INVALID_ENUM` - Value not in enum
- `INVALID_DATE` - Invalid Date object
- `CUSTOM` - Custom validator failed

---

## Critical Rules for Adapter Development

### DO NOT Validate Data in Adapters

Adapters should NEVER perform data validation. All validation is done by the Executor before the query reaches the adapter.

```typescript
// ❌ BAD - Redundant validation in adapter
async insert(query: QueryObject): Promise<Result<...>> {
    // DON'T DO THIS - Executor already validated
    if (typeof data.email !== 'string') {
        return { success: false, error: ... };
    }
    if (data.age < 0 || data.age > 150) {
        return { success: false, error: ... };
    }
    // ...
}

// ✅ GOOD - Adapter trusts Executor's validation
async insert(query: QueryObject): Promise<Result<...>> {
    // Data is already validated, just translate and execute
    const sql = this.translator.translate(query);
    return this.execute(sql);
}
```

### What Adapters SHOULD Do

1. **Translate QueryObject to SQL** - Convert the abstract query to database-specific SQL
2. **Prevent SQL Injection** - Use parameterized queries
3. **Type Conversion** - Convert JS types to database types (Date → timestamp)
4. **Handle Database Errors** - Translate database errors to Datrix errors
5. **Connection Management** - Pool handling, reconnection, etc.

### Migration Contract

`adapter.migrationLevel` (literal in the adapter, never imported from core)
states which migration contract an adapter implements; `beginMigrate()` and
`diagnose()` refuse anything below `REQUIRED_MIGRATION_LEVEL`
(`migration/compatibility.ts`). Raise both when core starts to depend on new
adapter behavior in migrations: peer dependency ranges let an older adapter run
with a newer core. Level 3 requires:

- `addIndex` / `dropIndex` also update the index list in `_datrix`.
- `addColumn` / `modifyColumn` create or replace the column's foreign key.
- `addMetaIndex`, `dropMetaIndex`, `setForeignKey` are handled (the last one is a
  no-op without native foreign keys).
- `findRows` finds rows by the state of a column, and `fillForeignKey` writes an
  id or null into empty foreign keys and those pointing at a missing record. Both
  work on every database: core asks the same questions everywhere, and never
  looks at whether there are native foreign keys to decide.
- `unique` fields are enforced however they came about: `createTable`,
  `addColumn`, `modifyColumn` (also when `unique` is removed), `renameColumn`,
  `dropColumn`. Any number of rows may have no value, as in SQL.
- `setUnique` (used by `datrix doctor`) creates a missing constraint.
- Unique `indexes` do not compare rows without a value in one of their columns
  either. Where the database would, `PhysicalIndex.emptyAsValue` reports it for
  `datrix doctor`.
- `findDuplicates` finds the rows a unique constraint would reject. Core calls it
  before a migration makes something unique and stops if there are any.
- `readRows` returns columns as they are stored, in pages ordered by id. Core
  converts values when a field changes its type (`migration/type-changes.ts`) and
  writes them itself; adapters must not convert values in `modifyColumn`.

`inspector.getEnumChecks` is optional. Adapters that have it recreate the
constraint of an enum when `modifyColumn` has `replaceEnumCheck`.

The order of table operations is core's job (`migration/table-order.ts`).
References that close a circle, or that point at the new name of a table renamed
in the same migration, are left out of `createTable` and added with
`modifyColumn` once all tables exist under their final name. Dropping works the
other way round: referencing tables first, after removing the references that
close a circle. Adapters see ordinary operations and must not look for either.

### What Adapters SHOULD NOT Do

1. ❌ Validate required fields (Executor does this)
2. ❌ Check type correctness (Executor does this)
3. ❌ Validate min/max ranges (Executor does this)
4. ❌ Check pattern/regex (Executor does this)
5. ❌ Validate enum values (Executor does this)
6. ❌ Check array constraints (Executor does this)
7. ❌ Generate uuid ids — core assigns them before the query reaches the
   adapter. For uuid schemas adapters only map DDL (PG `UUID`, MySQL
   `CHAR(36)`, Mongo/JSON string) and skip insertId / sequence / counter logic.

---

## Critical Rules for Plugin Development

### Plugin-internal queries use `datrix.raw`

Queries a plugin runs for its own bookkeeping inside a hook (`onBeforeQuery`,
`onAfterQuery`, …) — e.g. the API plugin's authentication records — must go
through `datrix.raw`. `context.crud` is the hooked CRUD instance (the executor's
scope CRUD), so using it would re-run every plugin and schema hook for those
internal queries. This is intentional even though `datrix.raw` runs outside a
caller's `datrix.transaction()`; do not "fix" it by switching to `context.crud`.

`context.crud` is meant for user code in schema hooks that wants its queries to
go through the normal pipeline and join the caller's transaction.

---

## Module Structure

```
src/
├── query-builder/          # Query construction and structural validation
│   ├── builder.ts          # Main QueryBuilder class
│   ├── where.ts            # WHERE clause normalization
│   ├── select.ts           # SELECT clause handling
│   ├── populate.ts         # Relation population
│   └── data.ts             # INSERT/UPDATE data normalization
│
├── query-executor/         # Query execution and data validation
│   ├── executor.ts         # Main QueryExecutor class
│   ├── validation.ts       # Data validation orchestration
│   └── relations.ts        # Relation operation processing
│
├── validator/              # Field and schema validation
│   ├── field-validator.ts  # Per-field validation logic
│   └── schema-validator.ts # Full schema validation
│
├── schema/                 # Schema definitions and registry
│   ├── registry.ts         # Schema storage and retrieval
│   └── types.ts            # Schema type definitions
│
└── migration/              # Migration generation and execution
    ├── diff.ts             # Schema comparison
    └── generator.ts        # SQL generation
```

---

## Performance Considerations

- Query Builder uses caching for field lists (wildcard expansion)
- Validator supports `abortEarly` option for fast-fail
- Schema registry uses Map for O(1) lookups
- Avoid re-validating data that's already been validated

---

## Testing Guidelines

When writing tests for core modules:

1. **Query Builder tests** - Focus on normalization and structural validation
2. **Executor tests** - Focus on data validation and transaction handling
3. **Validator tests** - Focus on edge cases for each field type

See `src/tests/` for existing test patterns.
