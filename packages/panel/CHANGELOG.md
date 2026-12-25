# @datrix/panel

## 0.4.0

First release. Start it with `datrix panel`.

- Browse records with filters, sorting, paging and column selection; open a record with everything it is related to.
- Create, edit and delete records, with an input for every field type and a search for related records.
- Related records are shown by name and with a small image, from the `display` option of the schema or from common fields such as `name` and `title`.
- JSON values are colored and can be folded.
- **Migrate:** the plan with every change, questions about renames and existing rows, an input for the value of rows without one, values that do not fit a new type, duplicates with links to their records, confirmation, and the result of each change. Links to the doctor when a unique index is missing, tables on MySQL / MariaDB ignore case and accents, or indexes of an older version do not help with sorting.
- **New schema:** a form with a preview of the code. Writes the schema file, adds it to the list of schemas in projects with a simple layout and shows the lines to add in others, loads the config again without a new link, generates the types and opens the migration of the new table.
- **Doctor:** the checks and repairs of `datrix doctor`, with a link to the records that lack a required value.
- System tables are read-only, `sensitive` fields are masked.
- Images are only loaded from the file storage and from hosts named in the config.
- Listens on `127.0.0.1` only and needs the token from the printed link.
