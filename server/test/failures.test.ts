import { describe, expect, it } from "vitest";
import { buildIndex, indexSecrets } from "../src/index/build.js";
import { buildInventory } from "../src/index/inventory.js";
import { runLiveCheck } from "../src/index/principals.js";
import { buildObjectView, refineGroupsLive } from "../src/index/view.js";
import { verifyAll } from "../src/index/verifyAll.js";
import { failureReason } from "../src/databricks/failure.js";
import { call, inScope, resetScope, scopeStats } from "../src/databricks/limiter.js";
import { objectKey, type Grant, type Index, type IndexedObject } from "../src/index/types.js";

// Errors shaped like the SDK's: the HTTP status sits under httpErr, the message may be empty.
const http = (statusCode: number, message = "") => Object.assign(new Error(message), { httpErr: { statusCode } });
const INJECT: [string, Error][] = [["429", http(429)], ["500", http(500, "boom")], ["403", http(403)]];

const g = (grantee: string, privilege: string): Grant => ({ grantee, privilege, grantor: "x", grantable: false });

function fixture(): Index {
  const objects = new Map<string, IndexedObject>();
  const put = (o: IndexedObject) => objects.set(objectKey(o.type, o.fullName), o);
  put({ type: "catalog", fullName: "sales", owner: "o", grants: [g("g_cat", "USE CATALOG")] });
  put({ type: "schema", fullName: "sales.crm", parent: "sales", owner: "o", grants: [g("g_sch", "USE SCHEMA"), g("g_sch", "SELECT")] });
  put({ type: "table", fullName: "sales.crm.t", parent: "sales.crm", owner: "o", grants: [] });
  put({ type: "secret", fullName: "sales.crm.k", parent: "sales.crm", owner: "o", grants: [] });
  return {
    builtAt: "x", durationMs: 0, objects, metastoreGrants: [], timings: [], perCatalog: [], queries: 0, warnings: [], hiddenInternalTables: 0,
    catalogs: new Map([["sales", { name: "sales", isolationMode: "OPEN" }]]),
    secretStatus: { schemas: 0, listFailed: 0, grantsFailed: 0, reasons: {} }, outsideFailed: [],
  };
}

describe.each(INJECT)("a failed call (HTTP %s) is never reported as an answer", (_label, err) => {
  it("Why panel: the requirement is 'unconfirmed', not a tick or a cross", async () => {
    const view = buildObjectView(fixture(), "table", "sales.crm.t")!;
    const before = view.groups.flatMap((x) => x.requirements).filter((r) => r.status === "no");
    expect(before.length).toBeGreaterThan(0); // g_sch lacks USE CATALOG in the index, so a live check is asked for
    await refineGroupsLive(view, async () => { throw err; });
    for (const grp of view.groups.filter((x) => x.kind === "group")) {
      for (const r of grp.requirements) expect(["yes", "unconfirmed"]).toContain(r.status); // never a live "no"
    }
    const refined = view.groups.flatMap((x) => x.requirements).filter((r) => r.via?.startsWith("not confirmed"));
    expect(refined.length).toBe(before.length);
    expect(view.counts.read.unconfirmed).toBeGreaterThan(0);
  });

  it("principal live check: status is 'not confirmed' and 'none' is never claimed", async () => {
    const r = await runLiveCheck(fixture(), "g_cat", "levels", async () => { throw err; });
    expect(r.status).toBe("not confirmed");
    expect(r.failed).toBe(r.checked);
    expect(r.found).toEqual([]);
    expect(r.summary).toMatch(/^Not confirmed/);
    expect(r.summary).not.toMatch(/No grants through parent groups were found\.$/);
    expect(r.summary).toContain('not shown as "none"');
  });

  it("principal live check: a partial failure is 'partly confirmed'", async () => {
    let n = 0;
    const r = await runLiveCheck(fixture(), "g_cat", "levels", async (_t, name) => {
      if (n++ % 2 === 0) throw err;
      return name === "sales.crm" ? [{ privilege: "SELECT", holder: "parent_group" }] : [];
    });
    expect(r.status).toBe("partly confirmed");
    expect(r.failed).toBeGreaterThan(0);
    expect(r.summary).toMatch(/^Partly confirmed/);
  });

  it("secrets verify: counted as unconfirmed, neither matched nor mismatched", async () => {
    const idx = fixture();
    idx.objects.get(objectKey("schema", "sales.crm"))!.grants.push(g("g_mgr", "MANAGE"));
    const r = await verifyAll(idx, async () => ({ rows: [] }), undefined, async () => { throw err; });
    expect(r.objectsChecked.secret).toEqual({ objects: 1, matched: 0, mismatched: 0, unconfirmed: 1 });
    expect(r.mismatchedObjects.some((m) => m.type === "secret")).toBe(false);
  });

  it("verify of objects under the metastore: an unreadable view is unconfirmed, not a match", async () => {
    const idx = fixture();
    idx.objects.set(objectKey("connection", "conn"), { type: "connection", fullName: "conn", owner: "o", grants: [] });
    const r = await verifyAll(idx, async (q) => { if (q.includes("connection_privileges")) throw err; return { rows: [] }; });
    expect(r.objectsChecked.connection).toEqual({ objects: 1, matched: 0, mismatched: 0, unconfirmed: 1 });
  });

  it("verify of catalog contents: a failed query fails the whole check, so no tick is shown", async () => {
    await expect(verifyAll(fixture(), async () => { throw err; })).rejects.toBe(err);
  });

  it("index build: a failed catalog read marks the catalog, and the inventory says not confirmed", async () => {
    const deps = {
      sql: async (q: string) => { if (q.includes("information_schema.schemata")) throw err; return { columns: [], rows: [] }; },
      listCatalogs: async () => [{ name: "c" }], getBindings: async () => [], warn: () => {},
    };
    const idx = await buildIndex(deps as never);
    expect(idx.catalogs.get("c")!.failed).toBe(true);
    const inv = buildInventory(idx, {});
    expect(inv.rows[0].failed).toBe(true);
    expect(inv.notConfirmed.catalogs).toBe(1);
  });

  it("index build: a failed external locations read is recorded, not shown as an empty list", async () => {
    const deps = {
      sql: async (q: string) => { if (q.includes("information_schema.external_locations")) throw err; return { columns: [], rows: [] }; },
      listCatalogs: async () => [], getBindings: async () => [], warn: () => {},
    };
    const idx = await buildIndex(deps as never);
    expect(idx.outsideFailed).toEqual(["external_location"]);
    expect(buildInventory(idx, {}).notConfirmed.outsideTypes).toEqual(["external_location"]);
  });

  it("secrets: a failed list is counted, so a schema is not shown as having no secrets", async () => {
    const idx = fixture();
    const n = await indexSecrets(idx, { listSecrets: async () => { throw err; }, directGrants: async () => [] });
    expect(n).toBe(0);
    expect(idx.secretStatus).toMatchObject({ schemas: 1, listFailed: 1, grantsFailed: 0 });
    expect(buildInventory(idx, {}).notConfirmed.secretSchemas).toBe(1);
  });

  it("secrets: a failed grants read marks the secret, and its view says not confirmed", async () => {
    const idx = fixture();
    idx.objects.delete(objectKey("secret", "sales.crm.k")); // start without the fixture secret
    const n = await indexSecrets(idx, { listSecrets: async () => [{ name: "k2", owner: "o" }], directGrants: async () => { throw err; } });
    expect(n).toBe(1);
    expect(idx.secretStatus.grantsFailed).toBe(1);
    const o = idx.objects.get(objectKey("secret", "sales.crm.k2"))!;
    expect(o.grantsUnconfirmed).toBe(true);
    expect(buildObjectView(idx, "secret", "sales.crm.k2")!.grantsUnconfirmed).toBe(true);
    expect(buildInventory(idx, {}).notConfirmed.secretGrants).toBe(1);
  });
});

describe("failure wording", () => {
  it("says what each status means", () => {
    expect(failureReason(http(403))).toBe("the app's service principal cannot read this object's metadata");
    expect(failureReason(http(429))).toMatch(/rate limited/);
    expect(failureReason(http(500, "boom"))).toBe("HTTP 500 boom");
    expect(failureReason(new Error("network down"))).toBe("network down");
  });
});

describe("call counters", () => {
  it("count each call once per scope, with retries and failures", async () => {
    resetScope("live"); resetScope("index");
    let tries = 0;
    await inScope("live", () => call(async () => { if (tries++ === 0) throw http(429); return 1; })); // one retry, then success
    await expect(inScope("live", () => call(async () => { throw http(500); }))).rejects.toBeDefined(); // not retried, failed
    await inScope("index", () => call(async () => 1));
    expect(scopeStats.live).toEqual({ calls: 2, retries: 1, failed: 1 });
    expect(scopeStats.index).toEqual({ calls: 1, retries: 0, failed: 0 });
  });
});

describe("secrets in catalogs that cannot hold them", () => {
  it("does not ask shared, foreign or system catalogs", async () => {
    const idx = fixture();
    idx.catalogs.set("sales", { name: "sales", catalogType: "DELTASHARING_CATALOG" } as never);
    const asked: string[] = [];
    await indexSecrets(idx, { listSecrets: async (c) => { asked.push(c); return []; }, directGrants: async () => [] });
    expect(asked).toEqual([]);
    expect(idx.secretStatus.listFailed).toBe(0);
  });
  it("treats 'not supported' (HTTP 400) as an answer, not a failure", async () => {
    const idx = fixture();
    await indexSecrets(idx, { listSecrets: async () => { throw http(400, "ListSecretsRequest is not supported in Delta Sharing Catalogs."); }, directGrants: async () => [] });
    expect(idx.secretStatus.listFailed).toBe(0);
  });
});

describe("Delta Sharing catalogs", () => {
  const sys = () => {
    const i = fixture();
    i.catalogs.set("samples", { name: "samples", catalogType: "SYSTEM_CATALOG" } as never);
    i.objects.set(objectKey("catalog", "samples"), { type: "catalog", fullName: "samples", owner: "o", grants: [] });
    i.objects.set(objectKey("schema", "samples.nyc"), { type: "schema", fullName: "samples.nyc", parent: "samples", owner: "o", grants: [] });
    return i;
  };
  it("are not live-checked, and the summary says so (samples by name; system is still checked)", async () => {
    const asked: string[] = [];
    const r = await runLiveCheck(sys(), "g", "all", async (_t, n) => { asked.push(n); return []; });
    expect(asked.some((n) => n.startsWith("samples"))).toBe(false);
    expect(r.skippedSharing).toBe(2);
    expect(r.summary).toContain("Delta Sharing catalog: live checks not available (2 securables not checked).");
  });
  it("the system catalog is still live-checked", async () => {
    const i = sys();
    i.catalogs.set("system", { name: "system", catalogType: "SYSTEM_CATALOG" } as never);
    i.objects.set(objectKey("catalog", "system"), { type: "catalog", fullName: "system", owner: "o", grants: [] });
    const asked: string[] = [];
    await runLiveCheck(i, "g", "levels", async (_t, n) => { asked.push(n); return []; });
    expect(asked).toContain("system");
  });
  it("the Why panel shows 'unconfirmed' with the label, and makes no call", async () => {
    const i = sys();
    i.objects.set(objectKey("table", "samples.nyc.t"), { type: "table", fullName: "samples.nyc.t", parent: "samples.nyc", owner: "o", grants: [g("grp", "SELECT")] });
    const view = buildObjectView(i, "table", "samples.nyc.t")!;
    let calls = 0;
    await refineGroupsLive(view, async () => { calls++; return []; }, "Delta Sharing catalog: live checks not available");
    expect(calls).toBe(0);
    const all = view.groups.flatMap((x) => x.requirements);
    expect(all.some((r) => r.status === "no")).toBe(false);
    expect(all.some((r) => r.via === "Delta Sharing catalog: live checks not available")).toBe(true);
  });
});
