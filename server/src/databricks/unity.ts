import { CatalogsClient } from "@databricks/sdk-uc-catalogs/v1";
import { WorkspaceBindingsClient } from "@databricks/sdk-uc-workspacebindings/v1";
import { ExternalLocationsClient } from "@databricks/sdk-uc-externallocations/v1";
import { SecretsClient } from "@databricks/sdk-uc-secrets/v1";
import { call } from "./limiter.js";

export interface CatalogSummary {
  name: string;
  owner?: string;
  isolationMode?: string;
  catalogType?: string;
}

export interface BindingSummary {
  workspaceId: number;
  bindingType?: string;
}

let catalogs: CatalogsClient | undefined;
let bindings: WorkspaceBindingsClient | undefined;
let secrets: SecretsClient | undefined;

// Read-only: the secrets in one schema (names and owners only, never values).
export async function listSecretsIn(catalog: string, schema: string): Promise<{ name: string; owner?: string }[]> {
  secrets ??= new SecretsClient({});
  const c = secrets;
  const out: { name: string; owner?: string }[] = [];
  let pageToken: string | undefined;
  do {
    const token = pageToken;
    const page = await call(() => c.listSecrets({ catalogName: catalog, schemaName: schema, pageToken: token } as never));
    for (const s of (page as { secrets?: Array<{ name?: string; effectiveOwner?: string }> }).secrets ?? []) {
      out.push({ name: String(s.name), owner: s.effectiveOwner ? String(s.effectiveOwner) : undefined });
    }
    pageToken = (page as { nextPageToken?: string }).nextPageToken || undefined;
  } while (pageToken);
  return out;
}

// Read-only: lists catalogs with their isolation mode.
export async function listCatalogs(): Promise<CatalogSummary[]> {
  catalogs ??= new CatalogsClient({});
  const c = catalogs;
  const out: CatalogSummary[] = [];
  // Page by hand so every page is one limited, retried call.
  let pageToken: string | undefined;
  do {
    const token = pageToken;
    const page = await call(() => c.listCatalogs({ pageToken: token } as never));
    for (const item of page.catalogs ?? []) {
      out.push({
        name: String(item.name),
        owner: item.owner ? String(item.owner) : undefined,
        isolationMode: item.isolationMode ? String(item.isolationMode) : undefined,
        catalogType: item.catalogType ? String(item.catalogType) : undefined,
      });
    }
    pageToken = (page as { nextPageToken?: string }).nextPageToken || undefined;
  } while (pageToken);
  return out;
}

// Read-only: one external location's isolation mode.
let locations: ExternalLocationsClient | undefined;
export async function getLocationIsolation(name: string): Promise<"ISOLATED" | "OPEN" | undefined> {
  locations ??= new ExternalLocationsClient({});
  const l = locations;
  const res = await call(() => l.getExternalLocation({ name } as never));
  const m = (res as { isolationMode?: unknown }).isolationMode;
  return m === undefined ? undefined : String(m).includes("ISOLATED") ? "ISOLATED" : "OPEN";
}

// Read-only: the workspaces an isolated catalog is bound to.
export async function getCatalogBindings(catalog: string, securableType = "catalog"): Promise<BindingSummary[]> {
  bindings ??= new WorkspaceBindingsClient({});
  const b = bindings;
  const res = await call(() =>
    b.getWorkspaceBindings({ securableType, securableFullName: catalog } as never),
  );
  const list = ((res as { bindings?: Array<{ workspaceId?: bigint | number; bindingType?: unknown }> }).bindings ?? []);
  return list.map((x) => ({
    workspaceId: Number(x.workspaceId),
    bindingType: x.bindingType ? String(x.bindingType) : undefined,
  }));
}
