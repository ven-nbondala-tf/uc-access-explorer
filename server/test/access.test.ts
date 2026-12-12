import { describe, expect, it } from "vitest";
import { compareInheritance, computeAccess, privilegeApplies } from "../src/index/access.js";
import { inheritedRowsQuery } from "../src/databricks/live.js";
import { assertReadOnlySql } from "../src/databricks/sql.js";
import { objectKey, type Grant, type Index, type IndexedObject } from "../src/index/types.js";

const g = (grantee: string, privilege: string): Grant => ({ grantee, privilege, grantor: "owner_a", grantable: false });

function fixture(): Index {
  const objects = new Map<string, IndexedObject>();
  const put = (o: IndexedObject) => objects.set(objectKey(o.type, o.fullName), o);
  put({ type: "catalog", fullName: "sales", grants: [g("g_cat", "USE CATALOG"), g("g_cat", "SELECT")] });
  put({ type: "schema", fullName: "sales.crm", parent: "sales", grants: [g("g_sch", "USE SCHEMA"), g("g_sch", "SELECT"), g("g_sch", "EXECUTE")] });
  put({ type: "table", fullName: "sales.crm.customers", parent: "sales.crm", grants: [g("g_tbl", "MODIFY")] });
  put({ type: "volume", fullName: "sales.crm.files", parent: "sales.crm", grants: [] });
  return {
    builtAt: "2026-01-01T00:00:00Z", durationMs: 0, catalogs: new Map(), objects,
    metastoreGrants: [g("g_meta", "SELECT"), g("g_meta", "CREATE CATALOG")],
    timings: [], perCatalog: [], queries: 0, warnings: [], hiddenInternalTables: 0,
  };
}

describe("computeAccess", () => {
  it("combines direct, schema, catalog and metastore rows for a table", () => {
    const rows = computeAccess(fixture(), "table", "sales.crm.customers")!;
    const has = (grantee: string, privilege: string, source: string) =>
      rows.some((r) => r.grantee === grantee && r.privilege === privilege && r.source === source);
    expect(has("g_tbl", "MODIFY", "DIRECT")).toBe(true);
    expect(has("g_sch", "SELECT", "SCHEMA")).toBe(true);
    expect(has("g_cat", "SELECT", "CATALOG")).toBe(true);
    expect(has("g_meta", "SELECT", "METASTORE")).toBe(true);
  });

  it("does not inherit privileges that do not apply to the child type", () => {
    const rows = computeAccess(fixture(), "table", "sales.crm.customers")!;
    expect(rows.some((r) => r.privilege === "USE SCHEMA")).toBe(false);
    expect(rows.some((r) => r.privilege === "USE CATALOG")).toBe(false);
    expect(rows.some((r) => r.privilege === "EXECUTE")).toBe(false);
    expect(rows.some((r) => r.privilege === "CREATE CATALOG")).toBe(false);
  });

  it("applies SELECT to tables but not to volumes", () => {
    const rows = computeAccess(fixture(), "volume", "sales.crm.files")!;
    expect(rows.some((r) => r.privilege === "SELECT")).toBe(false);
  });

  it("gives a schema its catalog's rows and a catalog only its own and the metastore's", () => {
    const schema = computeAccess(fixture(), "schema", "sales.crm")!;
    expect(schema.some((r) => r.grantee === "g_cat" && r.privilege === "USE SCHEMA")).toBe(false);
    expect(schema.some((r) => r.grantee === "g_cat" && r.source === "CATALOG" && r.privilege === "SELECT")).toBe(true);
    const cat = computeAccess(fixture(), "catalog", "sales")!;
    expect(cat.every((r) => r.source === "DIRECT" || r.source === "METASTORE")).toBe(true);
  });

  it("returns undefined for an unknown object", () => {
    expect(computeAccess(fixture(), "table", "sales.crm.nope")).toBeUndefined();
  });

  it("normalizes privilege spelling", () => {
    expect(privilegeApplies("volume", "READ_VOLUME")).toBe(true);
  });
});

describe("compareInheritance", () => {
  const computed = () => computeAccess(fixture(), "table", "sales.crm.customers")!;
  const liveSame = [
    { grantee: "g_sch", privilege: "SELECT", source: "SCHEMA" },
    { grantee: "g_cat", privilege: "SELECT", source: "CATALOG" },
  ];

  it("matches when the view reports the same inherited rows, ignoring metastore rows", () => {
    const r = compareInheritance(computed(), liveSame);
    expect(r.matches).toBe(true);
    expect(r.checked).toBe(2);
  });

  it("flags a row the view has and the app does not", () => {
    const r = compareInheritance(computed(), [...liveSame, { grantee: "g_x", privilege: "SELECT", source: "CATALOG" }]);
    expect(r.matches).toBe(false);
    expect(r.extra).toEqual(["g_x|SELECT|CATALOG"]);
  });

  it("flags a row the app computes and the view does not", () => {
    const r = compareInheritance(computed(), [liveSame[0]]);
    expect(r.matches).toBe(false);
    expect(r.missing).toEqual(["g_cat|SELECT|CATALOG"]);
  });
});

describe("inheritedRowsQuery", () => {
  it("builds read-only queries for every type", () => {
    for (const [type, name] of [
      ["catalog", "sales"], ["schema", "sales.crm"], ["table", "sales.crm.t"],
      ["view", "sales.crm.v"], ["volume", "sales.crm.vol"], ["function", "sales.crm.f"],
    ] as const) {
      const q = inheritedRowsQuery(type, name);
      expect(() => assertReadOnlySql(q)).not.toThrow();
      expect(q).toContain("inherited_from <> 'NONE'");
    }
  });
});

import { verifyAll } from "../src/index/verifyAll.js";
describe("verifyAll", () => {
  it("reports a matching object and a rule for a mismatch, one query per view per catalog", async () => {
    const idx = fixture();
    idx.catalogs.set("sales", { name: "sales" });
    const queries: string[] = [];
    const sql = async (q: string) => {
      queries.push(q);
      if (q.includes("schema_privileges")) return { rows: [] };
      if (q.includes("table_privileges")) return { rows: [["crm", "customers", "g_sch", "SELECT", "SCHEMA"], ["crm", "customers", "g_zz", "SELECT", "CATALOG"]] };
      return { rows: [] };
    };
    const r = await verifyAll(idx, sql);
    expect(queries).toHaveLength(8); // five views for the catalog, three for objects under the metastore
    expect(r.objectsChecked.table.mismatched).toBe(1);
    expect(Object.keys(r.rules).some((k) => k.includes("view says inherited by child type table"))).toBe(true);
  });
});

describe("BROWSE", () => {
  it("is not inherited, because the views do not report it as inherited", () => {
    expect(privilegeApplies("table", "BROWSE")).toBe(false);
  });
});

describe("verifyAll for secrets", () => {
  async function run(fetchFor: (fullName: string, principal: string) => Promise<Array<{ grantee: string; privilege: string; source: string }>>) {
    const { verifyAll } = await import("../src/index/verifyAll.js");
    const idx = fixture();
    idx.objects.set(objectKey("secret", "sales.crm.k"), { type: "secret", fullName: "sales.crm.k", parent: "sales.crm", grants: [g("g_direct", "READ SECRET")] });
    idx.objects.get(objectKey("schema", "sales.crm"))!.grants.push(g("g_mgr", "MANAGE"));
    return verifyAll(idx, async () => ({ rows: [] }), undefined, fetchFor);
  }
  it("matches when Unity Catalog reports the inherited privilege for that principal", async () => {
    const asked: string[] = [];
    const r = await run(async (_n, p) => { asked.push(p); return [{ grantee: p, privilege: "MANAGE", source: "SCHEMA" }]; });
    expect(r.objectsChecked.secret).toEqual({ objects: 1, matched: 1, mismatched: 0, unconfirmed: 0 });
    expect(asked).toEqual(["g_mgr"]);
  });
  it("reports a mismatch when an inherited row is not reported", async () => {
    const r = await run(async () => []);
    expect(r.objectsChecked.secret.mismatched).toBe(1);
    expect(r.mismatchedObjects[0]).toMatchObject({ type: "secret", missing: 1, extra: 0 });
  });
  it("does not inherit READ SECRET from a schema or a catalog", () => {
    expect(privilegeApplies("secret", "READ SECRET")).toBe(false);
    const idx = fixture();
    idx.objects.set(objectKey("secret", "sales.crm.k"), { type: "secret", fullName: "sales.crm.k", parent: "sales.crm", grants: [] });
    idx.objects.get(objectKey("schema", "sales.crm"))!.grants.push(g("g_x", "READ SECRET"));
    expect(computeAccess(idx, "secret", "sales.crm.k")!.some((r) => r.grantee === "g_x")).toBe(false);
  });
  it("counts a secret once even when its catalog is also checked against the views", async () => {
    const { verifyAll } = await import("../src/index/verifyAll.js");
    const idx = fixture();
    idx.catalogs.set("sales", { name: "sales" } as never);
    idx.objects.set(objectKey("secret", "sales.crm.k"), { type: "secret", fullName: "sales.crm.k", parent: "sales.crm", grants: [] });
    idx.objects.get(objectKey("schema", "sales.crm"))!.grants.push(g("g_mgr", "MANAGE"));
    const r = await verifyAll(idx, async () => ({ rows: [] }), undefined, async (_n, p) => [{ grantee: p, privilege: "MANAGE", source: "SCHEMA" }]);
    expect(r.objectsChecked.secret).toEqual({ objects: 1, matched: 1, mismatched: 0, unconfirmed: 0 });
  });
});
