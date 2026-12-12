# How secrets work in Access Explorer

This page holds the detail behind the secrets limit in the README. The app reads secrets metadata only: names, owners and grants. It never reads a secret value.

## Listing
- Secrets have no `information_schema` view.
- One unfiltered list call is rejected by Unity Catalog, so the app lists secrets schema by schema, three calls at a time, and reads each secret's direct grants with one call.
- The index is marked ready first. Secrets finish in the background, and the tree shows "Secrets: indexing..." until then.
- Secrets are shown only for schemas where the app's service principal is allowed to list them.
- Catalogs that cannot hold secrets (Delta Sharing and foreign catalogs) are not asked. A "not supported" answer is treated as an answer, not a failure.
- A failed list, or a failed grants read, is shown as "not confirmed", never as "no secrets" or "no grants".

## Inheritance
- A secret inherits only general privileges from its schema and catalog, such as `MANAGE`, `ALL PRIVILEGES` and `APPLY TAG`.
- `READ SECRET` and `WRITE SECRET` cannot be granted on a schema or catalog, so they are never inherited.
- `CREATE SECRET` can be granted on a catalog or schema. It applies to creating secrets there, not to existing ones.

## Verify
- Verify asks `effective-permissions/secret/<name>` about every principal that has an inherited row. The call without a principal returns only the caller's rows.
- It finds inherited rows the app computed that Unity Catalog does not report. It cannot find extra ones.
- If the call fails, the secret is counted as "not confirmed", not as a match and not as a mismatch.
