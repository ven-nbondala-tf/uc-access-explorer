import { sqlString } from "../databricks/sql.js";
import { compareInheritance, computeAccess, type AccessRow } from "./access.js";
import { objectKey, type Index, type ObjectType } from "./types.js";

type Live = { grantee: string; privilege: string; source: string };
type Sql = (q: string) => Promise<{ rows: unknown[][] }>;

export interface VerifyAllResult {
  // unconfirmed: the check could not be made for this object (a failed call). It is neither matched nor mismatched.
  objectsChecked: Record<string, { objects: number; matched: number; mismatched: number; unconfirmed: number }>;
  rules: Record<string, number>; // "privilege X on parent type Y: ..." -> number of objects
  queries: number;
  mismatchedObjects: { type: string; fullName: string; missing: number; extra: number }[];
}

const s = (v: unknown) => String(v ?? "");
const cols = "grantee, privilege_type, inherited_from";
const NOT_DIRECT = "inherited_from <> 'NONE'";

// One query per view per catalog. Read-only. Counts only in the result.
export async function verifyAll(
  index: Index,
  sql: Sql,
  skipCatalogs: (name: string) => boolean = () => false,
  // Secrets have no view: one effective-permissions call per secret.
  secretRows?: (fullName: string, principal: string) => Promise<Live[]>,
): Promise<VerifyAllResult> {
  const result: VerifyAllResult = { objectsChecked: {}, rules: {}, queries: 0, mismatchedObjects: [] };
  const q = async (query: string) => { result.queries++; return sql(query); };
  const bump = (t: string, k: "objects" | "matched" | "mismatched" | "unconfirmed") => {
    (result.objectsChecked[t] ??= { objects: 0, matched: 0, mismatched: 0, unconfirmed: 0 })[k]++;
  };

  for (const cat of index.catalogs.values()) {
    if (skipCatalogs(cat.name)) continue;
    const c = sqlString(cat.name);
    const live = new Map<string, Live[]>(); // objectKey -> rows
    const add = (key: string, r: unknown[], o: number) => {
      const list = live.get(key) ?? [];
      list.push({ grantee: s(r[o]), privilege: s(r[o + 1]), source: s(r[o + 2]) });
      live.set(key, list);
    };
    const cp = await q(`SELECT ${cols} FROM system.information_schema.catalog_privileges WHERE catalog_name = ${c} AND ${NOT_DIRECT}`);
    for (const r of cp.rows) add(objectKey("catalog", cat.name), r, 0);
    const sp = await q(`SELECT schema_name, ${cols} FROM system.information_schema.schema_privileges WHERE catalog_name = ${c} AND ${NOT_DIRECT}`);
    for (const r of sp.rows) add(objectKey("schema", `${cat.name}.${s(r[0])}`), r, 1);
    const tp = await q(`SELECT table_schema, table_name, ${cols} FROM system.information_schema.table_privileges WHERE table_catalog = ${c} AND ${NOT_DIRECT}`);
    for (const r of tp.rows) {
      const full = `${cat.name}.${s(r[0])}.${s(r[1])}`;
      const key = index.objects.has(objectKey("view", full)) ? objectKey("view", full) : objectKey("table", full);
      add(key, r, 2);
    }
    const vp = await q(`SELECT volume_schema, volume_name, ${cols} FROM system.information_schema.volume_privileges WHERE volume_catalog = ${c} AND ${NOT_DIRECT}`);
    for (const r of vp.rows) add(objectKey("volume", `${cat.name}.${s(r[0])}.${s(r[1])}`), r, 2);
    const rp = await q(`SELECT routine_schema, routine_name, ${cols} FROM system.information_schema.routine_privileges WHERE routine_catalog = ${c} AND ${NOT_DIRECT}`);
    for (const r of rp.rows) add(objectKey("function", `${cat.name}.${s(r[0])}.${s(r[1])}`), r, 2);

    for (const [key, obj] of index.objects) {
      if (obj.type === "secret") continue; // no view: checked separately below
      if (obj.fullName !== cat.name && !obj.fullName.startsWith(cat.name + ".")) continue;
      const computed: AccessRow[] = computeAccess(index, obj.type, obj.fullName) ?? [];
      const cmp = compareInheritance(computed, live.get(key) ?? []);
      bump(obj.type, "objects");
      bump(obj.type, cmp.matches ? "matched" : "mismatched");
      if (!cmp.matches && result.mismatchedObjects.length < 500)
        result.mismatchedObjects.push({ type: obj.type, fullName: obj.fullName, missing: cmp.missing.length, extra: cmp.extra.length });
      const parentOf = (src: string) => (src === "CATALOG" ? "catalog" : "schema");
      for (const k of cmp.missing) {
        const [, priv, src] = k.split("|");
        const rule = `privilege ${priv} on parent type ${parentOf(src)}: app says inherited by child type ${obj.type}, view says not`;
        result.rules[rule] = (result.rules[rule] ?? 0) + 1;
      }
      for (const k of cmp.extra) {
        const [, priv, src] = k.split("|");
        const rule = `privilege ${priv} on parent type ${parentOf(src)}: view says inherited by child type ${obj.type}, app says not`;
        result.rules[rule] = (result.rules[rule] ?? 0) + 1;
      }
    }
  }
  // Objects under the metastore have no parent, so any inherited row in the view is a difference.
  const top = [
    ["connection", "connection_privileges", "connection_name"],
    ["external_location", "external_location_privileges", "external_location_name"],
    ["storage_credential", "storage_credential_privileges", "storage_credential_name"],
  ] as const;
  for (const [type, view, nameCol] of top) {
    let rows: unknown[][] = [];
    let readable = true;
    try { rows = (await q(`SELECT ${nameCol}, ${cols} FROM system.information_schema.${view} WHERE ${NOT_DIRECT}`)).rows; } catch { readable = false; }
    const live = new Map<string, Live[]>();
    for (const r of rows) {
      const list = live.get(s(r[0])) ?? [];
      list.push({ grantee: s(r[1]), privilege: s(r[2]), source: s(r[3]) });
      live.set(s(r[0]), list);
    }
    for (const obj of index.objects.values()) {
      if (obj.type !== type) continue;
      if (!readable) { bump(type, "objects"); bump(type, "unconfirmed"); continue; } // not confirmed, never a match
      const cmp = compareInheritance(computeAccess(index, type, obj.fullName) ?? [], live.get(obj.fullName) ?? []);
      bump(type, "objects");
      bump(type, cmp.matches ? "matched" : "mismatched");
      if (!cmp.matches) result.mismatchedObjects.push({ type, fullName: obj.fullName, missing: cmp.missing.length, extra: cmp.extra.length });
    }
  }
  if (secretRows) {
    for (const obj of index.objects.values()) {
      if (obj.type !== "secret") continue;
      let cmp: ReturnType<typeof compareInheritance>;
      try { cmp = await verifySecret(computeAccess(index, "secret", obj.fullName) ?? [], (p) => secretRows(obj.fullName, p), () => result.queries++); } catch { bump("secret", "objects"); bump("secret", "unconfirmed"); continue; }
      bump("secret", "objects");
      bump("secret", cmp.matches ? "matched" : "mismatched");
      if (!cmp.matches) result.mismatchedObjects.push({ type: "secret", fullName: obj.fullName, missing: cmp.missing.length, extra: cmp.extra.length });
    }
  }
  return result;
}

// Secrets have no view and an effective-permissions call without a principal returns only the caller,
// so each principal that has an inherited row is asked about separately. This finds inherited rows the
// app computed that Unity Catalog does not report. It cannot find extra rows for other principals.
export async function verifySecret(
  computed: AccessRow[],
  fetchFor: (principal: string) => Promise<Live[]>,
  onCall: () => void = () => {},
) {
  const inherited = computed.filter((r) => r.source === "CATALOG" || r.source === "SCHEMA");
  const principals = [...new Set(inherited.map((r) => r.grantee))];
  const live: Live[] = [];
  for (const p of principals) { onCall(); live.push(...(await fetchFor(p))); }
  const mine = inherited.map((r) => `${r.grantee}|${r.privilege}|${r.source}`);
  const theirs = new Set(live.map((r) => `${r.grantee}|${r.privilege.replace(/_/g, " ").toUpperCase()}|${r.source}`));
  const missing = mine.filter((k) => !theirs.has(k));
  return { checked: inherited.length, missing, extra: [] as string[], matches: missing.length === 0 };
}
