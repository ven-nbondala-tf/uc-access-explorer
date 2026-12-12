# Changelog

## 0.1.1

- Removed the `/api/task0` route, a leftover from development.
- `scripts/install.sh` runs `npm ci`, so a deploy installs exactly the versions in the lock file.
- README: the deploy intro now says step 7 (the grants) needs a workspace admin who is also a metastore admin.
- `.gitignore` ignores `_local/`.
- Retaken Workspaces screenshot.
- README: consent page, rebuild after grants, cleanup order and commands.

## 0.1.0

First release. Auditor mode only: the app shows what the index and Unity Catalog report, and never changes anything.

- Objects screen: tree of catalogs, schemas, tables, views, volumes, functions, secrets, connections, external locations and storage credentials, with owner, isolation, who can access each object, where each grant comes from, and a Why panel that checks `USE CATALOG` and `USE SCHEMA`.
- Inventory screen: one row per catalog with owner, isolation, reachable workspaces and counts, with workspace, object type and owner filters.
- Principals screen: everything granted to a user, group or service principal, and a live check for grants received through parent groups.
- Workspaces screen: isolation and workspace bindings per catalog, bindings and isolation for external locations, and what the app can and cannot do.
- Verify against Unity Catalog: compares every computed inherited grant with Unity Catalog's own answer, including secrets.
- A failed call is "not confirmed", never a tick, a cross or "none". HTTP 403 on a live check is "not confirmed" too, because it depends on the app's own visibility of the object.
- Delta Sharing catalogs (such as `samples`) are not checked live and are labelled "Delta Sharing catalog: live checks not available". The `system` catalog is checked.
- Fix: HTTP 429 responses nested in the SDK's error object were not retried. They are now, with the shared limit of three calls at a time.
- Status shows calls, retries and failures for the index, secrets, verify and live checks.
- Optional `BUNDLE_VAR_workspace_labels` shows names instead of workspace IDs.

Known limits are listed in the README.
