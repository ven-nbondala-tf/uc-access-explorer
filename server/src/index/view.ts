import { computeAccess, normalizePrivilege, type AccessRow, type Source } from "./access.js";
import type { EffectivePrivilegeInfo } from "../databricks/effective.js";
import { failureReason } from "../databricks/failure.js";
import { isTopLevel, objectKey, type Index, type ObjectType } from "./types.js";

export type PrincipalKind = "user" | "group" | "service principal";
export type ViewSource = Source | "OWNER";

// information_schema gives only the name. An email is a user, a UUID is a service
// principal (its application id), anything else is shown as a group.
export function principalKind(name: string): PrincipalKind {
  if (name.includes("@")) return "user";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)) return "service principal";
  return "group";
}

const READ = new Set(["SELECT", "READ VOLUME", "EXECUTE", "READ SECRET", "ALL PRIVILEGES"]);
const MODIFY = new Set(["MODIFY", "WRITE VOLUME", "WRITE SECRET", "ALL PRIVILEGES"]);

export interface AccessGroup {
  principal: string;
  kind: PrincipalKind;
  source: ViewSource;
  from: string; // full name of the object the grant sits on, or "metastore"
  privileges: string[];
  grantors: string[];
  // USE CATALOG and USE SCHEMA, checked for this principal. Empty when they do not apply.
  requirements: Requirement[];
  // Set when the principal owns the object or holds MANAGE on it. The USE checks are then skipped.
  skipsUseChecks?: string;
}

export interface Requirement {
  privilege: "USE CATALOG" | "USE SCHEMA";
  on: string; // full name of the catalog or schema
  status: "yes" | "no" | "unconfirmed";
  via?: string; // where it comes from, for "yes"
}

export interface ObjectView {
  // True when the app could not read this object's grants (secrets). The list below is then not confirmed.
  grantsUnconfirmed?: boolean;
  type: ObjectType;
  name: string;
  owner?: string;
  parentPath: string[];
  // Not set for objects that sit directly under the metastore (connections).
  catalog?: { name: string; catalogType?: string; isolationMode?: string; boundWorkspaces?: number; notIndexed: boolean };
  browse: string[]; // principals that can browse the catalog's metadata
  groups: AccessGroup[];
  counts: Counts;
}

export interface HoldCount {
  hold: number;
  cantUse: number; // principals whose grant cannot be used
  missing: { privilege: string; count: number }[]; // how many principals lack each requirement
  unconfirmed: number; // principals the app cannot confirm in auditor mode
}

export interface Counts {
  read: HoldCount;
  modify: HoldCount;
  inherited: number;
  direct: number;
}

const ADMIN_KINDS = ["ALL PRIVILEGES", "MANAGE"];

// Does the principal meet one USE requirement on a catalog or schema? Looks at the principal's own
// grants, the account users group and ownership. A group the app cannot expand (auditor mode) may
// still supply it, which is "unconfirmed" for users and service principals.
function checkUse(index: Index, type: "catalog" | "schema", fullName: string, principal: string, kind: PrincipalKind): Requirement {
  const privilege = type === "catalog" ? "USE CATALOG" : "USE SCHEMA";
  const obj = index.objects.get(objectKey(type, fullName));
  if (obj?.owner === principal) return { privilege, on: fullName, status: "yes", via: `owner of the ${type}` };
  const rows = computeAccess(index, type, fullName) ?? [];
  const supplies = (r: AccessRow) => r.privilege === privilege || ADMIN_KINDS.includes(r.privilege);
  const label = (r: AccessRow) =>
    r.privilege === "MANAGE" ? `MANAGE on the ${type}` : r.privilege === "ALL PRIVILEGES" ? `ALL PRIVILEGES on the ${r.source === "DIRECT" ? type : r.source.toLowerCase()}` :
    r.source === "DIRECT" ? `granted on the ${type}` : r.source === "METASTORE" ? "granted on the metastore" : `inherited from the ${r.source.toLowerCase()}`;
  const own = rows.filter((r) => r.grantee === principal && supplies(r));
  if (own.length) return { privilege, on: fullName, status: "yes", via: label(own[0]) };
  const everyone = rows.find((r) => r.grantee === "account users" && supplies(r));
  if (everyone) return { privilege, on: fullName, status: "yes", via: `account users, ${label(everyone)}` };
  // Another group holds it. Users and service principals may be members. Groups could be nested.
  const viaGroup = rows.some((r) => r.grantee !== principal && principalKind(r.grantee) === "group" && supplies(r));
  if (viaGroup && kind !== "group") return { privilege, on: fullName, status: "unconfirmed" };
  return { privilege, on: fullName, status: "no" };
}

// Principals that hold a read or a modify privilege, how many of them cannot use it, and which
// requirement they lack. Requirements are checked per principal, so one row speaks for all of
// that principal's rows. Call again after the live checks have updated the requirements.
export function computeCounts(groups: AccessGroup[], type?: ObjectType): Counts {
  const tally = (privs: Set<string>): HoldCount => {
    const byPrincipal = new Map<string, AccessGroup>();
    for (const g of groups) if (g.privileges.some((p) => privs.has(p)) && !byPrincipal.has(g.principal)) byPrincipal.set(g.principal, g);
    const missing = new Map<string, number>();
    let cantUse = 0;
    let unconfirmed = 0;
    for (const g of byPrincipal.values()) {
      const no = g.requirements.filter((r) => r.status === "no");
      if (no.length) { cantUse++; no.forEach((r) => missing.set(r.privilege, (missing.get(r.privilege) ?? 0) + 1)); }
      else if (g.requirements.some((r) => r.status === "unconfirmed")) unconfirmed++;
    }
    return { hold: byPrincipal.size, cantUse, missing: [...missing].map(([privilege, count]) => ({ privilege, count })).sort((a, b) => a.privilege.localeCompare(b.privilege)), unconfirmed };
  };
  const directP = new Set<string>();
  const inheritedP = new Set<string>();
  // The owner is shown on its own row, so it is not counted as "granted on the object itself".
  const ownerP = new Set(groups.filter((g) => g.source === "OWNER").map((g) => g.principal));
  for (const g of groups) {
    if (g.source === "DIRECT") { if (!ownerP.has(g.principal)) directP.add(g.principal); }
    else if (g.source !== "OWNER") inheritedP.add(g.principal);
  }
  if (type === "connection") return { read: tally(new Set(["USE CONNECTION", "ALL PRIVILEGES"])), modify: tally(new Set()), inherited: inheritedP.size, direct: directP.size };
  if (type === "external_location" || type === "storage_credential") return { read: tally(new Set(["READ FILES", "ALL PRIVILEGES"])), modify: tally(new Set(["WRITE FILES", "ALL PRIVILEGES"])), inherited: inheritedP.size, direct: directP.size };
  return { read: tally(READ), modify: tally(MODIFY), inherited: inheritedP.size, direct: directP.size };
}

function sourceObject(type: ObjectType, fullName: string, source: Source): string {
  if (source === "DIRECT") return fullName;
  if (source === "METASTORE") return "metastore";
  const parts = fullName.split(".");
  return source === "CATALOG" ? parts[0] : `${parts[0]}.${parts[1]}`;
}

export function buildObjectView(index: Index, type: ObjectType, fullName: string): ObjectView | undefined {
  const obj = index.objects.get(objectKey(type, fullName));
  const rows = computeAccess(index, type, fullName);
  if (!obj || !rows) return undefined;
  const parts = fullName.split(".");
  const isConnection = isTopLevel(type);
  const cat = isConnection ? undefined : index.catalogs.get(parts[0]);

  // Catalog-level BROWSE is not reported as inherited by the views, so it is shown on its own.
  const catalogObj = isConnection ? undefined : index.objects.get(objectKey("catalog", parts[0]));
  const browse = isConnection ? [] : [
    ...new Set(
      [...(catalogObj?.grants ?? []), ...index.metastoreGrants]
        .filter((g) => normalizePrivilege(g.privilege) === "BROWSE")
        .map((g) => g.grantee),
    ),
  ].sort();

  const map = new Map<string, AccessGroup>();
  const add = (principal: string, source: ViewSource, from: string, privilege: string, grantor?: string) => {
    const key = `${principal}|${source}|${from}`;
    let g = map.get(key);
    if (!g) {
      g = { principal, kind: principalKind(principal), source, from, privileges: [], grantors: [], requirements: [] };
      map.set(key, g);
    }
    if (!g.privileges.includes(privilege)) g.privileges.push(privilege);
    if (grantor && !g.grantors.includes(grantor)) g.grantors.push(grantor);
  };
  if (obj.owner) add(obj.owner, "OWNER", fullName, "ALL PRIVILEGES");
  for (const r of rows as AccessRow[]) add(r.grantee, r.source, sourceObject(type, fullName, r.source), r.privilege, r.grantor);

  const groups = [...map.values()];
  for (const g of groups) {
    g.requirements = [];
    if (type === "catalog" || isTopLevel(type)) continue;
    if (g.source === "OWNER") { g.skipsUseChecks = `owner of the ${type}`; continue; }
    // MANAGE on the object skips the USE checks too.
    const manages = rows.some((r) => r.grantee === g.principal && r.privilege === "MANAGE");
    if (manages) { g.skipsUseChecks = `MANAGE on the ${type}`; continue; }
    g.requirements.push(checkUse(index, "catalog", parts[0], g.principal, g.kind));
    if (type !== "schema") g.requirements.push(checkUse(index, "schema", `${parts[0]}.${parts[1]}`, g.principal, g.kind));
  }
  const order: Record<string, number> = { OWNER: 0, DIRECT: 1, SCHEMA: 2, CATALOG: 3, METASTORE: 4 };
  groups.sort((a, b) => order[a.source] - order[b.source] || a.principal.localeCompare(b.principal));

  return {
    type,
    name: parts[parts.length - 1],
    owner: obj.owner,
    parentPath: isConnection ? [] : parts.slice(0, -1),
    catalog: isConnection ? undefined : {
      name: parts[0],
      catalogType: cat?.catalogType,
      isolationMode: cat?.isolationMode,
      boundWorkspaces: cat?.bindings?.length,
      notIndexed: cat?.notIndexed ?? false,
    },
    browse,
    groups,
    grantsUnconfirmed: obj.grantsUnconfirmed || undefined,
    counts: computeCounts(groups, type),
  };
}

export function outsideSystems(index: Index, showInternal = false) {
  const names = (t: ObjectType) =>
    [...index.objects.values()].filter((o) => o.type === t && (showInternal || !o.fullName.startsWith("__databricks"))).map((o) => o.fullName).sort();
  const hidden = [...index.objects.values()].filter((o) => isTopLevel(o.type) && o.fullName.startsWith("__databricks")).length;
  return { connections: names("connection"), externalLocations: names("external_location"), storageCredentials: names("storage_credential"), hiddenInternal: showInternal ? 0 : hidden };
}

export function childrenOf(index: Index, parent: string) {
  const depth = parent.split(".").length;
  const out: { type: ObjectType; name: string; fullName: string; hasChildren: boolean }[] = [];
  for (const o of index.objects.values()) {
    if (o.parent !== parent) continue;
    out.push({ type: o.type, name: o.fullName.split(".")[depth], fullName: o.fullName, hasChildren: o.type === "schema" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

type Effective = (type: "catalog" | "schema", fullName: string, principal: string) => Promise<EffectivePrivilegeInfo[]>;

// For group rows whose USE requirement the index could not meet, ask Unity Catalog for the group's
// effective permissions, which include its parent groups. The answer is then definite. Users and
// service principals are left as they are. A failed call leaves the requirement unconfirmed.
export async function refineGroupsLive(view: ObjectView, effective: Effective, skipReason?: string): Promise<void> {
  if (!view.catalog) return; // connections have no USE requirements
  if (skipReason) { // no live call is made: say so, and never show a tick or a cross
    for (const g of view.groups) for (const r of g.requirements) if (r.status === "no") { r.status = "unconfirmed"; r.via = skipReason; }
    return;
  }
  const parts = view.catalog.name; // catalog name
  const schema = view.parentPath.length >= 2 ? view.parentPath.join(".") : undefined;
  const tasks: Promise<void>[] = [];
  for (const g of view.groups) {
    if (g.kind !== "group") continue;
    for (const r of g.requirements) {
      if (r.status !== "no") continue;
      const type = r.privilege === "USE CATALOG" ? "catalog" : "schema";
      const name = type === "catalog" ? parts : schema ?? r.on;
      tasks.push(
        effective(type, name, g.principal).then(
          (privs) => {
            const matches = privs.filter((p) => p.privilege === r.privilege || p.privilege === "ALL PRIVILEGES" || p.privilege === "MANAGE");
            // Prefer the answer that names a parent group, so the panel can say which one.
            const hit = matches.find((p) => p.holder && p.holder !== g.principal) ?? matches[0];
            if (hit) {
              r.status = "yes";
              r.via =
                hit.holder && hit.holder !== g.principal
                  ? hit.holder === "account users"
                    ? "account users (checked live)"
                    : `through parent group ${hit.holder} (checked live)`
                  : "effective permissions (checked live)";
            } else {
              r.via = "checked live: no effective permission, including parent groups";
            }
          },
          (e) => {
            // Never a tick or a cross: the call did not answer. The reason says why.
            r.status = "unconfirmed";
            r.via = `not confirmed: ${failureReason(e)}`;
          },
        ),
      );
    }
  }
  await Promise.all(tasks);
  view.counts = computeCounts(view.groups, view.type);
}
