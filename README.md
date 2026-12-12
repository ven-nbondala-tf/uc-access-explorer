# Access Explorer for Unity Catalog

A read-only Databricks App that shows who can access what in Unity Catalog. For a catalog, schema, table, view, volume, function, secret, connection, external location or storage credential it lists every principal with access, where the access comes from, who granted it, and whether the grant can actually be used.

The app never grants, revokes, creates or changes anything. It creates no secrets, tokens or credentials. It runs as its own service principal, with the credentials Databricks Apps supplies at runtime.

This version runs in **auditor mode**. User lookup mode (expanding groups and resolving a user to their groups) is not built yet.

![Inventory screen: one row per catalog with owner, reachable workspaces and counts.](docs/images/inventory.png)

*The Inventory screen, with demo data.*

## Read-only by design
- The app makes no write API calls anywhere. A test fails the build if one appears in the source.
- In testing, the audit log shows only read actions from the app's service principal.
- It runs with READ METADATA on the metastore, not as an admin.

## Requirements
- A Databricks workspace with Unity Catalog and Databricks Apps.
- One SQL warehouse the app can use to read `system.information_schema`.
- Databricks CLI v1.24.0 (the version tested) and Node.js (tested with v24.14.0).
- Tested on Databricks on AWS.

## Deploy in your workspace
The steps below deploy the app to your own workspace. Step 7 needs a workspace admin who is also a metastore admin. The deploy itself changes no grants.

1. **Install the tools.** Install the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install) (v1.24.0 was tested) and Node.js, then sign in:
   ```bash
   databricks auth login --host https://<workspace-host>
   ```
2. **Get the code.**
   ```bash
   git clone https://github.com/ven-nbondala-tf/uc-access-explorer.git
   cd uc-access-explorer
   ```
3. **Choose one SQL warehouse** and note its ID:
   ```bash
   databricks warehouses list
   ```
4. **Create `.env`.** Copy `.env.example` to `.env` and set `DATABRICKS_HOST` (the workspace URL, no trailing slash) and `BUNDLE_VAR_warehouse_id`. Optionally set `BUNDLE_VAR_workspace_labels` to show workspace names instead of IDs. `.env` is ignored by git.
5. **Deploy.**
   ```bash
   scripts/install.sh
   ```
   It installs the dependencies, builds the app, runs `databricks bundle deploy` and `databricks bundle run`, and prints the app URL. It creates no secrets or tokens.
6. **Find the app's service principal.** Databricks Apps created it for you:
   ```bash
   databricks apps get uc-access-explorer -o json
   ```
   Copy `service_principal_client_id` (the application ID) and `service_principal_id` (the number). Run `databricks metastores current` for the metastore ID.
7. **Grant what the app reads.** As the workspace and metastore admin, follow [docs/setup-auditor.md](docs/setup-auditor.md): `READ_METADATA` on the metastore, two entitlements, and `CAN_USE` on the warehouse. Do not make the service principal an admin. The app starts before the grants exist, so press **Rebuild index** once after this step.
8. **Choose who can open the app.** Give `CAN_USE` on the app only to admins and auditors. Anyone who can open it sees the grants on every object.
9. **Open the app.** Open the root URL first so Databricks completes sign-in. The first visit may show an account chooser and a consent page. Review it and click Allow. `/api/health` returns `{"ok":true}`. The index builds in under a minute on a small metastore, and secrets finish in the background. Then press **Verify against Unity Catalog**.

To update, run `git pull` and `scripts/install.sh` again. To remove the app, see Cleanup.

If something looks empty or wrong:
- No catalogs or empty counts: `READ_METADATA` on the metastore is missing.
- "Not confirmed: ... secrets could not be listed": the `workspace-access` entitlement is missing.
- "Index failed" with a SQL error: the service principal has no `CAN_USE` on the warehouse, or the warehouse is not running.
- An isolated catalog is missing: bind it to the workspace that runs the app, as described on the Workspaces screen.

## What the Objects screen shows
- A tree of catalogs, schemas, tables and views, volumes and functions. Internal catalogs are hidden behind "Show internal catalogs". System catalogs are labelled "System".
- For the selected object: owner, catalog isolation and bound workspaces, four counts (principals that hold SELECT, principals that hold MODIFY, principals through inherited grants, principals granted on the object itself), and a table of principals filtered by All, Direct or Inherited.
- A **Why** panel for the selected row: the grant, who granted it, how it is inherited, and a check of the two requirements `USE CATALOG` and `USE SCHEMA`, each with a check mark, a cross, or "can't confirm in auditor mode", and where it comes from. If a requirement fails, the heading says the privilege can't be used, the row is muted and tagged "can't be used", and the count card says how many principals can't use their grant.
- One line for catalog-level `BROWSE`: "Can browse this catalog's metadata". The views do not report `BROWSE` as inherited per object, so it is shown separately.
- The mode badge, the index age, **Rebuild index**, and **Verify against Unity Catalog**.

![Objects screen with the Why panel open for a group that holds SELECT on a table.](docs/images/objects-why-panel.png)

*The Objects screen. The Why panel shows the grant and the two requirements, USE CATALOG and USE SCHEMA.*

## Inventory screen
One row per catalog: owner, isolation, the workspaces it can be reached from, and counts of schemas, tables and views, grants and principals. Open catalogs show "All workspaces on this metastore". Isolated catalogs list the workspaces they are bound to, with "(read-only)" for read-only bindings and "(this workspace)" for the workspace the app runs in. Workspaces show as IDs. To show names, set `BUNDLE_VAR_workspace_labels` in `.env` to `id=label,id=label`.

The filters combine. Workspace keeps the catalogs reachable from that workspace. Object type and Owner count matching objects per catalog, and the owner filter matches the owner of any object, not only the catalog. Everything on this screen comes from the in-memory index, with no extra calls to Databricks. Connections, external locations and storage credentials are counted below the table as "External access".

## Principals screen
Search for a user, group or service principal. Only principals that hold a grant or own an object are listed. The screen shows every object in the index the principal holds a privilege on, directly or through its schema, catalog or the metastore, with where each grant comes from. Grants come first. Objects the principal only owns are in a collapsed "Owns N objects" section, shown as "All (as owner)". A grant of `ALL PRIVILEGES` reads "ALL PRIVILEGES".

For groups and service principals, "Check live" also asks Unity Catalog which grants the principal receives through its parent groups, one call per securable, three at a time. The default scope is catalogs, schemas and the objects outside catalogs. The wider scope adds tables, volumes, functions and secrets, and stops after 400 calls. A securable whose call fails is reported as "not confirmed", never as "no grants" (see How it works). Delta Sharing catalogs, such as the `samples` catalog, are not checked live and are labelled "Delta Sharing catalog: live checks not available". The `system` catalog is checked like any other, so you can see who can read `system.access.audit` and `system.billing`. For a user the screen shows direct grants only. Grants through the user's groups need user lookup mode.

![Principals screen: a group with its grants and the live check for grants through parent groups.](docs/images/principal.png)

*The Principals screen after "Check live".*

## How it works
The app reads `system.information_schema` through one SQL warehouse and builds an in-memory index at start-up (one query per privilege view per catalog, 3 parallel calls at most, with retry on HTTP 429). Catalogs and their workspace bindings come from the Unity Catalog API.

- The index keeps only direct grants (`inherited_from = 'NONE'`). Inheritance is computed from the hierarchy (schema, catalog) plus the metastore grants, so inherited rows are never multiplied across child objects.
- A privilege is inherited only when it applies to the child type. For example, `SELECT` reaches tables and views, `READ VOLUME` reaches volumes, `EXECUTE` reaches functions, `BROWSE` is not inherited.
- Databricks-created tables are left out: `__materialization_mat_<uuid>_*` (backing tables of materialized and metric views) and `event_log_<uuid>` (pipeline event logs). They appear in `information_schema` but are not objects anyone is granted access to.
- Requirement checks for a user or service principal use the index. For a group whose requirement the index cannot meet, the app makes a live effective-permissions call with `principal=<group>`, which includes parent-group grants, and shows a definite answer. These calls use the same 3-call limit. Users stay "can't confirm in auditor mode" when only a group could supply the requirement.

- **A failed call is "not confirmed", never "no access".** Every live call (the Why panel, the principal check, Verify, secrets, the index build) shows "not confirmed" when it fails after its retries. HTTP 403 is treated the same way: a 403 on a live check depends on the app's own visibility of that object (the same call can succeed for one caller and return 403 for another), not on the principal being checked, so it says nothing about that principal's access. A group that holds no grant on an object the app can see returns an empty list, not a 403.
- Delta Sharing catalogs are left out of live checks. On the test metastore the `samples` catalog returned 403 for every object, so the app does not ask and labels it "Delta Sharing catalog: live checks not available". The catalog API reports `samples` as a system catalog, like `system`, so the app recognises it by name. The `system` catalog answers normally and is checked. Grants in the skipped catalogs still come from the index.
- Status shows calls, retries and failures separately for the index, secrets, verify and live checks.

## Workspaces screen
Shows which workspaces can reach each catalog: open catalogs are reachable from every workspace on the metastore, isolated ones only from the workspaces they are bound to (read-write or read-only). A second table lists external locations and storage credentials with their isolation mode and bindings, and connections as "Workspace binding not supported". The side panel lists what the app can and cannot do and the app's own call counts. It also gives the governance-workspace step as reference text; the app never makes that change.

![Workspaces screen: catalogs by workspace, external access, and how the app reads.](docs/images/workspaces.png)

*The Workspaces screen.*

## Verify against Unity Catalog (safeguard)
The privilege rules were tested against a limited set of privilege and object combinations. Your workspace may have others. Use **Verify against Unity Catalog** (top right) as the safeguard:

- It runs one query per privilege view per catalog and compares every object's computed `CATALOG` and `SCHEMA` inheritance with the rows the views report as inherited.
- Objects that differ are marked with `!` in the tree and flagged on their page. A banner gives the totals.
- Metastore-level grants are not part of the comparison, because the views never report them as inherited.
- **Check live** in the Why panel (`GET /api/objects/<type>/<full name>?verify=1`) runs the same comparison for one object and labels the result "Checked live just now".

Run it after the first deploy and after large changes to grants. A mismatch means the applicability rules in `server/src/index/access.ts` need an update for that privilege and object type.

## Run the tests
`npm install`, then `npm test`. The tests use invented, sanitized fixtures and make no network calls. They include a check that the source contains no write call to Databricks.

## Known limits
- Auditor mode cannot show group members and cannot resolve a user to their groups. Groups are listed as granted.
- Principal types are inferred from the name, because `information_schema` returns only the name: an email is a user, a UUID is a service principal (its application ID), anything else is shown as a group.
- A group shown with a cross for a requirement has no effective permission in Unity Catalog's answer. The live call reflects Unity Catalog's own view of group membership, which can lag behind a membership change by several minutes.
- Isolated catalogs that are not bound to the app's workspace are invisible. A read-only workspace binding is the documented fix and is untested here.
- Connections, external locations and storage credentials are listed with their direct grants only. The app never selects `connection_options`, `url` or any credential column, and a test fails if a connection response contains one.
- Secrets have no `information_schema` view, so the app lists them schema by schema and reads each secret's grants with one call. The index is ready first and secrets finish in the background. A secret inherits only general privileges such as `MANAGE`, and Verify can find missing inherited rows but not extra ones. Details are in [docs/how-secrets-work.md](docs/how-secrets-work.md).
- External locations: not tested on a real object. The app reads each visible location's isolation mode (one call each) and bindings. Storage credentials show bindings only, so an empty list reads "Open or unbound". The app's service principal could not see the internal managed storage location.
- Credentials (service credentials) and shares are not in this version. Shares are documented only: creating a data-to-data recipient with a made-up identifier is rejected by Delta Sharing, so they could not be tested live.
- The sample catalog is skipped for live checks by name, because it reports the same catalog type as system.
- Row filters, column masks and ABAC policies are not evaluated. The app shows privileges only.
- The ownership and `MANAGE` shortcuts are applied as documented. The metastore admin shortcut cannot be detected in auditor mode.
- The data is a point in time: the index is built at start-up and on **Rebuild index**. Memory use on a very large metastore is not measured.
- Workspace-local groups cannot hold Unity Catalog grants. Only account groups appear.

## Things to know about Unity Catalog
These are observations from testing this app, not documented guarantees.
- A `USE CONNECTION` grant on the metastore succeeds but does not apply to any connection. Grant it on each connection. The app shows it only on the metastore, never as inherited. Connections have no workspace bindings.
- A grant made to a group that was deleted and recreated with the same name returned success but had no effect in our tests. Avoid reusing group names.

## Cleanup
Do these in order. Deleting the app also deletes its service principal, which is why the revokes come first.
1. Revoke `READ_METADATA` on the metastore:
   ```bash
   databricks api patch /api/2.1/unity-catalog/permissions/metastore/<metastore-id> \
     --json '{"changes":[{"principal":"<app-sp-application-id>","remove":["READ_METADATA"]}]}'
   ```
2. Remove both entitlements:
   ```bash
   databricks api patch /api/2.0/preview/scim/v2/ServicePrincipals/<app-sp-id> \
     --json '{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"remove","path":"entitlements","value":[{"value":"workspace-access"},{"value":"databricks-sql-access"}]}]}'
   ```
3. Remove the app's `CAN_USE` in the warehouse's Permissions dialog. The dialog lists the app's service principal by name, as `app-<id> <app-name>`, not by application ID. A PATCH cannot remove it, and a PUT replaces the whole list.
4. Load `.env` and destroy the app:
   ```bash
   set -a; . ./.env; set +a
   databricks bundle destroy
   ```

## Roadmap
- User lookup mode: expand groups and resolve a user to their groups.
- Scheduled index rebuild.
- Service principal display names instead of application IDs.
- Shares and service credentials.
- Read-only workspace bindings, tested on a second workspace.

## License
Apache 2.0. See `LICENSE`.

Not affiliated with or endorsed by Databricks.
