# @datrix/api-upload

## Unreleased

### Patch Changes

- **Fixed:** the package had no type declarations although its `package.json` pointed to them.
- **Breaking:** `allowedTypes` and `maxSize` of a `file` field are enforced when a file is linked to a record, with a `DatrixValidationError` that names the field. They were accepted in schemas but never checked. Takes one extra query, and none if no such field is written.
- `*/*` and `*` in `allowedMimeTypes` allow every type; they refused all of them.

## 0.3.2

### Patch Changes

- Released alongside `@datrix/core` 0.3.2; no changes in this package.

## 0.3.1

### Patch Changes

- Released alongside `@datrix/core` 0.3.1 (type fixes); no changes in this package.

## 0.3.0

### Minor Changes

- **Node 22 required:** `engines.node` is now `>=22.0.0`.
- Support for `idType: "uuid"` (requires `@datrix/core` 0.3.0 and `@datrix/api` 0.3.0): `DELETE /upload/:id` accepts uuid ids.

## 0.2.0

### Breaking / behavior changes

- **`POST /upload` and `DELETE /upload/:id` now require authentication and
  permission checks** (previously bypassed auth/permission middleware
  entirely).
- **Direct CRUD writes on the media model are denied by default**
  (`create`/`update` default to `false`); uploads remain the only write path.
- **`sharp` is now a regular dependency** (needed for image content
  verification); the optional-dependency guard was removed.

### Fixes

- Declared image MIME types are now verified against actual file content
  (`sharp` metadata) instead of trusting the client-declared type.
- Local provider now guards against path traversal via `key` in
  `delete`/`exists`/`getUrl`.
- Orphaned storage files on DB-insert failure, and orphaned original/variant
  files on partial variant-generation failure, are now cleaned up.
- Media delete now removes the DB record first, then best-effort deletes
  storage objects, so a missing storage file no longer makes a record
  permanently undeletable.
- Fixed the S3 provider's SigV4 signing (mismatched/missing `x-amz-date`
  header — requests could never authenticate against real S3) and
  non-URI-encoded canonical paths.
- `traverse()` in `injectUrls` no longer destroys `Date` values in API
  responses; URL injection no longer triggers on unrelated schemas that
  happen to have a string `key` field.
- Non-numeric upload ids now return 404 instead of reaching the executor as
  `NaN`; `maxSize` is checked against `Content-Length` before buffering the
  request body.

