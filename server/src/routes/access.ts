import { Router } from "express";
import { loadConfig } from "../config.js";
import { compareInheritance, computeAccess } from "../index/access.js";
import { getIndex, getLastVerify, setLastVerify } from "../index/store.js";
import { buildObjectView, childrenOf, outsideSystems, refineGroupsLive } from "../index/view.js";
import { isSharingCatalog, SYSTEM_NOTE } from "../index/principals.js";
import { isTopLevel } from "../index/types.js";
import { effectivePrivileges } from "../databricks/effective.js";
import { liveInheritedRows } from "../databricks/live.js";
import { secretInheritedRows } from "../databricks/effective.js";
import { verifySecret, verifyAll } from "../index/verifyAll.js";
import { failureReason } from "../databricks/failure.js";
import { inScope } from "../databricks/limiter.js";
import { runSelect } from "../databricks/sql.js";
import type { ObjectType } from "../index/types.js";

const TYPES: ObjectType[] = ["catalog", "schema", "table", "view", "volume", "function", "connection", "secret", "external_location", "storage_credential"];
export const accessRoutes = Router();

// Read-only. Computes who can access one object from the index. With ?verify=1 it also
// reads the same object's inherited rows live from information_schema and compares.
accessRoutes.get("/api/objects/:type/*fullName", async (req, res) => {
  const type = req.params.type as ObjectType;
  const raw = (req.params as unknown as { fullName: string | string[] }).fullName;
  const fullName = Array.isArray(raw) ? raw.join("/") : raw;
  const idx = getIndex();
  if (!TYPES.includes(type)) { res.status(400).json({ error: "Unknown object type" }); return; }
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  const rows = computeAccess(idx, type, fullName);
  if (!rows) { res.status(404).json({ error: "Object not found in the index" }); return; }
  const objectView = buildObjectView(idx, type, fullName)!;
  await inScope("live", () => refineGroupsLive(objectView, (t, n, p) => effectivePrivileges(t, n, p), !isTopLevel(type) && isSharingCatalog(idx, fullName.split(".")[0]) ? SYSTEM_NOTE : undefined));
  const body: Record<string, unknown> = { fullName, indexedAt: idx.builtAt, rows, ...objectView };
  if (req.query.verify === "1") {
    const { warehouseId } = loadConfig();
    if (!warehouseId) { res.status(500).json({ error: "WAREHOUSE_ID is not set" }); return; }
    try {
      const cmp = await inScope("verify", async () => type === "secret"
        ? verifySecret(rows, (p) => secretInheritedRows(fullName, p))
        : compareInheritance(rows, await liveInheritedRows(warehouseId, type, fullName)));
      body.verify = { label: "Checked live just now", checkedAt: new Date().toISOString(), ...cmp };
    } catch (e) {
      body.verify = { error: failureReason(e) }; // shown as "not confirmed"
    }
  }
  res.json(body);
});

// Read-only. Checks every indexed object against the views' inherited rows, one query per view per catalog.
// Returns counts and rule texts only.
accessRoutes.get("/api/verify/all", async (_req, res) => {
  const idx = getIndex();
  const { warehouseId } = loadConfig();
  if (!idx || !warehouseId) { res.status(503).json({ error: "Index is not ready" }); return; }
  const started = Date.now();
  try {
    const r = await inScope("verify", () => verifyAll(idx, (query) => runSelect(warehouseId, query), undefined, secretInheritedRows));
    const out = { ...r, ms: Date.now() - started, checkedAt: new Date().toISOString() };
    setLastVerify(out);
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String((e as Error).message).slice(0, 200) });
  }
});

// The last verify result, or null. The tree uses it to flag objects.
accessRoutes.get("/api/verify/last", (_req, res) => {
  res.json(getLastVerify() ?? null);
});

// Children of a catalog (schemas) or a schema (tables, views, volumes, functions).
accessRoutes.get("/api/tree/children", (req, res) => {
  const idx = getIndex();
  const parent = String(req.query.parent ?? "");
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  res.json({ children: childrenOf(idx, parent) });
});

// Objects outside the data tree. For now: connection names.
accessRoutes.get("/api/tree/outside", (req, res) => {
  const idx = getIndex();
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  res.json(outsideSystems(idx, req.query.internal === "1"));
});
