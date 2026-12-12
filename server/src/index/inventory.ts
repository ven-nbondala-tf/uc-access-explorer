import { isTopLevel, type Index, type IndexedObject, type ObjectType } from "./types.js";

export interface InventoryOptions {
  workspace?: string; // a workspace id; empty means all
  type?: string; // schema, table, view, volume, function or secret; empty means all
  owner?: string; // matches the owner of any object; empty means anyone
  internal?: boolean; // include internal catalogs
}

export interface ReachableWorkspace { id: string; label: string; bindingType?: "READ_ONLY" | "READ_WRITE"; current: boolean }
export type Reachable =
  | { kind: "all" } // open: every workspace on the metastore
  | { kind: "bound"; workspaces: ReachableWorkspace[] }
  | { kind: "none" } // isolated and bound nowhere
  | { kind: "unknown" }; // isolated, binding information could not be read

export interface InventoryRow {
  name: string;
  owner: string;
  label?: string;
  isolation: "OPEN" | "ISOLATED";
  reachable: Reachable;
  schemas: number;
  tables: number; // tables and views
  volumes: number;
  functions: number;
  secrets: number;
  grants: number;
  principals: number;
  matching?: number; // objects matching the type and owner filters, when either is set
  notIndexed: boolean;
  failed: boolean; // reading this catalog failed: the counts are not confirmed, not zero
}

export interface Inventory {
  builtAt: string;
  totals: { catalogs: number; schemas: number; tablesAndViews: number; volumes: number; functions: number; secrets: number };
  outside: { connections: number; externalLocations: number; storageCredentials: number };
  // What the app could not read. Zero everywhere means everything answered.
  notConfirmed: { catalogs: number; secretSchemas: number; secretReason?: string; secretGrants: number; outsideTypes: string[] };
  filters: { workspaces: { id: string; label: string; current: boolean }[]; types: { value: string; label: string }[]; owners: string[] };
  rows: InventoryRow[];
  shown: number;
  total: number;
  hiddenInternal: number;
}

export const TYPE_FILTERS: { value: string; label: string }[] = [
  { value: "schema", label: "Schemas" },
  { value: "table", label: "Tables" },
  { value: "view", label: "Views" },
  { value: "volume", label: "Volumes" },
  { value: "function", label: "Functions" },
  { value: "secret", label: "Secrets" },
];

const bindingKind = (t?: string): "READ_ONLY" | "READ_WRITE" | undefined =>
  t?.includes("READ_ONLY") ? "READ_ONLY" : t?.includes("READ_WRITE") ? "READ_WRITE" : undefined;

// Everything here comes from the in-memory index. No Databricks calls.
export function buildInventory(
  index: Index,
  opts: InventoryOptions,
  labels: Map<string, string> = new Map(),
  currentWorkspaceId?: string,
): Inventory {
  const label = (id: string) => labels.get(id) ?? id;
  const byCatalog = new Map<string, IndexedObject[]>();
  const outside = { connections: 0, externalLocations: 0, storageCredentials: 0 };
  const owners = new Set<string>();
  for (const o of index.objects.values()) {
    if (o.owner) owners.add(o.owner);
    if (isTopLevel(o.type)) {
      if (o.type === "connection") outside.connections++;
      else if (o.type === "external_location") outside.externalLocations++;
      else outside.storageCredentials++;
      continue;
    }
    const cat = o.fullName.split(".")[0];
    (byCatalog.get(cat) ?? byCatalog.set(cat, []).get(cat)!).push(o);
  }

  const workspaceIds = new Set<string>();
  if (currentWorkspaceId) workspaceIds.add(currentWorkspaceId);
  for (const c of index.catalogs.values()) for (const b of c.bindings ?? []) workspaceIds.add(String(b.workspaceId));

  const filtering = Boolean(opts.type || opts.owner);
  const rows: InventoryRow[] = [];
  const totals = { catalogs: 0, schemas: 0, tablesAndViews: 0, volumes: 0, functions: 0, secrets: 0 };
  let hiddenInternal = 0;
  let total = 0;

  for (const cat of [...index.catalogs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    if (cat.catalogType === "INTERNAL_CATALOG" && !opts.internal) { hiddenInternal++; continue; }
    const objs = byCatalog.get(cat.name) ?? [];
    const count = (t: ObjectType) => objs.filter((o) => o.type === t).length;
    const row: InventoryRow = {
      name: cat.name,
      owner: cat.owner ?? "",
      label: cat.catalogType === "SYSTEM_CATALOG" ? "System" : cat.catalogType === "INTERNAL_CATALOG" ? "Internal" : undefined,
      isolation: cat.isolationMode === "ISOLATED" ? "ISOLATED" : "OPEN",
      reachable: { kind: "all" },
      schemas: count("schema"),
      tables: count("table") + count("view"),
      volumes: count("volume"),
      functions: count("function"),
      secrets: count("secret"),
      grants: 0,
      principals: 0,
      notIndexed: cat.notIndexed ?? false,
      failed: cat.failed ?? false,
    };
    const who = new Set<string>();
    for (const o of objs) { // objs already includes the catalog object itself
      row.grants += o.grants.length;
      for (const g of o.grants) who.add(g.grantee);
    }
    row.principals = who.size;
    if (row.isolation === "ISOLATED") {
      row.reachable = cat.bindings === undefined
        ? { kind: "unknown" }
        : cat.bindings.length === 0
          ? { kind: "none" }
          : { kind: "bound", workspaces: cat.bindings.map((b) => ({ id: String(b.workspaceId), label: label(String(b.workspaceId)), bindingType: bindingKind(b.bindingType), current: String(b.workspaceId) === currentWorkspaceId })) };
    }

    total++;
    // The totals describe what is shown before the filters apply, so the header stays stable.
    totals.catalogs++;
    totals.schemas += row.schemas;
    totals.tablesAndViews += row.tables;
    totals.volumes += row.volumes;
    totals.functions += row.functions;
    totals.secrets += row.secrets;

    if (opts.workspace) {
      const ok = row.reachable.kind === "all" || (row.reachable.kind === "bound" && row.reachable.workspaces.some((w) => w.id === opts.workspace));
      if (!ok) continue;
    }
    if (filtering) {
      row.matching = objs.filter((o) => (!opts.type || o.type === opts.type) && (!opts.owner || o.owner === opts.owner)).length;
      if (row.matching === 0) continue;
    }
    rows.push(row);
  }

  return {
    builtAt: index.builtAt,
    totals,
    outside,
    notConfirmed: {
      catalogs: [...index.catalogs.values()].filter((c) => c.failed).length,
      secretSchemas: index.secretStatus?.listFailed ?? 0,
      secretReason: Object.entries(index.secretStatus?.reasons ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0],
      secretGrants: index.secretStatus?.grantsFailed ?? 0,
      outsideTypes: index.outsideFailed ?? [],
    },
    filters: {
      workspaces: [...workspaceIds].sort().map((id) => ({ id, label: label(id), current: id === currentWorkspaceId })),
      types: TYPE_FILTERS,
      owners: [...owners].sort((a, b) => a.localeCompare(b)),
    },
    rows,
    shown: rows.length,
    total,
    hiddenInternal,
  };
}
