# Setup: auditor mode

The app runs as its own service principal. Databricks Apps creates it when the app is created and supplies its credentials to the app at runtime. You do not create a secret, a token or any credential for it.

Do these steps as a workspace admin who is also a metastore admin. The app and the install script never change grants, entitlements or permissions.

Replace the placeholders:
- `<app-sp-application-id>`: the application ID of the app's service principal. Find it in the workspace under Compute, then Apps, then `uc-access-explorer`, then the service principal shown on the app page. Or run `databricks apps get uc-access-explorer` and read the service principal client ID.
- `<app-sp-id>`: the numeric ID of the same service principal (Settings, Identity and access, Service principals).
- `<metastore-id>`: run `databricks metastores current`.
- `<warehouse-id>`: the one SQL warehouse the app uses. It is the value you set as `BUNDLE_VAR_warehouse_id`.

## 1. READ METADATA on the metastore

This lets the app read every principal's grants. Nothing else is granted.

```bash
databricks api patch /api/2.1/unity-catalog/permissions/metastore/<metastore-id> \
  --json '{"changes":[{"principal":"<app-sp-application-id>","add":["READ_METADATA"]}]}'
```

## 2. Entitlements: workspace-access and databricks-sql-access

The app needs `databricks-sql-access` to run SQL, and `workspace-access` to list secrets. A service principal with only `workspace-consume` gets 403 on the secrets list.

```bash
databricks api patch /api/2.0/preview/scim/v2/ServicePrincipals/<app-sp-id> \
  --json '{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"add","path":"entitlements","value":[{"value":"workspace-access"},{"value":"databricks-sql-access"}]}]}'
```

## 3. CAN USE on one SQL warehouse

```bash
databricks api patch /api/2.0/permissions/warehouses/<warehouse-id> \
  --json '{"access_control_list":[{"service_principal_name":"<app-sp-application-id>","permission_level":"CAN_USE"}]}'
```

## 4. Who can open the app

Give `CAN_USE` on the app only to admins and auditors. The app shows who can access every object, so anyone who can open it can read that.

## Remove the grants

Run these before you delete the app. Deleting the app also deletes its service principal.

```bash
databricks api patch /api/2.1/unity-catalog/permissions/metastore/<metastore-id> \
  --json '{"changes":[{"principal":"<app-sp-application-id>","remove":["READ_METADATA"]}]}'

databricks api patch /api/2.0/preview/scim/v2/ServicePrincipals/<app-sp-id> \
  --json '{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"remove","path":"entitlements","value":[{"value":"workspace-access"},{"value":"databricks-sql-access"}]}]}'
```

Remove the app's `CAN_USE` in the warehouse's Permissions dialog. The dialog lists the app's service principal by name, as `app-<id> <app-name>`, not by application ID. A PATCH cannot remove it, and a PUT replaces the whole list.

## Check

Open the app. The health route `/api/health` returns `{"ok":true}`. Do not grant the service principal an admin role for auditor mode. Admin membership belongs to the optional user lookup mode.
