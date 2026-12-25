# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Build all packages
pnpm build

# Development (watch mode)
pnpm dev

# Type checking
pnpm type-check

# Formatting
pnpm format
pnpm format:check

# Tests
pnpm test                  # Whole suite, on the json adapter
ADAPTER=postgres pnpm test # postgres | mysql | mariadb | mongodb, needs the database
ID_TYPE=uuid pnpm test     # With UUID ids
pnpm test:watch
pnpm test:coverage         # Requires 80% coverage, 90% of functions

# Run a single test file
pnpm vitest run packages/core/tests/dispatcher.test.ts

# Install the packed packages into an empty project and run the CLI there
# (after `pnpm build`; needs the npm registry)
pnpm smoke

# Clean build artifacts
pnpm clean
```

## Architecture

datrix is a TypeScript-first database management framework designed as a plugin for existing projects. It is a **pnpm workspace monorepo**.

### Package Dependency Flow

```
@datrix/core  ←  @datrix/adapter-*
             ←  @datrix/api
             ←  @datrix/api-upload
             ←  @datrix/cli
             ←  @datrix/panel  (loaded by `datrix panel` from the user's project)
```

No circular dependencies. Adapters and plugins depend on core and types, never the reverse.

### Validation Layer Model

Three layers with strict separation of responsibilities:

1. **Query Builder** (`packages/core/src/query-builder/`) — Structural validation: schema existence, field existence, operator validity, type coercion, depth limits. Does NOT validate data values.

2. **Executor** (`packages/core/src/query-executor/`) — Data validation: required fields, types, min/max, patterns, enums, arrays, custom validators. Injects timestamps automatically.

3. **Adapters** (`packages/adapter-*/`) — SQL translation only: translate `QueryObject` → SQL, parameterized queries (SQL injection prevention), type conversion (JS → DB types). **Never validate data** — the Executor already did it.

### Key Packages

- **`@datrix/core`** — Schema registry, query builder, executor, validator, migration engine, plugin base class.
- **`@datrix/adapter-*`** — Database-specific SQL generation. Postgres supports three populate strategies: JSON aggregation, LATERAL joins, batched IN queries.
- **`@datrix/api`** — Auto-generated REST CRUD routes. JWT/session auth, RBAC, adapters for Next.js/Express/Fastify/Koa.
- **`@datrix/cli`** — `datrix migrate`, `datrix doctor`, `datrix generate`, `datrix panel` commands. Export/import via zip-based data transfer.
- **`@datrix/panel`** — Local web panel behind `datrix panel`: RPC server in `src/`, React app in `web/`. Design and phases in `PANEL_PLAN.md`.

### Schema System

- `defineSchema()` and `defineConfig()` are the public API entry points in `@datrix/core`.
- Reserved auto-managed fields: `id` (auto-increment PK, or core-generated UUID v7 with `idType: "uuid"`), `createdAt`, `updatedAt` — cannot be set manually.
- Relations: `belongsTo`, `hasOne`, `hasMany`, `manyToMany` — FK and junction tables are handled automatically.

### Plugin System

Plugins extend `BasePlugin` and hook into schema lifecycles: `beforeCreate`, `afterCreate`, `beforeFind`, `afterFind`, `beforeCount`, `beforeDelete`, `afterDelete`. Query-level hooks: `onBeforeQuery`, `onAfterQuery`.

Queries a plugin runs internally from its hooks must use `datrix.raw`, never `context.crud` (which re-runs plugin and schema hooks). See "Critical Rules for Plugin Development" in `packages/core/CLAUDE.md`.

## Code Conventions

- **Strict TypeScript** — all strict checks enabled including `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`.
- **Formatting** — Prettier with tabs (width 2), double quotes, trailing commas, LF line endings, print width 80.
- **Commit style** — Conventional Commits: `fix(package):`, `feat(package):`, `refactor(package):`, `chore:`.
- **Build output** — CommonJS + ESM with declaration files via tsup. Target ES2022. External: `pg`, `mysql2`, `mongodb`.
- **Tests** — Located in `packages/*/tests/`, and `tests/` for checks across packages. Coverage threshold: 90% of functions, 80% of lines, branches and statements; database adapters are not measured.

## packages/core/CLAUDE.md

Contains detailed documentation on the validation layer model, query builder validations, executor data flow, and critical rules for adapter development. Read it before modifying core or writing a new adapter.
