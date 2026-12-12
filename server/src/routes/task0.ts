import { Router } from "express";
import { envVariableNames, loadConfig } from "../config.js";
import { runSelect } from "../databricks/sql.js";

// Task 0 route. Read-only. It records:
//  - the names (never the values) of the environment variables the platform injects,
//  - which information_schema privilege views exist, their columns, and row counts.
// It never returns row contents, principal names or any value from the environment.

const VIEWS = [
  "catalog_privileges",
  "schema_privileges",
  "table_privileges",
  "volume_privileges",
  "routine_privileges",
  "connection_privileges",
  "external_location_privileges",
  "credential_privileges",
  "storage_credential_privileges",
  "metastore_privileges",
  "share_recipient_privileges",
] as const;

interface ViewReport {
  view: string;
  exists: boolean;
  columns?: string[];
  rowCount?: number;
  distinctGrantees?: number;
  inheritedFromValues?: string[];
  ms?: number;
  error?: string;
}

async function inspectView(warehouseId: string, view: string): Promise<ViewReport> {
  try {
    const cols = await runSelect(
      warehouseId,
      `SELECT column_name FROM system.information_schema.columns WHERE table_schema = 'information_schema' AND table_name = '${view}' ORDER BY ordinal_position`,
    );
    const columns = cols.rows.map((r) => String(r[0]));
    if (columns.length === 0) return { view, exists: false };
    const hasGrantee = columns.includes("grantee");
    const hasInherited = columns.includes("inherited_from");
    const count = await runSelect(
      warehouseId,
      hasGrantee
        ? `SELECT COUNT(*), COUNT(DISTINCT grantee) FROM system.information_schema.${view}`
        : `SELECT COUNT(*) FROM system.information_schema.${view}`,
    );
    const report: ViewReport = {
      view,
      exists: true,
      columns,
      rowCount: Number(count.rows[0]?.[0] ?? 0),
      ms: count.ms,
    };
    if (hasGrantee) report.distinctGrantees = Number(count.rows[0]?.[1] ?? 0);
    if (hasInherited) {
      const inh = await runSelect(
        warehouseId,
        `SELECT DISTINCT inherited_from FROM system.information_schema.${view} LIMIT 20`,
      );
      report.inheritedFromValues = inh.rows.map((r) => String(r[0]));
    }
    return report;
  } catch (e) {
    return { view, exists: false, error: String((e as Error).message).slice(0, 200) };
  }
}

export const task0 = Router();

task0.get("/api/task0", async (_req, res) => {
  const { warehouseId } = loadConfig();
  const out: Record<string, unknown> = {
    environmentVariableNames: envVariableNames(),
    warehouseConfigured: Boolean(warehouseId),
  };
  if (!warehouseId) {
    res.json({ ...out, error: "WAREHOUSE_ID is not set" });
    return;
  }
  try {
    const who = await runSelect(
      warehouseId,
      "SELECT current_user() FROM system.information_schema.catalogs LIMIT 1",
    );
    out.runningAsServicePrincipal = who.rows.length > 0;
  } catch (e) {
    out.whoamiError = String((e as Error).message).slice(0, 200);
  }
  const views: ViewReport[] = [];
  for (const v of VIEWS) views.push(await inspectView(warehouseId, v));
  out.views = views;
  res.json(out);
});
