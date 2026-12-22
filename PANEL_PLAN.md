# `datrix panel` — plan

Status: phase 1 is done, phase 2 is next. Nothing is released yet.

A local web panel started from the CLI. It reads `datrix.config.ts`, connects to
whatever database the config points at, and lets the developer browse and edit
data, run migrations and run the doctor. Schema editing comes later.

```bash
datrix panel [--config <path>] [--port <n>] [--no-open]
```

## Decisions

| Topic | Decision |
|---|---|
| Audience | A developer on their own machine. Not a hosted admin panel: no users, no roles. |
| Database | Whatever the config connects to, including remote ones. |
| Data access | Same CRUD interface as core, forwarded over RPC. `@datrix/api` is not used: it is optional and has its own permissions, `excludeSchemas` and URL format. |
| Hooks | Plugin and schema hooks run (`datrix.create`, not `datrix.raw.create`). Permissions do not apply, they live only in the API's HTTP layer. |
| `datrix.raw` | Not exposed. Skipping hooks breaks data, e.g. a user created through raw gets no authentication record. |
| Package | Separate `@datrix/panel`, so the CLI stays small. |
| Vite | Build time only. Users get prebuilt static files. |
| UI language | English. |
| Secret fields | `sensitive?: boolean` on field definitions, never a migration diff. The API plugin sets it on `password`, `passwordSalt` and `resetToken`. In user schemas such fields are masked on read but can be written. |
| Label of a related record | The first of `name`, `title`, `email`, `slug` that exists, otherwise `id`. A schema option may come later. |
| First release | Data screens, migrate and doctor (phases 1–4). |

Consequences of running hooks: there is no signed-in user, so hooks that need
`context.user` may throw (the panel shows the error as is), and hooks with side
effects, such as sending e-mail, really run.

## Architecture

```
browser                          datrix panel (Node, 127.0.0.1)
datrix.findMany("user", {...}) → POST /rpc { method, args }
                                 → allowlist → datrix.findMany(...args)
rows / typed error             ← encoded result
```

- `@datrix/panel` contains the web app (`web/`, built by Vite to static files)
  and the server (`src/`), and exports `startPanel(datrix, options)`.
- The CLI command loads the config with the existing `loadConfig`, resolves
  `@datrix/panel` from the user's project and starts it. If the package is
  missing, it prints the install command.
- The browser client has the same signatures as `IRawCrud`. It imports core
  **types only**.

### RPC methods

- **Data:** `findOne`, `findById`, `findMany`, `count`, `countMany`, `create`,
  `createMany`, `update`, `updateMany`, `upsert`, `upsertMany`, `delete`,
  `deleteMany`
- **Meta:** `meta.info` (adapter, host, database name; never credentials),
  `meta.schemas`
- **Migrate:** `migrate.plan`, `migrate.resolve`, `migrate.apply`, on top of
  `MigrationSession`
- **Doctor:** `doctor.diagnose`, `doctor.fix`, on top of `diagnose` / `fixIssues`

Anything not in this list is refused. No transactions in the first release:
related records are written in a single `create` / `update` call.

### Encoding

JSON loses `Date`, `RegExp` and `undefined`. A small codec shared by both ends
tags these values and restores them. User data that happens to look like a tag
must be escaped. Errors travel as `DatrixError.toJSON()`, so forms can show an
error on the field it belongs to.

`meta.schemas` cannot send functions (hooks, permissions, custom validators).
It sends only what the UI needs.

### Migration state

`MigrationSession` is stateful: answers to ambiguous changes and data conflicts
live in it. The server keeps one session per plan and gives it an id. `apply`
takes that id and refuses an outdated plan. The config is loaded once at
startup, so after schema files change the panel has to be restarted (or reload
the config in phase 6).

## Security

The panel has full access to the database, so these are part of phase 1:

- Listens on `127.0.0.1` only.
- One-time random token per run, required on every RPC call. It is handed over
  in the URL fragment so that it does not reach logs or the `Referer` header.
- `Host` and `Origin` are checked, otherwise any open website could send
  requests to localhost (CSRF, DNS rebinding). No CORS headers.
- Error responses and `meta.info` never contain the connection string.
- The adapter, host and database name are always visible in the top bar.
  Deleting and migrating ask for confirmation.

### System tables

Plugin schemas (`auth`, media, …) and `_datrix*` tables are listed in a separate
"System" group. Enforced on the **server**, not only hidden in the UI:

- Read-only.
- Secret fields (`password`, `passwordSalt`, `resetToken`) are masked, also when
  the record arrives through `populate` or as the result of a write.
- Filtering and sorting by a secret field is refused, since it would leak the
  value indirectly. The same goes for `groupBy`, `having`, `distinct` and
  `conflictOn`, at every level of nesting.
- They cannot be written through a relation of a user schema either. One
  exception: linking existing records when the foreign key exists only because of
  that relation, which is how a `file` field with `multiple` points at media.

System tables are all schemas that are not in the `schemas` of the config,
including the junction tables of `manyToMany` relations.

## UI

- React 19, Vite, Tailwind 4, TanStack Router and Query.
- Layout, spacing and components follow the maintainer's existing console app;
  the needed components are copied into `packages/panel`.
- Colors come from `datrix-web/src/app/globals.css`, light and dark. One
  mismatch: in the console `accent` is a faint hover surface, in the datrix-web
  dark theme it is bright cyan. Hover surfaces use a dark gray, cyan is a
  separate highlight token. `success` and `warning` do not exist in datrix-web
  and must be added.

### Field components

| Type | List | Form |
|---|---|---|
| `string` | truncated text | input, textarea for long text |
| `number` | right-aligned | number input with min/max |
| `boolean` | badge | switch |
| `date` | formatted | date-time picker |
| `enum` | badge | select |
| `json` | short preview | code editor with validation |
| `array` | count or chips | repeatable inputs |
| `uuid` | shortened, copyable | input with "generate" |
| `relation` | linked label | searchable picker, multi-select for `hasMany` / `manyToMany` |
| `file` | thumbnail | pick from existing media |

`id`, `createdAt` and `updatedAt` are shown but cannot be edited.

## Phases

Each phase ends with passing tests and something usable.

1. **Server and skeleton** (done) — package, CLI command, RPC, codec, security checks,
   app shell with the schema list and connection info.
2. **Read** — table view with paging, sorting, filters and column selection;
   record detail with relations; system tables.
3. **Write** — create, edit and delete forms, field components, relation picker,
   server errors shown on fields.
4. **Migrate and doctor** — plan view, questions, data conflicts, apply; issue
   list and fix. First release.
5. **File upload** — goes through the `handleRequest` of `api-upload` rather than
   CRUD, so it needs its own endpoint.
6. **New schema** — generates a `.ts` file, connects it to the config, then opens
   the migration plan.
7. **Editing existing schemas** — hardest part: schemas are handwritten
   TypeScript, and hooks, functions and comments must survive the edit.

### Notes from phase 1

Where things are, in `packages/panel`:

- `src/shared/` — codec and RPC contract (`protocol.ts`), imported by both ends.
  A new method is added there and in `src/rpc.ts`.
- `src/server.ts` — HTTP and the token/`Host`/`Origin` checks. `src/guard.ts` —
  argument checks and masking. `src/access.ts` — which schemas are read-only and
  which fields are secret.
- `web/src/lib/client.ts` — `datrix` with the `IRawCrud` signatures; errors are
  `DatrixRpcError` with the serialized error in `details`.
- `web/src/lib/queries.ts` — connection info and schemas, loaded before any page
  renders. `web/src/pages/schema.tsx` (`/data/$model`) shows the structure of a
  schema for now; phase 2 puts the records there.
- `web/src/styles.css` — colors. `accent` is the hover surface, `highlight` cyan.

Good to know:

- A masked value is `SENSITIVE_MASK`. Writing it back is refused, so forms must
  leave an unchanged secret field out. `null` is not masked.
- `file` fields are relations to `media` in the registry; `relation.file` holds
  their limits, if any were set.
- `meta.info` reads the adapter config. The postgres config is a driver, so
  `createPostgresAdapter` now adds a `target` (host, port, database) to it. A
  custom driver without `target` is shown without host and database.
- The Content-Security-Policy allows images from the panel itself only.
  Thumbnails from other hosts need `img-src` in `src/server.ts` extended.
- System tables show up in `meta.schemas` with `source` and `readOnly`.

Running it: `pnpm build`, then `node packages/cli/dist/index.js panel` in a
project where `@datrix/panel` resolves (a `node_modules/@datrix/panel` symlink is
enough). For work on the web app, keep that running with `--no-open` and start
`pnpm dev:web` in `packages/panel`; open `http://localhost:5180/#token=<token>`
with the printed token (`PANEL_URL` if the port is not 4680).

Tests: `pnpm vitest run packages/panel packages/cli`. `tests/project.ts` is a JSON
project with authentication, a plugin table, hooks and secret fields. There is no
automated browser test yet.

### Release checklist

- Add `panel` to `PACKAGES` in `.github/workflows/publish.yml`, before `cli`.
- README, CHANGELOG, a datrix-web docs page and release notes.
- Check that the published package contains the built web files.

## Tests

- Codec round trips, including values that look like tags.
- Server: missing or wrong token, foreign `Host` / `Origin`, unknown method,
  `raw`, writes to system tables, masked fields through `populate`, filters on
  secret fields.
- Data methods return the same result as calling `datrix` directly, and hooks run.
- Migrate and doctor against real databases, like the existing CLI tests.
- Browser smoke test: list, create, edit, delete.

## Open questions

1. **Large tables:** is an exact `count` on every page acceptable?
