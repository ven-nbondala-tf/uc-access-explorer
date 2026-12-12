import { runSelect } from "../databricks/sql.js";
import { getCatalogBindings, getLocationIsolation, listCatalogs, listSecretsIn } from "../databricks/unity.js";
import { directGrants } from "../databricks/effective.js";
import { inScope, resetScope, scopeStats } from "../databricks/limiter.js";
import { loadConfig } from "../config.js";
import { buildIndex, indexSecrets } from "./build.js";
import type { VerifyAllResult } from "./verifyAll.js";
import type { Index } from "./types.js";

export type IndexState = "empty" | "building" | "ready" | "failed";

let state: IndexState = "empty";
let current: Index | undefined;
let lastError: string | undefined;
let building: Promise<void> | undefined;
export type SecretsState = "idle" | "indexing" | "done";
let secretsState: SecretsState = "idle";
let secretsMs = 0;

export function getIndex(): Index | undefined {
  return current;
}

// Rebuild the index from Databricks. Reads only. Concurrent calls share one build.
export function rebuildIndex(): Promise<void> {
  if (building) return building;
  const { warehouseId } = loadConfig();
  if (!warehouseId) {
    state = "failed";
    lastError = "WAREHOUSE_ID is not set";
    return Promise.resolve();
  }
  state = "building";
  lastError = undefined;
  resetScope("index");
  resetScope("secrets");
  building = (async () => {
    try {
      current = await inScope("index", () => buildIndex({
        sql: (query) => runSelect(warehouseId, query),
        listCatalogs,
        getBindings: getCatalogBindings,
        getLocationIsolation,
      }));
      state = "ready";
      // Secrets finish in the background. The index is usable without them.
      const mine = current;
      secretsState = "indexing";
      const t0 = Date.now();
      void inScope("secrets", () => indexSecrets(mine, { listSecrets: listSecretsIn, directGrants }, () => current === mine))
        .catch(() => {})
        .finally(() => { if (current === mine) { secretsState = "done"; secretsMs = Date.now() - t0; } });
    } catch (e) {
      state = "failed";
      lastError = String((e as Error).message).slice(0, 200);
    } finally {
      building = undefined;
    }
  })();
  return building;
}

// Counts and timings only. No object names, principal names or row contents.
export function indexStatus() {
  const idx = current;
  const byType: Record<string, { objects: number; grantRows: number }> = {};
  if (idx) {
    for (const o of idx.objects.values()) {
      const t = (byType[o.type] ??= { objects: 0, grantRows: 0 });
      t.objects++;
      t.grantRows += o.grants.length;
    }
  }
  const catalogs = idx ? [...idx.catalogs.values()] : [];
  return {
    state,
    secrets: secretsState,
    secretsMs,
    error: lastError,
    builtAt: idx?.builtAt,
    durationMs: idx?.durationMs,
    phases: idx?.timings,
    byType,
    metastoreGrantRows: idx?.metastoreGrants.length,
    catalogs: {
      total: catalogs.length,
      isolated: catalogs.filter((c) => c.isolationMode === "ISOLATED").length,
      isolatedWithBindingInfo: catalogs.filter((c) => c.isolationMode === "ISOLATED" && c.bindings).length,
      bindingRows: catalogs.reduce((n, c) => n + (c.bindings?.length ?? 0), 0),
    },
    perCatalog: idx?.perCatalog, // counts and timings, listed in catalog order, without names
    queries: idx?.queries,
    warnings: idx?.warnings,
    hiddenInternalTables: idx?.hiddenInternalTables,
    notIndexedCatalogs: catalogs.filter((c) => c.notIndexed).length,
    // Per scope: calls (each counted once), retries after HTTP 429, and calls that still failed.
    databricks: { index: { ...scopeStats.index }, secrets: { ...scopeStats.secrets }, verify: { ...scopeStats.verify }, live: { ...scopeStats.live } },
    databricksCalls: scopeStats.index.calls,
    rateLimitRetries: scopeStats.index.retries,
    notConfirmed: {
      catalogsFailed: catalogs.filter((c) => c.failed).length,
      secretSchemasListFailed: idx?.secretStatus.listFailed ?? 0,
      secretListReasons: idx?.secretStatus.reasons ?? {},
      secretGrantsFailed: idx?.secretStatus.grantsFailed ?? 0,
      outsideTypes: idx?.outsideFailed ?? [],
    },
  };
}

// For the tree: catalog-level metadata and object counts. No grants.
// Internal catalogs are hidden unless showInternal is true. System catalogs are labelled "System".
export function treeCatalogs(showInternal = false) {
  const idx = current;
  if (!idx) return { catalogs: [], hiddenInternal: 0 };
  const all = [...idx.catalogs.values()];
  const hiddenInternal = showInternal ? 0 : all.filter((c) => c.catalogType === "INTERNAL_CATALOG").length;
  const catalogs = all
    .filter((c) => showInternal || c.catalogType !== "INTERNAL_CATALOG")
    .map((c) => {
      let objects = 0;
      for (const o of idx.objects.values()) if (o.type !== "catalog" && o.fullName.startsWith(c.name + ".")) objects++;
      return {
        name: c.name,
        catalogType: c.catalogType,
        label: c.catalogType === "SYSTEM_CATALOG" ? "System" : undefined,
        isolationMode: c.isolationMode,
        notIndexed: c.notIndexed ?? false,
        failed: c.failed ?? false,
        objects,
      };
    });
  return { catalogs, hiddenInternal };
}

// Last "Verify against Unity Catalog" result, kept so the tree can flag mismatching objects.
let lastVerify: (VerifyAllResult & { checkedAt: string; ms: number }) | undefined;
export const getLastVerify = () => lastVerify;
export const setLastVerify = (v: typeof lastVerify) => { lastVerify = v; };
