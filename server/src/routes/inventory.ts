import { Router } from "express";
import { loadConfig } from "../config.js";
import { getIndex } from "../index/store.js";
import { buildWorkspaces } from "../index/workspaces.js";
import { buildInventory } from "../index/inventory.js";
import { LIVE_CAP, liveTargets, principalAccess, runLiveCheck, searchPrincipals } from "../index/principals.js";
import { effectivePrivileges } from "../databricks/effective.js";
import { principalKind } from "../index/view.js";
import { inScope } from "../databricks/limiter.js";

export const inventoryRoutes = Router();
const one = (v: unknown) => (typeof v === "string" ? v : "");

// Read-only. Counts and names from the index. No Databricks calls.
inventoryRoutes.get("/api/inventory", (req, res) => {
  const idx = getIndex();
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  const { workspaceLabels, workspaceId } = loadConfig();
  res.json(buildInventory(idx, { workspace: one(req.query.workspace), type: one(req.query.type), owner: one(req.query.owner), internal: req.query.internal === "1" }, workspaceLabels, workspaceId));
});

// Read-only. From the index: isolation and bindings per catalog, and the app's own facts.
inventoryRoutes.get("/api/workspaces", (req, res) => {
  const idx = getIndex();
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  const { workspaceLabels, workspaceId } = loadConfig();
  res.json(buildWorkspaces(idx, workspaceLabels, workspaceId, process.env.DATABRICKS_CLIENT_ID, req.query.internal === "1"));
});

inventoryRoutes.get("/api/principals/search", (req, res) => {
  const idx = getIndex();
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  res.json({ matches: searchPrincipals(idx, one(req.query.q)) });
});

inventoryRoutes.get("/api/principals/access", (req, res) => {
  const idx = getIndex();
  const name = one(req.query.name);
  if (!idx) { res.status(503).json({ error: "Index is not ready" }); return; }
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  res.json({ indexedAt: idx.builtAt, ...principalAccess(idx, name, one(req.query.tab) || undefined, Number(req.query.offset) || 0, Number(req.query.limit) || 100) });
});

const scopeOf = (v: unknown): "levels" | "all" => (v === "all" ? "all" : "levels");

// The number of calls a live parent-group check would make, so the user can confirm first.
inventoryRoutes.get("/api/principals/live-plan", (req, res) => {
  const idx = getIndex();
  const name = one(req.query.name);
  if (!idx || !name) { res.status(400).json({ error: "Index not ready or name missing" }); return; }
  const kind = principalKind(name);
  if (kind === "user") { res.json({ allowed: false, reason: "Auditor mode shows a user's direct grants only." }); return; }
  const calls = liveTargets(idx, scopeOf(req.query.scope)).length;
  res.json({ allowed: true, calls, cap: LIVE_CAP, truncated: calls > LIVE_CAP });
});

// Read-only. See runLiveCheck: a call that fails is reported as not confirmed, never as "no grants".
inventoryRoutes.get("/api/principals/live", async (req, res) => {
  const idx = getIndex();
  const name = one(req.query.name);
  if (!idx || !name) { res.status(400).json({ error: "Index not ready or name missing" }); return; }
  if (principalKind(name) === "user") { res.status(400).json({ error: "Auditor mode shows a user's direct grants only." }); return; }
  res.json(await inScope("live", () => runLiveCheck(idx, name, scopeOf(req.query.scope), effectivePrivileges)));
});
