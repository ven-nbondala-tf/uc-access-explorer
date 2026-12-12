import { isTopLevel, type Index } from "./types.js";

export type Cell = "all" | "read-write" | "read-only" | "not bound" | "not confirmed";
export interface WorkspaceColumn { id: string; label: string; current: boolean }
export interface WorkspacesView {
  columns: WorkspaceColumn[];
  catalogs: { name: string; mode: "Open" | "Isolated"; cells: Cell[]; label?: string }[];
  outside: { name: string; type: string; mode: string; boundTo: string; confirmed: boolean; untested: boolean }[];
  hiddenInternal: number;
  app: {
    runsAs: string | undefined;
    readMetadata: "granted" | "not seen";
    canChangeGrants: false;
    userLookup: "off";
  };
}

const kind = (t?: string): Cell => (t?.includes("READ_ONLY") ? "read-only" : "read-write");
const TYPE_LABEL: Record<string, string> = { connection: "Connection", external_location: "External location", storage_credential: "Storage credential" };

// From the in-memory index. No Databricks calls.
export function buildWorkspaces(
  index: Index,
  labels: Map<string, string>,
  currentWorkspaceId?: string,
  appClientId?: string,
  showInternal = false,
): WorkspacesView {
  const label = (id: string) => labels.get(id) ?? id;
  const ids = new Set<string>();
  if (currentWorkspaceId) ids.add(currentWorkspaceId);
  for (const c of index.catalogs.values()) for (const b of c.bindings ?? []) ids.add(String(b.workspaceId));
  for (const o of index.objects.values()) for (const b of o.bindings ?? []) ids.add(String(b.workspaceId));
  const columns = [...ids].sort().map((id) => ({ id, label: label(id), current: id === currentWorkspaceId }));

  let hiddenInternal = 0;
  const catalogs: WorkspacesView["catalogs"] = [];
  for (const c of [...index.catalogs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    if (c.catalogType === "INTERNAL_CATALOG" && !showInternal) { hiddenInternal++; continue; }
    const isolated = c.isolationMode === "ISOLATED";
    const cells: Cell[] = columns.map((col) =>
      !isolated ? "all"
      : c.bindings === undefined ? "not confirmed"
      : ((b) => (b ? kind(b.bindingType) : "not bound"))(c.bindings.find((x) => String(x.workspaceId) === col.id)));
    catalogs.push({ name: c.name, mode: isolated ? "Isolated" : "Open", cells, label: c.catalogType === "SYSTEM_CATALOG" ? "System" : undefined });
  }

  const outside: WorkspacesView["outside"] = [];
  for (const o of index.objects.values()) {
    if (!isTopLevel(o.type)) continue;
    if (o.type === "connection") {
      outside.push({ name: o.fullName, type: TYPE_LABEL.connection, mode: "Not applicable", boundTo: "Workspace binding not supported", confirmed: true, untested: false });
      continue;
    }
    const ok = !o.bindingsFailed && o.bindings !== undefined;
    outside.push({
      name: o.fullName,
      type: TYPE_LABEL[o.type],
      mode: o.type === "external_location"
        ? (o.isolationMode === "ISOLATED" ? "Isolated" : o.isolationMode === "OPEN" ? "Open" : "Not confirmed")
        : ok ? (o.bindings!.length ? "Isolated" : "Open or unbound") : "Not confirmed",
      boundTo: !ok ? "Not confirmed: binding information could not be read"
        : o.type === "external_location" && o.isolationMode === "OPEN" ? "All workspaces"
        : o.bindings!.length ? o.bindings!.map((b) => `${label(String(b.workspaceId))} (${kind(b.bindingType)})`).join(", ")
        : "No bindings returned",
      confirmed: ok && (o.type !== "external_location" || !o.isolationFailed),
      untested: true, // read through the bindings API, not yet seen on a real object in this build
    });
  }
  outside.sort((a, b) => a.name.localeCompare(b.name));

  const holds = appClientId
    ? index.metastoreGrants.some((g) => g.grantee === appClientId && /READ[_ ]METADATA/.test(g.privilege))
    : false;
  return { columns, catalogs, outside, hiddenInternal, app: { runsAs: appClientId, readMetadata: holds ? "granted" : "not seen", canChangeGrants: false, userLookup: "off" } };
}
