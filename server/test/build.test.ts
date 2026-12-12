import { describe, expect, it } from "vitest";
import { buildIndex, type BuildDeps } from "../src/index/build.js";
import { objectKey } from "../src/index/types.js";
import { sqlString, assertReadOnlySql } from "../src/databricks/sql.js";

// Sanitized fixtures. Names are invented.
function fakeDeps(overrides: Partial<BuildDeps> = {}, seen: string[] = []): BuildDeps {
  return {
    listCatalogs: async () => [
      { name: "sales", owner: "owner_a", isolationMode: "ISOLATED" },
      { name: "open_cat", owner: "owner_b", isolationMode: "OPEN" },
    ],
    getBindings: async () => [{ workspaceId: 111, bindingType: "BINDING_TYPE_READ_WRITE" }],
    sql: async (query: string) => {
      seen.push(query);
      const has = (s: string) => query.includes(s);
      if (has("metastore_privileges")) return { columns: [], rows: [["g_meta", "READ_METADATA", "admin", "NO"]] };
      if (has("catalog_privileges")) return { columns: [], rows: [["sales", "g_use", "USE_CATALOG", "admin", "NO"]] };
      if (has("information_schema.schemata") && has("'sales'")) return { columns: [], rows: [["crm", "owner_a"]] };
      if (has("schema_privileges") && has("'sales'")) return { columns: [], rows: [["crm", "g_schema", "SELECT", "owner_a", "NO"]] };
      if (has("information_schema.tables") && has("'sales'"))
        return { columns: [], rows: [["crm", "customers", "owner_a", "MANAGED"], ["crm", "v_customers", "owner_a", "VIEW"]] };
      if (has("table_privileges") && has("'sales'"))
        return { columns: [], rows: [["crm", "customers", "g_table", "MODIFY", "owner_a", "YES"], ["crm", "v_customers", "g_view", "SELECT", "owner_a", "NO"]] };
      if (has("information_schema.volumes") && has("'sales'")) return { columns: [], rows: [["crm", "files", "owner_a"]] };
      if (has("information_schema.routines") && has("'sales'")) return { columns: [], rows: [["crm", "f1", "owner_a"]] };
      return { columns: [], rows: [] };
    },
    ...overrides,
  };
}

describe("buildIndex", () => {
  it("indexes catalogs, schemas, tables, views, volumes and functions", async () => {
    const idx = await buildIndex(fakeDeps());
    const types = [...idx.objects.values()].map((o) => o.type).sort();
    expect(types).toEqual(["catalog", "catalog", "function", "schema", "table", "view", "volume"]);
    expect(idx.objects.get(objectKey("view", "sales.crm.v_customers"))?.grants[0].privilege).toBe("SELECT");
    expect(idx.objects.get(objectKey("table", "sales.crm.customers"))?.grants[0].grantable).toBe(true);
    expect(idx.objects.get(objectKey("table", "sales.crm.customers"))?.grants[0].grantor).toBe("owner_a");
  });

  it("keeps the metastore grants separately", async () => {
    const idx = await buildIndex(fakeDeps());
    expect(idx.metastoreGrants).toHaveLength(1);
  });

  it("asks only for direct rows and skips information_schema", async () => {
    const seen: string[] = [];
    await buildIndex(fakeDeps({}, seen));
    const privilegeQueries = seen.filter((s) => s.includes("_privileges") && !s.includes("metastore_privileges"));
    expect(privilegeQueries.length).toBeGreaterThan(0);
    for (const s of privilegeQueries) expect(s).toContain("inherited_from = 'NONE'");
    for (const s of seen) assertReadOnlySql(s);
    expect(seen.filter((s) => s.includes("<> 'information_schema'")).length).toBeGreaterThan(0);
  });

  it("reads one catalog at a time", async () => {
    const seen: string[] = [];
    await buildIndex(fakeDeps({}, seen));
    for (const s of seen.filter((s) => /table_privileges|information_schema\.tables/.test(s)))
      expect(s).toMatch(/table_catalog = '(sales|open_cat)'/);
  });

  it("reads bindings only for isolated catalogs", async () => {
    const asked: string[] = [];
    const idx = await buildIndex(fakeDeps({ getBindings: async (c) => { asked.push(c); return [{ workspaceId: 1 }]; } }));
    expect(asked).toEqual(["sales"]);
    expect(idx.catalogs.get("sales")?.bindings).toHaveLength(1);
    expect(idx.catalogs.get("open_cat")?.bindings).toBeUndefined();
  });

  it("warns, with the catalog type, when a catalog yields 0 objects", async () => {
    const warned: string[] = [];
    const idx = await buildIndex(fakeDeps({
      listCatalogs: async () => [
        { name: "sales", catalogType: "MANAGED_CATALOG" },
        { name: "empty_int", catalogType: "INTERNAL_CATALOG" },
        { name: "shared_x", catalogType: "DELTASHARING_CATALOG" },
        { name: "foreign_x", catalogType: "FOREIGN_CATALOG" },
      ],
      warn: (m) => warned.push(m),
    }));
    expect(warned).toHaveLength(3);
    expect(warned[0]).toContain("INTERNAL_CATALOG");
    expect(idx.warnings.map((w) => w.catalogType)).toEqual(["INTERNAL_CATALOG", "DELTASHARING_CATALOG", "FOREIGN_CATALOG"]);
    expect(idx.catalogs.get("empty_int")?.notIndexed).toBeUndefined();
    expect(idx.catalogs.get("shared_x")?.notIndexed).toBe(true);
    expect(idx.catalogs.get("foreign_x")?.notIndexed).toBe(true);
    expect(idx.catalogs.get("sales")?.catalogType).toBe("MANAGED_CATALOG");
  });

  it("keeps going when one catalog cannot be read", async () => {
    const base = fakeDeps();
    const idx = await buildIndex({
      ...base,
      sql: async (q) => {
        if (q.includes("'open_cat'")) throw new Error("denied");
        return base.sql(q);
      },
    });
    expect(idx.perCatalog.some((c) => c.failed)).toBe(true);
    expect(idx.objects.has(objectKey("table", "sales.crm.customers"))).toBe(true);
  });
});

describe("sqlString", () => {
  it("escapes quotes and backslashes", () => {
    expect(sqlString("a'b")).toBe("'a''b'");
    expect(sqlString("a\\b")).toBe("'a\\\\b'");
  });
  it("rejects control characters", () => {
    expect(() => sqlString("a\nb")).toThrow();
  });
});

import { treeCatalogs } from "../src/index/store.js";
describe("tree", () => {
  it("is empty before the index exists", () => {
    expect(treeCatalogs()).toEqual({ catalogs: [], hiddenInternal: 0 });
  });
});

describe("connection query", () => {
  it("selects only the name and the owner from the connections view", async () => {
    const queries: string[] = [];
    const deps = {
      sql: async (q: string) => { queries.push(q); return { columns: [], rows: [] }; },
      listCatalogs: async () => [],
      getBindings: async () => [],
      warn: () => {},
    };
    await buildIndex(deps as never);
    const q = queries.find((x) => x.includes("information_schema.connections"))!;
    expect(q).toBe("SELECT connection_name, connection_owner FROM system.information_schema.connections");
    for (const col of ["connection_options", "url", "credential"]) expect(q).not.toContain(col);
  });
});

describe("indexSecrets", () => {
  it("adds secrets with their direct grants, after the index is built", async () => {
    const { indexSecrets } = await import("../src/index/build.js");
    const idx = await buildIndex({ sql: async () => ({ columns: [], rows: [] }), listCatalogs: async () => [{ name: "c" }], getBindings: async () => [], warn: () => {} } as never);
    idx.objects.set(objectKey("schema", "c.s"), { type: "schema", fullName: "c.s", parent: "c", owner: "o", grants: [] });
    expect([...idx.objects.values()].some((o) => o.type === "secret")).toBe(false);
    const n = await indexSecrets(idx, {
      listSecrets: async (c, s) => (c === "c" && s === "s" ? [{ name: "k", owner: "o" }] : []),
      directGrants: async () => [{ grantee: "g", privilege: "READ SECRET", grantor: "", grantable: false }],
    });
    expect(n).toBe(1);
    expect(idx.objects.get(objectKey("secret", "c.s.k"))?.grants).toHaveLength(1);
  });
  it("stops adding when a newer index replaced this one", async () => {
    const { indexSecrets } = await import("../src/index/build.js");
    const idx = await buildIndex({ sql: async () => ({ columns: [], rows: [] }), listCatalogs: async () => [], getBindings: async () => [], warn: () => {} } as never);
    idx.objects.set(objectKey("schema", "c.s"), { type: "schema", fullName: "c.s", parent: "c", owner: "o", grants: [] });
    const n = await indexSecrets(idx, { listSecrets: async () => [{ name: "k" }], directGrants: async () => [] }, () => false);
    expect(n).toBe(0);
  });
});
