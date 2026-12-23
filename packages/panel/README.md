# @datrix/panel

Local web panel for [Datrix](https://datrix.dev). Browse and edit the data of your project, apply migrations and repair the database in the browser.

## Installation

```bash
npm install -D @datrix/panel @datrix/cli
```

## Usage

Run it in the directory of your `datrix.config.ts`:

```bash
datrix panel
datrix panel --port 5000   # Fixed port (default: 4680, or the next free one)
datrix panel --no-open     # Print the link, don't open the browser
datrix panel --config ./config/datrix.config.ts
```

It connects to the database your config points at, also when that is a remote one. The adapter, host and database name are always visible in the top bar.

## Pages

| Page | What it does |
|---|---|
| Schemas | List with filters, sorting and paging; create, edit and delete records; choose related records with a search |
| New schema | Writes a schema file, adds it to the config, generates the types and opens the migration of the new table |
| System | Tables of plugins, relations and Datrix itself. Read-only |
| Migrate | Shows what has to change in the database, asks what Datrix cannot decide, applies it and reports the result of every step |
| Doctor | Same checks and repairs as `datrix doctor` |

The config is read at startup. Restart the panel after changing a schema by hand.

## Names and images

Related records are shown by name instead of by id. Choose the fields with `display` in the schema:

```typescript
defineSchema({
  name: "company",
  display: { label: "legalName", image: "https://cdn.example.com/{logoKey}" },
  fields: { legalName: { type: "string" }, logoKey: { type: "string" } },
})
```

Without it, the first of `name`, `title`, `email`, `slug`, `label`, `key` and `code` is used, then a unique text field. See the [docs](https://datrix.dev/docs/core/schema#display).

## Good to know

- **Hooks run.** Records are written through `datrix.create`, `update` and `delete`, so plugin and schema hooks run, including their side effects. There is no signed-in user in the panel.
- **Permissions do not apply.** They belong to `@datrix/api`.
- **Secret fields** are masked. The API plugin marks its password fields; mark your own with `sensitive: true` in the schema.
- **Not included yet:** uploading files and editing schemas.

## Security

The panel has full access to your database and is made for your own machine:

- It only listens on `127.0.0.1`.
- The printed link contains a token that is valid until you stop the panel. Treat it like a password.
- Images are only loaded from your file storage and from hosts named in a `display.image` template.
- Other websites cannot send requests to it, and it never shows the connection string.

## Programmatic use

`datrix panel` is a thin wrapper around `startPanel`:

```typescript
import { startPanel } from "@datrix/panel"
import getDatrix from "./datrix.config"

const datrix = await getDatrix()
const panel = await startPanel(datrix, { port: 4680 })
console.log(panel.url)

// Later: waits for a running migration
await panel.close()
await datrix.shutdown()
```

Changing the id type (`int` ↔ `uuid`) needs the `convertIds` option, which `datrix panel` sets. Without it, the panel refers to `datrix migrate`.
