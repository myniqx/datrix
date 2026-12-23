# Release plan

Open work and decisions for the next release (after 0.3.2). Panel design and its
bug list are in `PANEL_PLAN.md`. Update this file when a job is finished.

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

## Open jobs

In this order:

1. [ ] Code review of local `main` by the maintainer, before anything is pushed
2. [ ] Publish 0.3.3 (`@datrix/api` only): push `release/0.3.3` to `main`, check
       the workflow and npm, open the security advisory, merge the branch into
       local `main`. Must come before the code of the next release is public,
       because that code contains the same security fixes
3. [ ] Decide the two points under "Found by the shared tests"
4. [ ] Decide: remove `examples/express-app`
5. [ ] Panel tested by hand, including the form for a new schema. Not tried in a
       browser on MariaDB yet
6. [ ] Version number (0.4.0 suggested, there are breaking changes) in all
       packages and `DATRIX_VERSION`, dates in the changelogs and release notes,
       "New (Unreleased)" marks in the docs
7. [ ] Full test run on all five databases, int and uuid ids, after the last
       change
8. [ ] Push. A push to `main` publishes every package whose version is not on
       npm, `@datrix/panel` was never published
9. [ ] Clean up the merged worktrees and `worktree-agent-*` branches

## Finished jobs

- [x] `jiti` as a dependency of the CLI, guard test for missing dependencies
- [x] `pnpm smoke`: clean install of the packed packages, also in `publish.yml`
- [x] Type declarations of adapter-postgres, adapter-mongodb and api-upload
- [x] The doctor reports empty required fields
- [x] Panel: create a schema, server side
- [x] Relation writes and populate: comparison test on every database
- [x] Panel: form for a new schema. A reload from the panel does not migrate,
      even with `migration.auto: true`
- [x] MySQL and MariaDB (merged together with the sorting job): exact text equality and `unique`, `collation` option,
      `doctor --fix` converts tables with our old default, MariaDB 10.11+

1. [x] API tests: password reset, sessions, JWT errors (security code that no
       test runs today)
2. [x] Sorting: null values in the same place everywhere, sort language option
       for MongoDB and json
3. [x] Relation writes, approved: an unknown id on `hasOne` / `hasMany` is
       refused and keeps the old links; nested `update` / `delete` only reach
       records that belong to the parent, others are refused
4. [x] Weak tests: about 49 places only loop over the returned rows
5. [x] Adapter code no test runs: measure with the shared tests on each
       database, then add a case to the shared tests. Code that cannot be
       reached through core goes on a list for review
6. [x] Unused code: about 60 functions are used nowhere. Remove those that are
       not exported, list the exported ones for review
7. [x] `migrate` refers to the doctor when old indexes make sorting slow
       (PostgreSQL, MongoDB), as it does for text comparison
8. [x] Coverage threshold for functions: 90 (reached: 90.9 %) for core, api,
       api-upload, cli, panel and adapter-json. No percentage for the adapters
       that need a database

- [x] Merge all branches, full test run on all five databases, int and uuid ids
      (54597c2: 0 failed)

## Found by the shared tests, needs a decision

- Changing the type of a field on a table with rows gives another result per
  database, and values that do not fit break the migration halfway on SQL while
  json and MongoDB keep them. Proposal: `migrate` checks the rows first and uses
  the same conversion everywhere, as it does for `unique` and `required`.
- MySQL / MariaDB: an outdated enum check of an existing table is only corrected
  when the field changes. The doctor does not look for it.

## Known gaps, not planned yet

- MySQL plans deep manyToMany filters very slowly (9 s for 8 levels).
- Names over 63 characters are refused by PostgreSQL only.
- JWTs stay valid after a password reset until they expire.
- `file` fields always point to `media`; another upload `modelName` probably
  breaks them. Not tested.
- File limits are not checked when the link is written from the media side.
- The Fastify and Koa setup from the docs is not tested.
- `examples/express-app` is outdated (imports from `datrix/api`): rewrite or
  remove.
- The eslint packages in the root are unused, there is no eslint config.

## Decided

- Empty values count as the lowest value in `orderBy`: first with `asc`, last
  with `desc`. `id` is always the last sort key.
- Security: 0.3.3 with two fixes for `@datrix/api` only is ready on the local
  branch `release/0.3.3`, made from 0.3.2. After its push, merge it into local
  `main`.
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
