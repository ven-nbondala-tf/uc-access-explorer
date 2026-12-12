export type ObjectType = "catalog" | "schema" | "table" | "view" | "volume" | "function" | "connection" | "secret" | "external_location" | "storage_credential";
export type Source = "OWNER" | "DIRECT" | "SCHEMA" | "CATALOG" | "METASTORE";

export interface TreeCatalog {
  name: string;
  catalogType?: string;
  label?: string;
  isolationMode?: string;
  notIndexed: boolean;
  failed?: boolean;
  objects: number;
}
export interface TreeChild { type: ObjectType; name: string; fullName: string; hasChildren: boolean }

export interface AccessGroup {
  principal: string;
  kind: "user" | "group" | "service principal";
  source: Source;
  from: string;
  privileges: string[];
  grantors: string[];
  requirements: Requirement[];
  skipsUseChecks?: string;
}

export interface Requirement {
  privilege: "USE CATALOG" | "USE SCHEMA";
  on: string;
  status: "yes" | "no" | "unconfirmed";
  via?: string;
}

export interface Verify {
  label?: string;
  checkedAt?: string;
  matches?: boolean;
  missing?: string[];
  extra?: string[];
  error?: string;
}

export interface HoldCount { hold: number; cantUse: number; missing: { privilege: string; count: number }[]; unconfirmed: number }

export interface ObjectView {
  type: ObjectType;
  fullName: string;
  name: string;
  owner?: string;
  indexedAt: string;
  parentPath: string[];
  catalog?: { name: string; catalogType?: string; isolationMode?: string; boundWorkspaces?: number; notIndexed: boolean };
  browse: string[];
  groups: AccessGroup[];
  grantsUnconfirmed?: boolean;
  counts: { read: HoldCount; modify: HoldCount; inherited: number; direct: number };
  verify?: Verify;
}

export interface IndexStatus {
  state: "empty" | "building" | "ready" | "failed";
  secrets?: "idle" | "indexing" | "done";
  notConfirmed?: { catalogsFailed: number; secretSchemasListFailed: number; secretGrantsFailed: number; outsideTypes: string[] };
  databricks?: Record<string, { calls: number; retries: number; failed: number }>;
  error?: string;
  builtAt?: string;
  durationMs?: number;
  hiddenInternalTables?: number;
  byType?: Record<string, { objects: number; grantRows: number }>;
}

export interface VerifyAll {
  objectsChecked: Record<string, { objects: number; matched: number; mismatched: number; unconfirmed: number }>;
  rules: Record<string, number>;
  mismatchedObjects: { type: string; fullName: string; missing: number; extra: number }[];
  queries: number;
  ms: number;
  checkedAt: string;
}

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "include" });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json() as Promise<T>;
}

export type Reachable =
  | { kind: "all" }
  | { kind: "bound"; workspaces: { id: string; label: string; bindingType?: "READ_ONLY" | "READ_WRITE"; current: boolean }[] }
  | { kind: "none" }
  | { kind: "unknown" };

export interface InventoryRow {
  name: string; owner: string; label?: string; isolation: "OPEN" | "ISOLATED"; reachable: Reachable;
  schemas: number; tables: number; volumes: number; functions: number; secrets: number;
  grants: number; principals: number; matching?: number; notIndexed: boolean; failed: boolean;
}
export type WsCell = "all" | "read-write" | "read-only" | "not bound" | "not confirmed";
export interface WorkspacesView {
  columns: { id: string; label: string; current: boolean }[];
  catalogs: { name: string; mode: "Open" | "Isolated"; cells: WsCell[]; label?: string }[];
  outside: { name: string; type: string; mode: string; boundTo: string; confirmed: boolean; untested: boolean }[];
  hiddenInternal: number;
  app: { runsAs?: string; readMetadata: "granted" | "not seen"; canChangeGrants: false; userLookup: "off" };
}

export interface Inventory {
  builtAt: string;
  totals: { catalogs: number; schemas: number; tablesAndViews: number; volumes: number; functions: number; secrets: number };
  outside: { connections: number; externalLocations: number; storageCredentials: number };
  notConfirmed: { catalogs: number; secretSchemas: number; secretReason?: string; secretGrants: number; outsideTypes: string[] };
  filters: { workspaces: { id: string; label: string; current: boolean }[]; types: { value: string; label: string }[]; owners: string[] };
  rows: InventoryRow[]; shown: number; total: number; hiddenInternal: number;
}

export type PrincipalKind = "user" | "group" | "service principal";
export interface PrincipalMatch { name: string; kind: PrincipalKind; grants: number; owns: number }
export interface PrincipalRow { type: ObjectType; fullName: string; privileges: string[]; through: { source: Source; from: string }[]; owner?: boolean }
export interface PrincipalAccess {
  indexedAt: string; name: string; kind: PrincipalKind; owns: number;
  counts: Record<string, number>; total: number; offset: number; rows: PrincipalRow[];
  ownedTotal: number; owned: PrincipalRow[];
}
export interface LivePlan { allowed: boolean; reason?: string; calls?: number; cap?: number; truncated?: boolean }
export interface LiveResult {
  checked: number; failed: number; failures: { reason: string; count: number }[]; ms: number; truncated: boolean;
  status: "confirmed" | "partly confirmed" | "not confirmed"; summary: string;
  found: { type: string; fullName: string; parents: { holder: string; privileges: string[]; from: string }[] }[];
}

const q = (o: Record<string, string | number | undefined>) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");

export const api = {
  workspaces: () => get<WorkspacesView>("/api/workspaces"),
  inventory: (f: { workspace?: string; type?: string; owner?: string; internal?: boolean }) =>
    get<Inventory>(`/api/inventory?${q({ workspace: f.workspace, type: f.type, owner: f.owner, internal: f.internal ? 1 : undefined })}`),
  searchPrincipals: (text: string) => get<{ matches: PrincipalMatch[] }>(`/api/principals/search?${q({ q: text })}`),
  principalAccess: (name: string, tab?: string, offset = 0) => get<PrincipalAccess>(`/api/principals/access?${q({ name, tab, offset, limit: 100 })}`),
  livePlan: (name: string, scope: string) => get<LivePlan>(`/api/principals/live-plan?${q({ name, scope })}`),
  live: (name: string, scope: string) => get<LiveResult>(`/api/principals/live?${q({ name, scope })}`),
  status: () => get<IndexStatus>("/api/index/status"),
  catalogs: (internal: boolean) => get<{ catalogs: TreeCatalog[]; hiddenInternal: number }>(`/api/tree/catalogs${internal ? "?internal=1" : ""}`),
  children: (parent: string) => get<{ children: TreeChild[] }>(`/api/tree/children?parent=${encodeURIComponent(parent)}`),
  object: (type: ObjectType, fullName: string, verify = false) =>
    get<ObjectView>(`/api/objects/${type}/${fullName.split(".").map(encodeURIComponent).join(".")}${verify ? "?verify=1" : ""}`),
  outside: (internal: boolean) => get<{ connections: string[]; externalLocations: string[]; storageCredentials: string[]; hiddenInternal: number }>(`/api/tree/outside${internal ? "?internal=1" : ""}`),
  rebuild: async () => { await fetch("/api/index/rebuild", { method: "POST", credentials: "include" }); },
  verifyAll: () => get<VerifyAll>("/api/verify/all"),
  lastVerify: () => get<VerifyAll | null>("/api/verify/last"),
};
