import { computeAccess } from "./access.js";
import { isTopLevel, type Index, type ObjectType } from "./types.js";
import { principalKind, type PrincipalKind } from "./view.js";
import type { LiveSecurable } from "../databricks/effective.js";
import { failureReason } from "../databricks/failure.js";

export interface PrincipalMatch { name: string; kind: PrincipalKind; grants: number; owns: number }

const KIND_ORDER: Record<PrincipalKind, number> = { group: 0, "service principal": 1, user: 2 };

// Principals known to the index: anyone who holds a grant or owns an object. One pass, cached per index.
// Secrets are added to an index in the background, so the cache also remembers the object count and
// is rebuilt when it changes.
const tables = new WeakMap<Index, { size: number; table: Map<string, { grants: number; owns: number }> }>();
function principalTable(index: Index) {
  const hit = tables.get(index);
  if (hit && hit.size === index.objects.size) return hit.table;
  let t: Map<string, { grants: number; owns: number }> = new Map();
  const at = (n: string) => t!.get(n) ?? t!.set(n, { grants: 0, owns: 0 }).get(n)!;
  for (const g of index.metastoreGrants) if (g.grantee) at(g.grantee).grants++;
  for (const o of index.objects.values()) {
    if (o.owner) at(o.owner).owns++;
    for (const g of o.grants) if (g.grantee) at(g.grantee).grants++;
  }
  tables.set(index, { size: index.objects.size, table: t });
  return t;
}

export function searchPrincipals(index: Index, q: string, limit = 20): PrincipalMatch[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const out: PrincipalMatch[] = [];
  for (const [name, v] of principalTable(index)) {
    if (name.toLowerCase().includes(needle)) out.push({ name, kind: principalKind(name), grants: v.grants, owns: v.owns });
  }
  const starts = (m: PrincipalMatch) => (m.name.toLowerCase().startsWith(needle) ? 0 : 1);
  out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || starts(a) - starts(b) || a.name.localeCompare(b.name));
  return out.slice(0, limit);
}

export type Through = { source: "OWNER" | "DIRECT" | "SCHEMA" | "CATALOG" | "METASTORE"; from: string };
export interface PrincipalRow { type: ObjectType; fullName: string; privileges: string[]; through: Through[]; owner?: boolean }

export const TAB_TYPES: Record<string, ObjectType[]> = {
  catalogs: ["catalog"],
  schemas: ["schema"],
  tables: ["table", "view"],
  volumes: ["volume"],
  functions: ["function"],
  connections: ["connection"],
  external_locations: ["external_location"],
  storage_credentials: ["storage_credential"],
  secrets: ["secret"],
};

const TYPE_ORDER: ObjectType[] = ["catalog", "schema", "table", "view", "volume", "function", "secret", "connection", "external_location", "storage_credential"];

// Everything the index says this principal holds, one row per object. Grants from parent groups are
// not here: they need the live check.
export function principalAccess(index: Index, name: string, tab?: string, offset = 0, limit = 100) {
  const all: PrincipalRow[] = [];
  for (const o of index.objects.values()) {
    const rows = computeAccess(index, o.type, o.fullName) ?? [];
    const mine = rows.filter((r) => r.grantee === name);
    const through: Through[] = [];
    const privileges: string[] = [];
    const owner = o.owner === name;
    if (owner) through.push({ source: "OWNER", from: o.fullName });
    const parts = o.fullName.split(".");
    for (const r of mine) {
      if (!privileges.includes(r.privilege)) privileges.push(r.privilege);
      const from = r.source === "DIRECT" ? o.fullName : r.source === "SCHEMA" ? parts.slice(0, 2).join(".") : r.source === "CATALOG" ? parts[0] : "metastore";
      if (!through.some((t) => t.source === r.source && t.from === from)) through.push({ source: r.source, from });
    }
    // Ownership is its own fact, not a grant: an owned object with no grants has no privileges listed.
    if (privileges.length || owner) all.push({ type: o.type, fullName: o.fullName, privileges, through, owner });
  }
  all.sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.fullName.localeCompare(b.fullName));

  // Grants come first. Objects the principal only owns go in a separate list.
  const owned = all.filter((r) => r.privileges.length === 0);
  const granted = all.filter((r) => r.privileges.length > 0);
  const counts: Record<string, number> = { all: granted.length };
  for (const [tabName, types] of Object.entries(TAB_TYPES)) counts[tabName] = granted.filter((r) => types.includes(r.type)).length;
  const inTab = (r: PrincipalRow) => !tab || !TAB_TYPES[tab] || TAB_TYPES[tab].includes(r.type);
  const filtered = granted.filter(inTab);
  const ownedShown = owned.filter(inTab);
  const pageSize = Math.min(Math.max(limit, 1), 200);
  return {
    name,
    kind: principalKind(name),
    owns: [...index.objects.values()].filter((o) => o.owner === name).length,
    counts,
    total: filtered.length,
    offset,
    rows: filtered.slice(offset, offset + pageSize),
    ownedTotal: ownedShown.length,
    owned: ownedShown.slice(0, 200),
  };
}

// The securables a live parent-group check would ask about. "levels" is the catalogs, schemas and the
// objects under the metastore (few). "all" adds every table, view, volume, function and secret.
export const SYSTEM_NOTE = "Delta Sharing catalog: live checks not available";

// Delta Sharing catalogs are not live-checked: the app cannot read their metadata through
// effective-permissions (HTTP 403 on every object in the `samples` catalog). Their grants still come from the index.
// The catalog API reports `samples` as SYSTEM_CATALOG, the same as `system`, so it is recognised by name.
// The `system` catalog answers normally and is checked like any other.
export function isSharingCatalog(index: Index, name: string): boolean {
  const t = index.catalogs.get(name)?.catalogType;
  return t === "DELTASHARING_CATALOG" || (t === "SYSTEM_CATALOG" && name === "samples");
}

export function liveTargets(index: Index, scope: "levels" | "all"): { type: LiveSecurable; fullName: string }[] {
  const hidden = new Set([...index.catalogs.values()].filter((c) => c.catalogType === "INTERNAL_CATALOG" || isSharingCatalog(index, c.name) || c.notIndexed).map((c) => c.name));
  const out: { type: LiveSecurable; fullName: string }[] = [];
  for (const o of index.objects.values()) {
    if (!isTopLevel(o.type) && hidden.has(o.fullName.split(".")[0])) continue;
    const level = o.type === "catalog" || o.type === "schema" || isTopLevel(o.type);
    if (!level && scope !== "all") continue;
    out.push({ type: (o.type === "view" ? "table" : o.type) as LiveSecurable, fullName: o.fullName });
  }
  return out;
}

export const LIVE_CAP = 400;

export interface LiveCheckResult {
  checked: number;
  failed: number; // calls that failed after their retries, for any reason, including HTTP 403
  failures: { reason: string; count: number }[];
  // Counts only: failed calls by catalog, catalog type and object type.
  failedBy: { catalog: string; catalogType: string; objectType: string; count: number }[];
  ms: number;
  // Securables in system catalogs that were not checked live.
  skippedSharing: number;
  truncated: boolean;
  // "confirmed" only when every call answered and the list was not cut short.
  status: "confirmed" | "partly confirmed" | "not confirmed";
  summary: string;
  found: { type: string; fullName: string; parents: { holder: string; privileges: string[]; from: string }[] }[];
}

// Read-only. One effective-permissions call per securable. Reports only the privileges the principal holds
// through some other principal (a parent group or account users). A call that fails is never reported as
// "no grants": the result says "not confirmed" for it.
export async function runLiveCheck(
  index: Index,
  name: string,
  scope: "levels" | "all",
  fetcher: (type: LiveSecurable, fullName: string, principal: string) => Promise<{ privilege: string; holder?: string; inheritedFromName?: string }[]>,
  cap = LIVE_CAP,
  now: () => number = Date.now,
): Promise<LiveCheckResult> {
  const all = liveTargets(index, scope);
  const targets = all.slice(0, cap);
  const started = now();
  let failed = 0;
  const reasons = new Map<string, number>();
  const by = new Map<string, { catalog: string; catalogType: string; objectType: string; count: number }>();
  const found: LiveCheckResult["found"] = [];
  await Promise.all(targets.map(async (t) => {
    try {
      const list = await fetcher(t.type, t.fullName, name);
      const byHolder = new Map<string, { holder: string; privileges: string[]; from: string }>();
      for (const p of list) {
        if (!p.holder || p.holder === name) continue;
        const e = byHolder.get(p.holder) ?? { holder: p.holder, privileges: [], from: p.inheritedFromName ?? t.fullName };
        if (!e.privileges.includes(p.privilege)) e.privileges.push(p.privilege);
        byHolder.set(p.holder, e);
      }
      if (byHolder.size) found.push({ type: t.type, fullName: t.fullName, parents: [...byHolder.values()] });
    } catch (e) {
      failed++;
      const cat = t.fullName.split(".")[0];
      const catalogType = index.catalogs.get(cat)?.catalogType ?? (isTopLevel(t.type as never) ? "TOP_LEVEL" : "UNKNOWN");
      const k = `${cat}|${t.type}`;
      const e2 = by.get(k) ?? { catalog: isTopLevel(t.type as never) ? "(none)" : cat, catalogType, objectType: t.type, count: 0 };
      e2.count++; by.set(k, e2);
      const why = failureReason(e);
      reasons.set(why, (reasons.get(why) ?? 0) + 1);
    }
  }));
  found.sort((a, b) => a.fullName.localeCompare(b.fullName));
  const truncated = all.length > cap;
  const unconfirmed = failed + (all.length - targets.length);
  const status = unconfirmed === 0 ? "confirmed" : failed === targets.length && targets.length > 0 ? "not confirmed" : "partly confirmed";
  const top = [...reasons].sort((a, b) => b[1] - a[1])[0]?.[0];
  const head = `Checked ${targets.length} securables`;
  const summary =
    status === "confirmed"
      ? `${head}. ${found.length === 0 ? "No grants through parent groups were found." : `${found.length} have grants through other groups (checked live).`}`
      : `${status === "not confirmed" ? "Not confirmed" : "Partly confirmed"}: ${failed} of ${targets.length} securables could not be checked${top ? ` (${top})` : ""}${truncated ? `, and the list was cut at ${cap}` : ""}. ${found.length ? `${found.length} have grants through other groups.` : "No grants through parent groups were found among the ones that answered."} Securables that could not be checked are not shown as "none".`;
  const skippedSharing = [...index.objects.values()].filter((o) => !isTopLevel(o.type) && isSharingCatalog(index, o.fullName.split(".")[0]) && (scope === "all" || o.type === "catalog" || o.type === "schema")).length;
  const sharingNote = skippedSharing ? ` ${SYSTEM_NOTE} (${skippedSharing} securables not checked).` : "";
  return {
    checked: targets.length,
    failed,
    failedBy: [...by.values()].sort((a, b) => b.count - a.count),
    failures: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    ms: now() - started,
    skippedSharing,
    truncated,
    status,
    summary: summary + sharingNote,
    found,
  };
}
