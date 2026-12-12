import { failureReason } from "../databricks/failure.js";
import { statusOf } from "../databricks/limiter.js";
import { sqlString } from "../databricks/sql.js";
import type { CatalogSummary, BindingSummary } from "../databricks/unity.js";
import { isInternalTable } from "./internal.js";
import { objectKey, type CatalogInfo, type Grant, type Index, type IndexedObject, type ObjectType } from "./types.js";

export interface BuildDeps {
  sql(query: string): Promise<{ columns: string[]; rows: unknown[][] }>;
  listCatalogs(): Promise<CatalogSummary[]>;
  getBindings(name: string, securableType?: string): Promise<BindingSummary[]>;
  getLocationIsolation?(name: string): Promise<"ISOLATED" | "OPEN" | undefined>;
  // Secrets have no information_schema view: they are listed per schema and their direct
  // grants are read one secret at a time.
  listSecrets?(catalog: string, schema: string): Promise<{ name: string; owner?: string }[]>;
  directGrants?(type: "secret", fullName: string): Promise<Grant[]>;
  now?(): number;
  warn?(message: string): void;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function grantFrom(grantee: unknown, privilege: unknown, grantor: unknown, grantable: unknown): Grant {
  return {
    grantee: str(grantee),
    privilege: str(privilege),
    grantor: str(grantor),
    grantable: String(grantable).toUpperCase() === "YES" || grantable === true || grantable === "true",
  };
}

const VIEW_TYPES = /VIEW/i;
const SKIP_SCHEMA = "information_schema";

// Direct rows only. The views also return inherited rows, which multiply by the
// number of child objects, so the filter is applied in the query.
const DIRECT = "inherited_from = 'NONE'";

export async function buildIndex(deps: BuildDeps): Promise<Index> {
  const now = deps.now ?? Date.now;
  const started = now();
  const warnings: Index["warnings"] = [];
  const warn = deps.warn ?? ((m: string) => console.warn(m));
  const timings: Index["timings"] = [];
  const perCatalog: Index["perCatalog"] = [];
  let queries = 0;
  let hiddenInternalTables = 0;
  const q = async (query: string) => {
    queries++;
    return deps.sql(query);
  };
  const phase = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t = now();
    try {
      return await fn();
    } finally {
      timings.push({ phase: name, ms: now() - t });
    }
  };

  const outsideFailed: string[] = [];
  const catalogs = new Map<string, CatalogInfo>();
  const objects = new Map<string, IndexedObject>();
  const put = (o: IndexedObject) => objects.set(objectKey(o.type, o.fullName), o);

  // 1. Catalogs and their isolation mode.
  const catalogList = await phase("catalogs", () => deps.listCatalogs());
  for (const c of catalogList) {
    catalogs.set(c.name, { name: c.name, owner: c.owner, isolationMode: c.isolationMode, catalogType: c.catalogType });
    put({ type: "catalog", fullName: c.name, owner: c.owner, grants: [] });
  }

  // 2. Metastore grants and catalog grants (small).
  const metastoreGrants: Grant[] = [];
  await phase("metastore and catalog grants", async () => {
    const m = await q(
      "SELECT grantee, privilege_type, grantor, is_grantable FROM system.information_schema.metastore_privileges",
    );
    for (const r of m.rows) metastoreGrants.push(grantFrom(r[0], r[1], r[2], r[3]));
    const cg = await q(
      `SELECT catalog_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.catalog_privileges WHERE ${DIRECT}`,
    );
    for (const r of cg.rows) {
      const o = objects.get(objectKey("catalog", str(r[0])));
      o?.grants.push(grantFrom(r[1], r[2], r[3], r[4]));
    }
  });

  // Connections: one object type under the metastore, direct grants only.
  await phase("connections", async () => {
    const conns = await q("SELECT connection_name, connection_owner FROM system.information_schema.connections");
    for (const r of conns.rows) put({ type: "connection", fullName: str(r[0]), owner: str(r[1]), grants: [] });
    const cg = await q(`SELECT connection_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.connection_privileges WHERE ${DIRECT}`);
    for (const r of cg.rows) objects.get(objectKey("connection", str(r[0])))?.grants.push(grantFrom(r[1], r[2], r[3], r[4]));
  });

  // External locations and storage credentials: names, owners and direct grants only. The url and the
  // credential columns are never selected.
  await phase("external locations and credentials", async () => {
    const defs = [
      ["external_location", "external_locations", "external_location_name", "external_location_owner", "external_location_privileges"],
      ["storage_credential", "storage_credentials", "storage_credential_name", "storage_credential_owner", "storage_credential_privileges"],
    ] as const;
    for (const [type, view, nameCol, ownerCol, privView] of defs) {
      try {
        // A failed read is recorded, never shown as an empty list.
        const rows = await q(`SELECT ${nameCol}, ${ownerCol} FROM system.information_schema.${view}`);
        for (const r of rows.rows) put({ type, fullName: str(r[0]), owner: str(r[1]), grants: [] });
        const gr = await q(`SELECT ${nameCol}, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.${privView} WHERE ${DIRECT}`);
        for (const r of gr.rows) objects.get(objectKey(type, str(r[0])))?.grants.push(grantFrom(r[1], r[2], r[3], r[4]));
      } catch {
        outsideFailed.push(type);
      }
    }
  });

  // 3. One catalog at a time, so each result set stays bounded.
  const readCatalog = async (catalog: string) => {
    const c = sqlString(catalog);
    const skip = sqlString(SKIP_SCHEMA);
    const [schemas, schemaGrants, tables, tableGrants, volumes, volumeGrants, routines, routineGrants] =
      await Promise.all([
        q(`SELECT schema_name, schema_owner FROM system.information_schema.schemata WHERE catalog_name = ${c} AND schema_name <> ${skip}`),
        q(`SELECT schema_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.schema_privileges WHERE catalog_name = ${c} AND schema_name <> ${skip} AND ${DIRECT}`),
        q(`SELECT table_schema, table_name, table_owner, table_type FROM system.information_schema.tables WHERE table_catalog = ${c} AND table_schema <> ${skip}`),
        q(`SELECT table_schema, table_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.table_privileges WHERE table_catalog = ${c} AND table_schema <> ${skip} AND ${DIRECT}`),
        q(`SELECT volume_schema, volume_name, volume_owner FROM system.information_schema.volumes WHERE volume_catalog = ${c} AND volume_schema <> ${skip}`),
        q(`SELECT volume_schema, volume_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.volume_privileges WHERE volume_catalog = ${c} AND volume_schema <> ${skip} AND ${DIRECT}`),
        q(`SELECT routine_schema, routine_name, routine_owner FROM system.information_schema.routines WHERE routine_catalog = ${c} AND routine_schema <> ${skip}`),
        q(`SELECT routine_schema, routine_name, grantee, privilege_type, grantor, is_grantable FROM system.information_schema.routine_privileges WHERE routine_catalog = ${c} AND routine_schema <> ${skip} AND ${DIRECT}`),
      ]);

    for (const r of schemas.rows) {
      const full = `${catalog}.${str(r[0])}`;
      put({ type: "schema", fullName: full, parent: catalog, owner: str(r[1]), grants: [] });
    }
    for (const r of schemaGrants.rows) {
      objects.get(objectKey("schema", `${catalog}.${str(r[0])}`))?.grants.push(grantFrom(r[1], r[2], r[3], r[4]));
    }
    const addChild = (type: ObjectType, schema: unknown, name: unknown, owner: unknown) => {
      put({
        type,
        fullName: `${catalog}.${str(schema)}.${str(name)}`,
        parent: `${catalog}.${str(schema)}`,
        owner: str(owner),
        grants: [],
      });
    };
    const addGrant = (type: ObjectType, schema: unknown, name: unknown, g: Grant) => {
      objects.get(objectKey(type, `${catalog}.${str(schema)}.${str(name)}`))?.grants.push(g);
    };
    const tableTypes = new Map<string, ObjectType>();
    for (const r of tables.rows) {
      if (isInternalTable(str(r[1]))) { hiddenInternalTables++; continue; }
      const type: ObjectType = VIEW_TYPES.test(str(r[3])) ? "view" : "table";
      tableTypes.set(`${str(r[0])}.${str(r[1])}`, type);
      addChild(type, r[0], r[1], r[2]);
    }
    for (const r of tableGrants.rows) {
      // table_privileges covers tables and views. Use the type found above.
      const type = tableTypes.get(`${str(r[0])}.${str(r[1])}`);
      if (type) addGrant(type, r[0], r[1], grantFrom(r[2], r[3], r[4], r[5]));
    }
    for (const r of volumes.rows) addChild("volume", r[0], r[1], r[2]);
    for (const r of volumeGrants.rows) addGrant("volume", r[0], r[1], grantFrom(r[2], r[3], r[4], r[5]));
    for (const r of routines.rows) addChild("function", r[0], r[1], r[2]);
    for (const r of routineGrants.rows) addGrant("function", r[0], r[1], grantFrom(r[2], r[3], r[4], r[5]));
  };

  await phase("catalog contents", async () => {
    for (const c of catalogList) {
      const t = now();
      const before = objects.size;
      let failed = false;
      try {
        await readCatalog(c.name);
      } catch {
        // One unreadable catalog must not stop the index. It is counted as failed.
        failed = true;
        catalogs.get(c.name)!.failed = true;
      }
      if (!failed && objects.size - before === 0) {
        const type = c.catalogType ?? "UNKNOWN";
        const message = `Catalog yielded 0 objects (type ${type})`;
        warnings.push({ catalogType: type, message });
        warn(`${message}: ${c.name}`);
        if (type === "DELTASHARING_CATALOG" || type === "FOREIGN_CATALOG") catalogs.get(c.name)!.notIndexed = true;
      }
      let grants = 0;
      for (const o of objects.values()) if (o.fullName === c.name || o.fullName.startsWith(c.name + ".")) grants += o.grants.length;
      perCatalog.push({ objects: objects.size - before, grants, ms: now() - t, failed });
    }
  });

  // 4. Bindings, for isolated catalogs only.
  await phase("bindings", async () => {
    for (const c of catalogList) {
      if (c.isolationMode !== "ISOLATED") continue;
      try {
        catalogs.get(c.name)!.bindings = await deps.getBindings(c.name);
      } catch {
        // Left unset. The status route counts catalogs with no binding info.
      }
    }
    // External locations and storage credentials. Read for the ones the app can see; untested on a real object.
    for (const o of objects.values()) {
      if (o.type !== "external_location" && o.type !== "storage_credential") continue;
      try { o.bindings = await deps.getBindings(o.fullName, o.type); } catch { o.bindingsFailed = true; }
      if (o.type === "external_location" && deps.getLocationIsolation) {
        try { o.isolationMode = await deps.getLocationIsolation(o.fullName); if (!o.isolationMode) o.isolationFailed = true; } catch { o.isolationFailed = true; }
      }
    }
  });

  const builtMs = now();
  return {
    builtAt: new Date(builtMs).toISOString(),
    durationMs: builtMs - started,
    catalogs,
    objects,
    metastoreGrants,
    timings,
    perCatalog,
    queries,
    warnings,
    hiddenInternalTables,
    secretStatus: { schemas: 0, listFailed: 0, grantsFailed: 0, reasons: {} },
    outsideFailed,
  };
}

// Secrets are indexed after the rest, in the background. One unfiltered list call is rejected by
// Unity Catalog, so they are listed schema by schema. Every call goes through the shared limiter
// (3 at a time, 429 retry), so the parallel map below never exceeds 3 in flight.
export async function indexSecrets(
  index: Index,
  deps: Pick<BuildDeps, "listSecrets" | "directGrants">,
  isCurrent: () => boolean = () => true,
): Promise<number> {
  const { listSecrets, directGrants } = deps;
  if (!listSecrets || !directGrants) return 0;
  // Catalogs that cannot hold secrets (shared, foreign and system catalogs) are not asked.
  const noSecrets = new Set([...index.catalogs.values()].filter((c) => c.catalogType === "SYSTEM_CATALOG" || c.catalogType === "DELTASHARING_CATALOG" || c.catalogType === "FOREIGN_CATALOG").map((c) => c.name));
  const schemas = [...index.objects.values()].filter((o) => o.type === "schema" && !noSecrets.has(o.fullName.split(".")[0]));
  let added = 0;
  await Promise.all(schemas.map(async (s) => {
    const [c, sch] = s.fullName.split(".");
    let found: { name: string; owner?: string }[] = [];
    index.secretStatus.schemas++;
    // A failed list is counted. It must not look like a schema with no secrets.
    try { found = await listSecrets(c, sch); } catch (e) {
      // Unity Catalog says this kind of catalog cannot hold secrets: that is an answer, not a failure.
      if (statusOf(e) === 400 && /not supported/i.test(String((e as Error).message))) return;
      index.secretStatus.listFailed++;
      const why = failureReason(e);
      index.secretStatus.reasons[why] = (index.secretStatus.reasons[why] ?? 0) + 1;
      return;
    }
    for (const sec of found) {
      if (!isCurrent()) return; // a newer index replaced this one
      const full = `${s.fullName}.${sec.name}`;
      const o: IndexedObject = { type: "secret", fullName: full, parent: s.fullName, owner: sec.owner ?? "", grants: [] };
      try { o.grants = await directGrants("secret", full); } catch { o.grantsUnconfirmed = true; index.secretStatus.grantsFailed++; }
      index.objects.set(objectKey("secret", full), o);
      added++;
    }
  }));
  return added;
}
