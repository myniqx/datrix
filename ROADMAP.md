# Roadmap

## Principles

- The same query gives the same result on every adapter. Exceptions need a good
  reason and a place in the docs.
- Accepted exceptions: the sort order of text and case-insensitive searches
  (`$i...`), because they follow the language settings of the database. Never
  block a user from choosing a language (Turkish: ş after s).
- "not X" filters include records without a value.
- No tests for a single adapter. Adapter code is reached through shared
  end-to-end tests that run on every database with the same expected result.
- Tests check the complete, exact result, not just the rows that came back.
- No push before all tests pass on every database with exit code 0.

## Known gaps

- MySQL plans deep manyToMany filters very slowly (9 s for 8 levels).
- Names over 63 characters are refused by PostgreSQL only.
- JWTs stay valid after a password reset until they expire.
- `file` fields always point to `media`; another upload `modelName` probably
  breaks them. Not tested.
- File limits are not checked when the link is written from the media side.
- The Fastify and Koa setup from the docs is not tested.
- `publish.yml` fails when a second push arrives before npm shows a version that
  was just published (409). Harmless, run it again.
- The eslint packages in the root are unused, there is no eslint config.

## Decided

- Empty values count as the lowest value in `orderBy`: first with `asc`, last
  with `desc`. `id` is always the last sort key.
- The API stores login emails in lower case. Old accounts with capitals open with
  the spelling they were registered with; the docs have a script to lower them.
- json adapter: the `standalone` option stays. The old json-only tests in
  `packages/adapter-json/tests` are not continued.
- `disconnect: [id]` on a belongsTo clears the link whatever the id is.
- Function defaults are not applied to existing rows; migrate asks.

## Later releases

- Panel: edit existing schemas, file upload
- Automated browser tests for the panel
- Lock against two migrations running at the same time
