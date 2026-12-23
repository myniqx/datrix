# `datrix panel` — plan

Status: phases 1 to 4 and 6 are done, which completes the first release. It is not
published yet: the version number is still to be set.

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
| Label of a related record | `display.label` of the schema, otherwise the first of `name`, `title`, `email`, `slug`, `label`, `key`, `code`, then a unique text field, then `id`. |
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
- **Project:** `project.status`, `schema.preview`, `schema.create`,
  `project.reload`, `project.types`. They write source files, see the notes from
  phase 6.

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
startup, so after schema files change `project.reload` has to be called.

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
| `json` | colored line; a tree on the record page | code editor with validation |
| `array` | chips or a colored line | repeatable inputs |
| `uuid` | shortened, copyable | input with "generate" |
| `relation` | linked label | searchable picker, multi-select for `hasMany` / `manyToMany` |
| `file` | thumbnail | pick from existing media |

`id`, `createdAt` and `updatedAt` are shown but cannot be edited.

## Phases

Each phase ends with passing tests and something usable.

1. **Server and skeleton** (done) — package, CLI command, RPC, codec, security checks,
   app shell with the schema list and connection info.
2. **Read** (done) — table view with paging, sorting, filters and column selection;
   record detail with relations; system tables.
3. **Write** (done) — create, edit and delete forms, field components, relation picker,
   server errors shown on fields.
4. **Migrate and doctor** (done) — plan view, questions, data conflicts, apply; issue
   list and fix. First release.
5. **File upload** — goes through the `handleRequest` of `api-upload` rather than
   CRUD, so it needs its own endpoint.
6. **New schema** (done) — generates a `.ts` file, connects it to the config, then
   opens the migration plan.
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
  renders.
- `web/src/styles.css` — colors. `accent` is the hover surface, `highlight` cyan.

Good to know:

- A masked value is `SENSITIVE_MASK`. Writing it back is refused, so forms must
  leave an unchanged secret field out. `null` is not masked.
- `file` fields are relations to `media` in the registry; `relation.file` holds
  their limits, if any were set.
- `meta.info` reads the adapter config. The postgres config is a driver, so
  `createPostgresAdapter` now adds a `target` (host, port, database) to it. A
  custom driver without `target` is shown without host and database.
- System tables show up in `meta.schemas` with `source` and `readOnly`.

Running it: `pnpm build`, then `node packages/cli/dist/index.js panel` in a
project where `@datrix/panel` resolves (a `node_modules/@datrix/panel` symlink is
enough). For work on the web app, keep that running with `--no-open` and start
`pnpm dev:web` in `packages/panel`; open `http://localhost:5180/#token=<token>`
with the printed token (`PANEL_URL` if the port is not 4680).

Tests: `pnpm vitest run packages/panel packages/cli`. `tests/project.ts` is a JSON
project with authentication, a plugin table, hooks and secret fields. There is no
automated browser test yet.

### Notes from phase 2

Where things are, in `packages/panel/web/src`:

- `lib/view.ts` — state of a table view: `parseSearch` (shape of the URL
  parameters), `resolveView` (what fits the schema, plus defaults) and
  `listOptions` (the `findMany` call). `lib/filters.ts` — operators per field
  type and the `where` clause. Both are plain functions, tested in
  `tests/view.test.ts`.
- `lib/records.ts` — queries. Every key starts with `["records", model]`:
  invalidate `recordsKey(model)` after a write, and the models related to it.
- `lib/schema.ts` — `parseId` and other questions about schemas.
  `lib/display.ts` — `recordLabel`, `recordImage` and `linkOptions` (what to load
  for a link to a record).
- `components/fields/` — `field-cell.tsx` (list), `field-value.tsx` (record
  page). The form inputs belong next to them.
- `components/records/` — table, filters, column menu, paging, related records.
- `pages/records.tsx` (`/data/$model`), `pages/record.tsx` (`/data/$model/$id`),
  `pages/structure.tsx` (`/data/$model/structure`). Ids are numbers or UUIDs, so
  a fixed path such as `/data/$model/new` cannot collide with a record.

Decisions:

- **Count:** rows and count are separate calls. One row more than the page is
  loaded, so "next" works before the count is there. The count depends on the
  filter only; page and order do not run it again. See the numbers below.
- **Order:** the id is always the last criterion, otherwise pages could overlap.
  Where null is placed is left to the database (first or last): `nulls` would
  keep MySQL and descending PostgreSQL queries from using an index.
- **Columns:** the label field, then the first fields of the schema, 8 at most.
  hasMany and manyToMany are not shown by default, they need an extra query on a
  column that may have no index. The chosen columns are in the URL and are also
  remembered per schema in localStorage.
- **"is not"** includes records without a value, on every database.
- **Media:** the server adds `url` to media records and their variants
  (`src/media.ts`), and the origin of the storage provider is allowed in
  `img-src`. A relative `baseUrl` belongs to the user's app, so only an icon is
  shown for it. `PanelSchema.media` marks the media schema. `url` is not a field:
  do not send it back in a write.

Fixed outside the panel, because system tables and relation filters failed:

- core: `select` on a junction table asked for `createdAt` / `updatedAt`, which
  it does not have.
- adapters: `{ relation: { id } }` on hasOne / hasMany looked for the foreign key
  in the wrong table (an error in SQL, no match in MongoDB; hasOne never matched
  in the json adapter).
- postgres: a relation filter together with a populated single relation failed
  with "no equality operator for type json".
- SQL adapters: the same relation twice in a row, as in
  `{ parent: { parent: { name: "x" } } }`, failed because both joins got the same
  alias. Relation filters are `EXISTS` now (`buildRelationExists` in core).
- SQL adapters: `$not` around a relation filter left out records without a
  related one, and a null check below a relation (`{ author: { bio: null } }`)
  included them. MongoDB and json did the opposite, which now applies everywhere.
- SQL adapters: `$not`, `$ne`, `$nin` and `$notContains` on a plain field left out
  records without a value (`buildFieldCondition` in core). Null in a `$in` or
  `$nin` list means "no value" everywhere now.
- json: null matched `false`, `0` and patterns such as `%`; dates and
  `manyToMany` filters below another relation were compared with the wrong schema.
- mongodb: `{ $ne: 1, $notNull: true }` lost the first condition, and `$and`
  replaced conditions of a field with several patterns.
- `{ team: { id: null } }` found nothing on json, and on `hasOne` nowhere.
- `where-matrix.test.ts` compares every operator on every field type.
- Relation writes: see the release notes. `relation-write-matrix.test.ts` compares
  all links after every operation on every kind of relation.
- `populate`: `_fk` in the result on MySQL, empty `hasOne` / `hasMany` on MongoDB,
  lost dot paths. `populate-matrix.test.ts` compares complete results.

Known and not fixed:

- Limits of a file field are not checked when the link is written from the side
  of the file, i.e. the hidden foreign key of a `multiple` field in `media`.
- Linking a missing id on `hasOne` / `hasMany` is not refused: nothing is linked,
  and `set` still removes the old links. `belongsTo` and `manyToMany` refuse it.
- Without `nulls`, records without a value come last on json, first on MySQL and
  MongoDB (ascending), and last on PostgreSQL (ascending, first if descending).
- `delete` and `update` in a relation reach records of other parents as well.
- MySQL / MariaDB: `$eq`, `$ne`, `$in` and `$nin` on text ignore case and accents,
  because of the collation of the tables. The other databases respect them.

Count on one million rows through Datrix, median of 5 runs, data in memory (a
cold disk is slower):

| Query | PostgreSQL 17 | MySQL 8.0 | MongoDB 8 |
|---|---|---|---|
| count, no filter | 27 ms | 84 ms | 171 ms |
| count, `kind = x`, no index | 40 ms | 354 ms | 230 ms |
| count, `kind` contains, no index | 133 ms | 409 ms | 533 ms |
| count, date range, indexed (10 %) | 7 ms | 12 ms | 14 ms |
| first page, by id | 1 ms | 2 ms | 2 ms |
| first page, by a column without index | 40 ms | 482 ms | 510 ms |
| page at offset 500,000 | 34 ms | 191 ms | 320 ms |

An exact count is therefore kept, but it takes up to several hundred times as
long as the page itself, which is why nothing waits for it.

### Notes from phase 3

Where things are, in `packages/panel/web/src`:

- `lib/form.ts` — the form without React: a `Draft` per field, `formData` (what
  is sent), `changedFields`, hints from the schema. `lib/form-errors.ts` — which
  field an error belongs to, including unique violations, which every database
  words differently. `lib/picker.ts` — search for a relation. `lib/delete.ts` —
  effects of deleting. Tested in `tests/form.test.ts`.
- `components/form/` — `record-form.tsx` (saving, errors, warning before
  leaving), `field-row.tsx`, `value-control.tsx` (inputs by type),
  `relation-control.tsx`, `record-picker.tsx`.
- `components/records/delete-dialog.tsx`, `pages/record-form.tsx`
  (`/data/$model/new` and `/data/$model/$id/edit`).
- Server: `relation.writable`, `relation.unlinkable` and `referencedBy` in
  `meta.schemas`.

For phase 4:

- `components/ui/alert-dialog.tsx` is the confirmation to use; the delete dialog
  shows how the database is named. `toFormErrors(error, schema, []).form` turns
  any error into text.
- `refreshRecords(client)` reloads all records; call it after a migration or a
  fix as well. The schemas are cached forever (`lib/queries.ts`).
- `Button` has `type="button"` by default, submit buttons need `type="submit"`.

Decisions:

- **Not set, null, empty:** three different drafts. "Not set" is not sent and
  exists only for new records. What cannot be typed is in the menu of the field.
  Removing all text goes back to no value if there was none before; otherwise it
  is an empty text, or null for other types.
- **Hints never block saving.** A hook may still fill in a required field, so
  only text that is no value at all (half a date, broken JSON) stops the form.
- **Links** of hasMany and manyToMany are sent as `connect` / `disconnect` only,
  never `set`. Existing links are loaded page by page.
- A link that the other record requires cannot be removed here, only moved.
- Relations stored in a system table (`writable: false`) are not in the form, and
  neither is a foreign key column next to its relation.
- `allowedTypes` and `maxSize` of a file field limit what the picker offers. The
  upload plugin checks them in its hook, so also for writes through the panel.
- The delete dialog counts direct references only; cascades of cascades are
  mentioned but not counted.

Deviation: the JSON editor is a text area with live validation and formatting,
not a code editor component, which would add several hundred kB.

Checked by hand-written browser scripts (not in the repository) on json,
PostgreSQL 17, MySQL 8.0 and MongoDB 8, with integer and UUID ids. There is
still no automated browser test.

### Notes from phase 4

Where things are:

- `packages/panel/src/migrations.ts` — status, plan, answers, apply.
  `changes.ts` — operations as sentences. `doctor.ts` — diagnose and fix.
  `jobs.ts` — runs all of these one after the other. Tested in
  `tests/migrate.test.ts`, which also runs with `ADAPTER` / `ID_TYPE`.
- `web/src/lib/structure.ts` — queries, wording and `refreshStructure(client)`,
  to be called after anything that changes the structure. Tested in
  `tests/structure.test.ts`.
- `web/src/pages/migrate.tsx`, `pages/doctor.tsx`, `components/migrate/`,
  `components/confirm-dialog.tsx` (names the database),
  `components/mismatch.tsx` (use `DataError` for errors of data queries).
- core: `migration/questions.ts` and `migration/describe.ts`, moved from the CLI
  and used by both. `MigrationFailedError.result.operations` has the result of
  each operation.
- cli: `commands/convert-ids.ts`, used by `migrate` and handed to the panel as
  `convertIds`.

Decisions:

- **Plan ids:** a session cannot take an answer back, so `migrate.resolve` gets
  all answers, starts a new session and returns a new id. An id stands for
  exactly what was shown. Only the latest plan can be applied, and only once.
- **Before applying** the plan is made again. If the result differs, e.g. because
  the CLI migrated in between, it is refused. Row counts may differ.
- **While the structure changes,** writes through the panel are refused, and
  stopping the panel waits.
- **Status** (the badge) is loaded after the page. It creates no tables, unlike a
  session, which creates `_datrix` in a new database.
- **Id type:** done here too, since the panel is started by the CLI. Without
  `convertIds` the page refers to `datrix migrate`.
- **Assigning a record** uses the record picker. If the target table lacks
  columns itself, its records cannot be listed and the id is typed.
- **A value for empty rows** is entered with the inputs of the record form
  (`fill-value.tsx`) and sent as text, `value:<value>`, as with `--resolve`. The
  server keeps the answers; values of `sensitive` fields reach the browser as
  `***`, which stands for the known value when it is sent back.
- **Missing unique indexes** are part of a plan without changes
  (`unenforcedUnique`) and link to the doctor. They are not part of the status, so
  the badge costs nothing extra.
- **MySQL:** changes before a failure are shown as "May remain", because MySQL
  commits structure changes right away.

Known limits:

- Two processes (two panels, or the panel and the CLI) can still migrate at the
  same moment. Core has no lock across processes; the check before applying only
  makes the gap small.
- After a page is closed during a migration, its result is only in the
  `_datrix_migration` table.

Checked with hand-written browser scripts (not in the repository) on json,
PostgreSQL 17, MySQL 8.0 and MongoDB 8, with integer and UUID ids. The databases
were compared with those the CLI makes for the same changes and are the same.
There is still no automated browser test.

### Notes on `display` and JSON

Where things are:

- core: `schema/display.ts` — validation, called by `finalizeRegistry`, and the
  template parser. Nothing else validates the option.
- `packages/panel/src/display.ts` — turns it into `PanelSchema.label` and `image`,
  has the fallback order and collects the image origins for the CSP.
- `web/src/lib/display.ts` — name and image address of a record. `Thumbnail`,
  `RecordLink` and `RecordTitle` in `components/fields/parts.tsx` show them.
- `web/src/lib/json.ts` and `components/fields/json-view.tsx` — colored JSON.

Decisions:

- **No migration:** the differ and the doctor do not look at the option. A table's
  entry in `_datrix` keeps the `display` it was created with; nothing reads it.
- **Queries:** the fields come with the same `populate`. An image in another table
  is one nested level. An image that is itself reached through two relations is
  refused by core.
- **Image origins** come from the config only: file storage and the fixed host of
  templates. A field with full addresses is loaded from these origins, otherwise an
  icon says which host is missing. Taking hosts from the data would let anyone who
  can write a record make the browser of the developer contact any server,
  including ones in the local network, and a proxy would do the same from Node.
- **Empty fields** take the fixed text next to them along, so that a template
  never leaves a lone separator.
- **Search:** a label made of several parts is searched word by word, without its
  fixed text. Numbers have to match exactly. Dates and `json` are not searched.
- **Large JSON:** a list cell reads only what it shows. The tree opens about 200
  lines, 100 entries and 2,000 characters at a time.

Known limit: the delete dialog of a table knows only the loaded columns, so the
name of a record can be incomplete there.

### Notes from phase 6: server

Where things are:

- `packages/panel/src/project/` — `project.ts` (the RPC methods), `schema-source.ts`
  (description → checked definition → code), `scanner.ts` and `schema-list.ts`
  (finding and editing the list of schemas), `naming.ts`, `files.ts` (every path
  check), `diff.ts`.
- `packages/cli/src/commands/panel.ts` — the process the user starts.
  `panel-worker.ts` — the process the panel runs in.
- Tests: `panel/tests/schema-list.test.ts`, `panel/tests/new-schema.test.ts`, and
  `cli/tests/panel-reload.test.ts`, which runs the real CLI and needs `pnpm build`.

Protocol for the form (types in `shared/protocol.ts`):

1. `project.status()` → `instance`, `config` (null: hide the feature),
   `canReload`, `canGenerateTypes`.
2. `schema.preview(schema)` → `hash`, `file`, `source` and `list`: either
   `kind: "edit"` with a diff, or `kind: "manual"` with the lines to copy.
   `PANEL_INVALID_SCHEMA` has `context.details`, a list of `{ field, message }`
   with paths such as `name`, `fields[2].default` or `indexes[0].fields`. Fields go
   by position, because a field can be called `name` as well.
   After `PANEL_FILE_EXISTS` another path can be sent as `schema.file`.
3. `schema.create(schema, hash)`, with the same schema. `PANEL_OUTDATED`: show a
   new preview.
4. `project.reload()`, also for the "I added it" button. Calls fail for a moment
   after it returns: poll `project.status` until `instance` differs, then drop all
   cached data. `PANEL_RELOAD_FAILED` has the error of the config, offer a retry.
5. `project.types(path?)`. `status: "choose"`: ask for a path, with `files` and
   `suggestion`, and send it.
6. Link to the Migrations page. Nothing is migrated here.

Decisions:

- **Recognized layouts:** an array literal of plain names, in the object that
  `defineConfig(() => …)` returns, in a constant of the config file, or in an
  `export const` / `export default` of a file it imports by a relative path.
  Everything else only gets the file and the lines to copy. The changed text is
  read again before it is offered: it has to be the old list with one more entry.
- **A scanner of our own** instead of `typescript`: the edit only inserts text at
  two places, many projects do not have `typescript` or have another version, and
  a fallback would be needed anyway. What it cannot read for certain is unknown.
- **Checks:** core's registry decides, with all existing schemas. The panel adds
  what core does not look at: names that are safe in code and file names, tables
  used twice, and indexes on columns that do not exist.
- **Reload in a new process,** because modules cannot be loaded twice in one. The
  old panel serves until the new one has loaded the config and connected. The
  token goes over IPC. The first process holds no panel, only the two others, so
  Ctrl+C and exit codes stay the same.
- **Project directory:** the nearest one with a `package.json` above the config.

Known limits:

- Fields that plugins add to every schema are not part of the check of a new one.
- If the new process cannot get the port that was just released, the panel ends.
- Between two schemas a reload is needed if the second refers to the first.

### Notes from phase 6: form

- `web/src/lib/new-schema.ts` has the state of the form, the options of each type
  (`FIELD_OPTIONS`, checked against the protocol by the compiler) and which input
  an error belongs to. `lib/project.ts` waits for the reload and drops all cached
  data. `lib/code.ts` is the tokenizer. Tests: `tests/new-schema-form.test.ts`.
- The preview follows the form. Its problems are only a hint next to it until the
  first attempt to create the schema; from then on they are shown at the inputs.
- Only text that is no value (a number, a pattern) is refused in the browser. All
  rules are checked by the server.
- **`migration.auto`:** the process that replaces a panel starts the config with
  `skipAutoMigration`, so the user confirms the new table on the Migrate page. A
  normal start migrates as before.
- After the reload the schema has to be in the config. If it is not, the lines to
  add are shown again.

Known limits:

- Items of a list can have every type except lists, relations and files.
- Another tab that is open during a reload keeps the old schemas until it is
  loaded again.
- Leaving the page after the file was created and before the config was loaded
  asks first. The schema then appears after the next start of the panel.

### Release checklist

- (done) `panel` in `PACKAGES` of `.github/workflows/publish.yml`, before `cli`.
- (done) README, CHANGELOG, a datrix-web docs page and release notes.
- (done) The packed package contains the built web files.
- Set the version in every `package.json`, in `DATRIX_VERSION`
  (`datrix-web/src/data/constants.ts`) and wherever the docs and changelogs say
  "Unreleased". A push to `main` publishes.

## Tests

- Codec round trips, including values that look like tags.
- Server: missing or wrong token, foreign `Host` / `Origin`, unknown method,
  `raw`, writes to system tables, masked fields through `populate`, filters on
  secret fields.
- Data methods return the same result as calling `datrix` directly, and hooks run.
- Migrate and doctor against real databases, like the existing CLI tests.
- Browser smoke test: list, create, edit, delete.
