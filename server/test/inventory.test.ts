import { describe, expect, it } from "vitest";
import { parseWorkspaceLabels } from "../src/config.js";
import { buildInventory } from "../src/index/inventory.js";
import { liveTargets, principalAccess, searchPrincipals } from "../src/index/principals.js";
import { objectKey, type Grant, type Index, type IndexedObject } from "../src/index/types.js";

const g = (grantee: string, privilege: string): Grant => ({ grantee, privilege, grantor: "x", grantable: false });

function fixture(): Index {
  const objects = new Map<string, IndexedObject>();
  const put = (o: IndexedObject) => objects.set(objectKey(o.type, o.fullName), o);
  put({ type: "catalog", fullName: "sales", owner: "team_a", grants: [g("grp_read", "USE CATALOG"), g("grp_read", "SELECT")] });
  put({ type: "schema", fullName: "sales.crm", parent: "sales", owner: "team_a", grants: [g("grp_read", "USE SCHEMA")] });
  put({ type: "table", fullName: "sales.crm.customers", parent: "sales.crm", owner: "team_b", grants: [g("sp-1111-2222-3333-4444-555555555555", "MODIFY")] });
  put({ type: "view", fullName: "sales.crm.v", parent: "sales.crm", owner: "team_a", grants: [] });
  put({ type: "secret", fullName: "sales.crm.k", parent: "sales.crm", owner: "team_a", grants: [g("grp_read", "MANAGE")] });
  put({ type: "catalog", fullName: "hr", owner: "people", grants: [] });
  put({ type: "schema", fullName: "hr.core", parent: "hr", owner: "people", grants: [] });
  put({ type: "catalog", fullName: "scratch", owner: "team_a", grants: [] });
  put({ type: "catalog", fullName: "__internal", owner: "sys", grants: [] });
  put({ type: "connection", fullName: "conn", owner: "team_a", grants: [g("grp_read", "USE CONNECTION")] });
  return {
    builtAt: "2026-01-01T00:00:00Z", durationMs: 0, objects,
    catalogs: new Map([
      ["sales", { name: "sales", owner: "team_a", isolationMode: "ISOLATED", bindings: [{ workspaceId: 11, bindingType: "BINDING_TYPE_READ_WRITE" }, { workspaceId: 22, bindingType: "BINDING_TYPE_READ_ONLY" }] }],
      ["hr", { name: "hr", owner: "people", isolationMode: "ISOLATED", bindings: [{ workspaceId: 11 }] }],
      ["scratch", { name: "scratch", owner: "team_a", isolationMode: "OPEN" }],
      ["__internal", { name: "__internal", owner: "sys", catalogType: "INTERNAL_CATALOG" }],
    ]) as never,
    metastoreGrants: [g("grp_read", "CREATE CATALOG")], timings: [], perCatalog: [], queries: 0, warnings: [], hiddenInternalTables: 0,
  };
}

describe("parseWorkspaceLabels", () => {
  it("reads id=label pairs and ignores bad entries", () => {
    const m = parseWorkspaceLabels("11=prod-us, 22 = analytics ,bad,=nolabel,33=");
    expect([...m]).toEqual([["11", "prod-us"], ["22", "analytics"]]);
  });
  it("is empty when unset or set to none", () => {
    expect(parseWorkspaceLabels(undefined).size).toBe(0);
    expect(parseWorkspaceLabels("none").size).toBe(0);
  });
});

describe("buildInventory", () => {
  it("counts per catalog and hides internal catalogs by default", () => {
    const inv = buildInventory(fixture(), {});
    expect(inv.rows.map((r) => r.name)).toEqual(["hr", "sales", "scratch"]);
    expect(inv.hiddenInternal).toBe(1);
    const sales = inv.rows.find((r) => r.name === "sales")!;
    expect([sales.schemas, sales.tables, sales.secrets]).toEqual([1, 2, 1]);
    expect(sales.grants).toBe(5);
    expect(sales.principals).toBe(2);
    expect(inv.outside.connections).toBe(1);
    expect(inv.totals).toMatchObject({ catalogs: 3, schemas: 2, tablesAndViews: 2, secrets: 1 });
  });
  it("shows reachable workspaces, with labels and binding types, and 'all' for open catalogs", () => {
    const inv = buildInventory(fixture(), {}, new Map([["11", "prod-us"]]), "11");
    const sales = inv.rows.find((r) => r.name === "sales")!.reachable;
    expect(sales).toEqual({ kind: "bound", workspaces: [
      { id: "11", label: "prod-us", bindingType: "READ_WRITE", current: true },
      { id: "22", label: "22", bindingType: "READ_ONLY", current: false },
    ] });
    expect(inv.rows.find((r) => r.name === "scratch")!.reachable).toEqual({ kind: "all" });
  });
  it("filters by workspace: open catalogs always match, isolated ones only when bound", () => {
    const names = (w: string) => buildInventory(fixture(), { workspace: w }).rows.map((r) => r.name);
    expect(names("22")).toEqual(["sales", "scratch"]);
    expect(names("11")).toEqual(["hr", "sales", "scratch"]);
    expect(names("99")).toEqual(["scratch"]);
  });
  it("filters by owner across any object and reports matching counts", () => {
    const inv = buildInventory(fixture(), { owner: "team_b" });
    expect(inv.rows.map((r) => [r.name, r.matching])).toEqual([["sales", 1]]);
  });
  it("filters by object type and hides catalogs with none", () => {
    const inv = buildInventory(fixture(), { type: "secret" });
    expect(inv.rows.map((r) => [r.name, r.matching])).toEqual([["sales", 1]]);
    expect(buildInventory(fixture(), { type: "view" }).rows.map((r) => r.name)).toEqual(["sales"]);
  });
  it("marks isolated catalogs with no binding information as unknown", () => {
    const idx = fixture();
    delete (idx.catalogs.get("hr") as { bindings?: unknown }).bindings;
    expect(buildInventory(idx, {}).rows.find((r) => r.name === "hr")!.reachable).toEqual({ kind: "unknown" });
  });
});

describe("searchPrincipals", () => {
  it("lists only principals that hold a grant or own an object, groups first, users last", () => {
    const idx = fixture();
    idx.objects.set(objectKey("table", "hr.core.t"), { type: "table", fullName: "hr.core.t", parent: "hr.core", owner: "ann@example.com", grants: [] });
    const r = searchPrincipals(idx, "a");
    expect(r.map((m) => m.kind)).toEqual([...r.map((m) => m.kind)].sort((a, b) => ["group", "service principal", "user"].indexOf(a) - ["group", "service principal", "user"].indexOf(b)));
    expect(r.find((m) => m.name === "ann@example.com")?.kind).toBe("user");
    expect(searchPrincipals(idx, "nobody-here")).toEqual([]);
    expect(searchPrincipals(idx, "  ")).toEqual([]);
  });
});

describe("principalAccess", () => {
  it("returns one row per object with where each grant comes from", () => {
    const r = principalAccess(fixture(), "grp_read");
    const row = (n: string) => r.rows.find((x) => x.fullName === n)!;
    expect(row("sales").through).toEqual([{ source: "DIRECT", from: "sales" }]);
    expect(row("sales.crm.customers").through.map((t) => t.source)).toEqual(["CATALOG"]); // USE SCHEMA does not apply to a table
    expect(row("sales.crm.customers").privileges).toContain("SELECT");
    expect(row("conn").through).toEqual([{ source: "DIRECT", from: "conn" }]);
    expect(r.counts.tables).toBe(2);
    expect(r.counts.secrets).toBe(1);
  });
  it("lists objects the principal only owns in a separate list, after the grants", () => {
    const r = principalAccess(fixture(), "team_b");
    expect(r.rows).toHaveLength(0);
    expect(r.ownedTotal).toBe(1);
    expect(r.owned[0]).toMatchObject({ fullName: "sales.crm.customers", privileges: [], owner: true, through: [{ source: "OWNER" }] });
  });
  it("an object that is owned and also granted stays with the grants", () => {
    const i = fixture();
    const o = [...i.objects.values()].find((x) => x.fullName === "sales.crm.customers")!;
    o.grants.push({ grantee: "team_b", privilege: "SELECT", grantor: "x", grantable: false });
    const r = principalAccess(i, "team_b");
    expect(r.rows[0]).toMatchObject({ fullName: "sales.crm.customers", owner: true });
    expect(r.rows[0].privileges).toContain("SELECT");
    expect(r.ownedTotal).toBe(0);
  });
  it("filters by tab and pages", () => {
    const r = principalAccess(fixture(), "grp_read", "tables", 0, 1);
    expect(r.total).toBe(2);
    expect(r.rows).toHaveLength(1);
  });
});

describe("liveTargets", () => {
  it("levels covers catalogs, schemas and outside objects, 'all' adds the rest, internal catalogs are skipped", () => {
    const idx = fixture();
    const levels = liveTargets(idx, "levels").map((t) => t.fullName).sort();
    expect(levels).toEqual(["conn", "hr", "hr.core", "sales", "sales.crm", "scratch"]);
    const all = liveTargets(idx, "all").map((t) => t.type);
    expect(all).toContain("secret");
    expect(all.filter((t) => t === "table")).toHaveLength(2); // the view is asked about as a table
    expect(liveTargets(idx, "all").some((t) => t.fullName.startsWith("__internal"))).toBe(false);
  });
});
