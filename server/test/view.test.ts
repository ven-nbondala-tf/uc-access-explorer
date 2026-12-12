import { describe, expect, it } from "vitest";
import { buildObjectView, childrenOf, principalKind, refineGroupsLive } from "../src/index/view.js";
import { clearEffectiveCache, effectivePrivileges } from "../src/databricks/effective.js";
import { isInternalTable } from "../src/index/internal.js";
import { buildIndex } from "../src/index/build.js";
import { objectKey, type Grant, type Index, type IndexedObject } from "../src/index/types.js";

const g = (grantee: string, privilege: string, grantor = "owner_a"): Grant => ({ grantee, privilege, grantor, grantable: false });

function fixture(): Index {
  const objects = new Map<string, IndexedObject>();
  const put = (o: IndexedObject) => objects.set(objectKey(o.type, o.fullName), o);
  put({ type: "catalog", fullName: "sales", owner: "cat_owner", grants: [g("g_cat", "USE CATALOG"), g("g_cat", "SELECT"), g("g_browse", "BROWSE")] });
  put({ type: "schema", fullName: "sales.crm", parent: "sales", owner: "sch_owner", grants: [g("g_sch", "USE SCHEMA"), g("g_sch", "SELECT")] });
  put({ type: "table", fullName: "sales.crm.customers", parent: "sales.crm", owner: "tbl_owner", grants: [g("g_tbl", "MODIFY")] });
  put({ type: "table", fullName: "sales.crm.orders", parent: "sales.crm", owner: "tbl_owner", grants: [] });
  const catalogs = new Map([["sales", { name: "sales", catalogType: "MANAGED_CATALOG", isolationMode: "ISOLATED", bindings: [{ workspaceId: 1 }] }]]);
  return { builtAt: "x", durationMs: 0, catalogs, objects, metastoreGrants: [g("g_meta", "BROWSE")], timings: [], perCatalog: [], queries: 0, warnings: [], hiddenInternalTables: 0 };
}

describe("buildObjectView", () => {
  const v = buildObjectView(fixture(), "table", "sales.crm.customers")!;
  it("shows the owner, direct and inherited groups with counts", () => {
    expect(v.groups[0]).toMatchObject({ principal: "tbl_owner", source: "OWNER" });
    expect(v.groups.some((x) => x.principal === "g_tbl" && x.source === "DIRECT")).toBe(true);
    expect(v.groups.some((x) => x.principal === "g_sch" && x.source === "SCHEMA" && x.from === "sales.crm")).toBe(true);
    expect(v.counts.direct).toBe(1); // principals, not privileges
    expect(v.counts.read.hold).toBe(3); // owner, schema SELECT, catalog SELECT
    expect(v.counts.modify.hold).toBe(2); // owner, MODIFY
  });
  it("keeps BROWSE on its own line, with the catalog's and the metastore's principals", () => {
    expect(v.browse).toEqual(["g_browse", "g_meta"]);
    expect(v.groups.some((x) => x.privileges.includes("BROWSE"))).toBe(false);
  });
  it("checks USE CATALOG and USE SCHEMA for each principal, with where each comes from", () => {
    const sch = v.groups.find((x) => x.principal === "g_sch")!;
    const [cat, schema] = sch.requirements;
    expect(cat).toMatchObject({ privilege: "USE CATALOG", status: "no" }); // only g_cat holds it, and g_sch is a group
    expect(schema).toMatchObject({ privilege: "USE SCHEMA", status: "yes", via: "granted on the schema" });
    const c = v.groups.find((x) => x.principal === "g_cat" && x.source === "CATALOG")!;
    expect(c.requirements[0]).toMatchObject({ status: "yes", via: "granted on the catalog" });
    expect(c.requirements[1].status).toBe("no");
  });
  it("skips the USE checks for the owner", () => {
    expect(v.groups[0].skipsUseChecks).toBe("owner of the table");
    expect(v.groups[0].requirements).toEqual([]);
  });
  it("reports the catalog isolation and bindings", () => {
    expect(v.catalog).toMatchObject({ isolationMode: "ISOLATED", boundWorkspaces: 1 });
  });
});

describe("principalKind", () => {
  it("tells users, service principals and groups apart", () => {
    expect(principalKind("a@b.c")).toBe("user");
    expect(principalKind("11111111-2222-3333-4444-555555555555")).toBe("service principal");
    expect(principalKind("analysts")).toBe("group");
  });
});

describe("childrenOf", () => {
  it("lists a schema's children sorted by name", () => {
    expect(childrenOf(fixture(), "sales.crm").map((c) => c.name)).toEqual(["customers", "orders"]);
  });
});

describe("isInternalTable", () => {
  const u = "389373f0_7f56_48b7_bec8_58fbf6d146e1";
  it("matches pipeline backing and event log tables only", () => {
    expect(isInternalTable(`__materialization_mat_${u}_o`)).toBe(true);
    expect(isInternalTable(`__materialization_mat_${u}_order_events_dedup_1`)).toBe(true);
    expect(isInternalTable(`event_log_${u}`)).toBe(true);
    expect(isInternalTable("event_log")).toBe(false);
    expect(isInternalTable("customers")).toBe(false);
    expect(isInternalTable(`my_event_log_${u}`)).toBe(false);
  });
  it("keeps them out of the index and counts them", async () => {
    const idx = await buildIndex({
      listCatalogs: async () => [{ name: "c", catalogType: "MANAGED_CATALOG" }],
      getBindings: async () => [],
      warn: () => {},
      sql: async (q) => {
        if (q.includes("information_schema.schemata")) return { columns: [], rows: [["s", "o"]] };
        if (q.includes("information_schema.tables"))
          return { columns: [], rows: [["s", "real", "o", "MANAGED"], ["s", `event_log_${u}`, "o", "MANAGED"], ["s", `__materialization_mat_${u}_o`, "o", "MANAGED"]] };
        return { columns: [], rows: [] };
      },
    });
    expect([...idx.objects.keys()].filter((k) => k.startsWith("table:"))).toEqual(["table:c.s.real"]);
    expect(idx.hiddenInternalTables).toBe(2);
  });
});

describe("requirements for users and groups the app cannot expand", () => {
  it("says unconfirmed when only another group holds the privilege and the principal is a user", () => {
    const idx = fixture();
    idx.objects.get(objectKey("table", "sales.crm.customers"))!.grants.push(g("someone@example.com", "SELECT"));
    const v = buildObjectView(idx, "table", "sales.crm.customers")!;
    const u = v.groups.find((x) => x.principal === "someone@example.com")!;
    expect(u.requirements.map((r) => r.status)).toEqual(["unconfirmed", "unconfirmed"]);
  });
  it("counts account users as holding the privilege for everyone", () => {
    const idx = fixture();
    idx.objects.get(objectKey("catalog", "sales"))!.grants.push(g("account users", "USE CATALOG"));
    const v = buildObjectView(idx, "table", "sales.crm.customers")!;
    const sch = v.groups.find((x) => x.principal === "g_sch")!;
    expect(sch.requirements[0]).toMatchObject({ status: "yes" });
    expect(sch.requirements[0].via).toContain("account users");
  });
  it("lets MANAGE on the object skip the checks", () => {
    const idx = fixture();
    idx.objects.get(objectKey("table", "sales.crm.customers"))!.grants.push(g("manager_g", "MANAGE"));
    const v = buildObjectView(idx, "table", "sales.crm.customers")!;
    expect(v.groups.find((x) => x.principal === "manager_g")!.skipsUseChecks).toBe("MANAGE on the table");
  });
});

describe("live check for groups", () => {
  // g_sch holds SELECT and USE SCHEMA but not USE CATALOG in the index. A parent group might.
  it("turns a missing requirement into a definite yes through a parent group", async () => {
    const v = buildObjectView(fixture(), "table", "sales.crm.customers")!;
    const before = v.groups.find((x) => x.principal === "g_sch")!;
    expect(before.requirements[0].status).toBe("no");
    const asked: string[] = [];
    await refineGroupsLive(v, async (type, name, principal) => {
      asked.push(`${type}|${name}|${principal}`);
      return principal === "g_sch" && type === "catalog" ? [{ privilege: "USE CATALOG", holder: "parent_g" }] : [];
    });
    expect(before.requirements[0].status).toBe("yes");
    expect(before.requirements[0].via).toBe("through parent group parent_g (checked live)");
    expect(asked.every((a) => a.endsWith("|g_sch") || a.endsWith("|g_cat") || a.endsWith("|g_tbl"))).toBe(true);
  });
  it("leaves a no as a definite no when the live answer has nothing", async () => {
    const v = buildObjectView(fixture(), "table", "sales.crm.customers")!;
    await refineGroupsLive(v, async () => []);
    const tbl = v.groups.find((x) => x.principal === "g_tbl")!;
    expect(tbl.requirements.some((r) => r.status === "no")).toBe(true);
  });
  it("marks a requirement unconfirmed when the live call fails", async () => {
    const v = buildObjectView(fixture(), "table", "sales.crm.customers")!;
    await refineGroupsLive(v, async () => { throw new Error("boom"); });
    const tbl = v.groups.find((x) => x.principal === "g_tbl")!;
    expect(tbl.requirements.some((r) => r.status === "unconfirmed")).toBe(true);
  });
  it("does not call live for users", async () => {
    const idx = fixture();
    idx.objects.get(objectKey("table", "sales.crm.customers"))!.grants.push(g("someone@example.com", "SELECT"));
    const v = buildObjectView(idx, "table", "sales.crm.customers")!;
    const asked: string[] = [];
    await refineGroupsLive(v, async (t, n, p) => { asked.push(p); return []; });
    expect(asked.includes("someone@example.com")).toBe(false);
  });
  it("counts principals that hold SELECT and how many cannot use it", async () => {
    const v = buildObjectView(fixture(), "table", "sales.crm.customers")!;
    await refineGroupsLive(v, async () => []);
    expect(v.counts.read.cantUse).toBeGreaterThan(0);
    expect(v.counts.read.missing.length).toBeGreaterThan(0);
    expect(v.counts.read.missing.every((m) => m.count > 0)).toBe(true);
  });
});

describe("effective permissions cache", () => {
  it("makes one call for repeated questions inside the window", async () => {
    clearEffectiveCache();
    let calls = 0;
    const f = async () => { calls++; return []; };
    await effectivePrivileges("schema", "a.b", "p", f, 1000);
    await effectivePrivileges("schema", "a.b", "p", f, 2000);
    await effectivePrivileges("schema", "a.b", "p", f, 40_000);
    expect(calls).toBe(2);
  });
});

describe("connections", () => {
  function withConnection(): Index {
    const idx = fixture();
    idx.objects.set(objectKey("connection", "conn_a"), { type: "connection", fullName: "conn_a", owner: "conn_owner", grants: [g("g_use", "USE CONNECTION")] });
    idx.metastoreGrants.push(g("g_meta2", "USE CONNECTION"));
    return idx;
  }
  it("shows the owner and direct grants and no inherited rows", () => {
    const v = buildObjectView(withConnection(), "connection", "conn_a")!;
    expect(v.groups.map((x) => [x.principal, x.source])).toEqual([["conn_owner", "OWNER"], ["g_use", "DIRECT"]]);
    expect(v.catalog).toBeUndefined();
    expect(v.browse).toEqual([]);
    expect(v.counts.inherited).toBe(0);
    expect(v.counts.read.hold).toBe(2);
  });
  it("does not inherit a metastore-level USE CONNECTION", () => {
    const v = buildObjectView(withConnection(), "connection", "conn_a")!;
    expect(v.groups.some((x) => x.principal === "g_meta2")).toBe(false);
  });
  it("has no USE CATALOG or USE SCHEMA requirements", () => {
    const v = buildObjectView(withConnection(), "connection", "conn_a")!;
    expect(v.groups.every((x) => x.requirements.length === 0)).toBe(true);
  });
});

describe("connection responses carry no configuration", () => {
  const FORBIDDEN = ["connection_options", "connectionOptions", "options", "url", "host", "port", "base_path", "bearer_token", "credential", "credentialType", "credential_type"];
  function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out); }
    return out;
  }
  it("indexes only name, type, owner and grants", () => {
    const idx = fixture();
    idx.objects.set(objectKey("connection", "conn_a"), { type: "connection", fullName: "conn_a", owner: "o", grants: [] });
    const o = idx.objects.get(objectKey("connection", "conn_a"))!;
    expect(Object.keys(o).sort()).toEqual(["fullName", "grants", "owner", "type"]);
  });
  it("the view built for a connection has none of the configuration fields", () => {
    const idx = fixture();
    idx.objects.set(objectKey("connection", "conn_a"), { type: "connection", fullName: "conn_a", owner: "o", grants: [g("g_use", "USE CONNECTION")] });
    const keys = keysDeep(JSON.parse(JSON.stringify(buildObjectView(idx, "connection", "conn_a"))));
    for (const f of FORBIDDEN) expect(keys.has(f)).toBe(false);
  });
});

describe("direct count", () => {
  it("does not count the owner as granted on the object itself", () => {
    const i = fixture();
    i.objects.get(objectKey("table", "sales.crm.customers"))!.grants.push(g("tbl_owner", "SELECT"));
    const v = buildObjectView(i, "table", "sales.crm.customers")!;
    expect(v.counts.direct).toBe(1); // g_tbl only
  });
});
