import { isTopLevel, objectKey, type Grant, type Index, type ObjectType } from "./types.js";

// Where an access row comes from. The views report CATALOG and SCHEMA for inherited rows
// and never METASTORE, so METASTORE is computed here only.
export type Source = "DIRECT" | "SCHEMA" | "CATALOG" | "METASTORE";

export interface AccessRow {
  grantee: string;
  privilege: string;
  grantor: string;
  grantable: boolean;
  source: Source;
}

// BROWSE is left out: the views never report it as inherited (checked live, 0 of 5 child types).
const GENERAL = ["ALL PRIVILEGES", "MANAGE", "APPLY TAG"];
const OBJECT_LEVEL = ["SELECT", "MODIFY", "READ VOLUME", "WRITE VOLUME", "EXECUTE"];

// Privileges that make sense on each object type. A privilege granted higher up is
// inherited only when it applies to the child type.
const APPLIES: Record<ObjectType, Set<string>> = {
  table: new Set([...GENERAL, "SELECT", "MODIFY"]),
  view: new Set([...GENERAL, "SELECT", "MODIFY"]),
  volume: new Set([...GENERAL, "READ VOLUME", "WRITE VOLUME"]),
  function: new Set([...GENERAL, "EXECUTE"]),
  // READ SECRET and WRITE SECRET cannot be granted on a schema or catalog (checked live), so a secret
  // inherits only the general privileges.
  secret: new Set<string>(GENERAL),
  schema: new Set([...GENERAL, ...OBJECT_LEVEL, "USE SCHEMA", "CREATE TABLE", "CREATE VOLUME", "CREATE FUNCTION", "CREATE MODEL", "CREATE MATERIALIZED VIEW", "CREATE SECRET"]),
  // Connections sit directly under the metastore and inherit nothing: a metastore-level USE CONNECTION
  // gives no access on a connection (checked live).
  connection: new Set<string>(),
  external_location: new Set<string>(),
  storage_credential: new Set<string>(),
  catalog: new Set([...GENERAL, ...OBJECT_LEVEL, "USE CATALOG", "USE SCHEMA", "CREATE SCHEMA", "CREATE TABLE", "CREATE VOLUME", "CREATE FUNCTION", "CREATE MODEL", "CREATE MATERIALIZED VIEW", "CREATE SECRET"]),
};

export const normalizePrivilege = (p: string) => p.replace(/_/g, " ").trim().toUpperCase();

export function privilegeApplies(type: ObjectType, privilege: string): boolean {
  return APPLIES[type].has(normalizePrivilege(privilege));
}

function rowsFrom(grants: Grant[], source: Source, type: ObjectType | undefined): AccessRow[] {
  return grants
    .filter((g) => !type || privilegeApplies(type, g.privilege))
    .map((g) => ({ ...g, privilege: normalizePrivilege(g.privilege), source }));
}

// Who can do what on one object: its direct grants, plus what it inherits from the
// schema, the catalog and the metastore. Reads the in-memory index only.
export function computeAccess(index: Index, type: ObjectType, fullName: string): AccessRow[] | undefined {
  const obj = index.objects.get(objectKey(type, fullName));
  if (!obj) return undefined;
  const rows: AccessRow[] = rowsFrom(obj.grants, "DIRECT", undefined);

  const parts = fullName.split(".");
  const catalog = parts[0];
  const schema = parts.length >= 2 ? `${parts[0]}.${parts[1]}` : undefined;

  if (isTopLevel(type)) return rows;
  if (type !== "catalog" && type !== "schema" && schema) {
    const s = index.objects.get(objectKey("schema", schema));
    if (s) rows.push(...rowsFrom(s.grants, "SCHEMA", type));
  }
  if (type !== "catalog") {
    const c = index.objects.get(objectKey("catalog", catalog));
    if (c) rows.push(...rowsFrom(c.grants, "CATALOG", type));
  }
  rows.push(...rowsFrom(index.metastoreGrants, "METASTORE", type));
  return rows;
}

const keyOf = (r: { grantee: string; privilege: string; source: string }) => `${r.grantee}|${normalizePrivilege(r.privilege)}|${r.source}`;

export interface Comparison {
  checked: number;
  missing: string[]; // computed here, not in the view
  extra: string[]; // in the view, not computed here
  matches: boolean;
}

// Compares computed CATALOG and SCHEMA rows with the view's inherited rows for the same object.
// METASTORE rows are ignored because the views never report them.
export function compareInheritance(
  computed: AccessRow[],
  live: Array<{ grantee: string; privilege: string; source: string }>,
): Comparison {
  const mine = new Set(computed.filter((r) => r.source === "CATALOG" || r.source === "SCHEMA").map(keyOf));
  const theirs = new Set(live.filter((r) => r.source === "CATALOG" || r.source === "SCHEMA").map(keyOf));
  const missing = [...mine].filter((k) => !theirs.has(k));
  const extra = [...theirs].filter((k) => !mine.has(k));
  return { checked: theirs.size, missing, extra, matches: missing.length === 0 && extra.length === 0 };
}
