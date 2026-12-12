import { describe, expect, it } from "vitest";
import { buildWorkspaces } from "../src/index/workspaces.js";
import { buildIndex } from "../src/index/build.js";
import { objectKey, type Index } from "../src/index/types.js";

function idx(): Index {
  const objects = new Map();
  objects.set(objectKey("external_location", "loc_ok"), { type: "external_location", fullName: "loc_ok", owner: "o", grants: [], bindings: [{ workspaceId: 2, bindingType: "BINDING_TYPE_READ_ONLY" }] });
  objects.set(objectKey("storage_credential", "cred_bad"), { type: "storage_credential", fullName: "cred_bad", owner: "o", grants: [], bindingsFailed: true });
  objects.set(objectKey("connection", "conn"), { type: "connection", fullName: "conn", owner: "o", grants: [] });
  return {
    builtAt: "x", durationMs: 0, objects, timings: [], perCatalog: [], queries: 0, warnings: [], hiddenInternalTables: 0,
    metastoreGrants: [{ grantee: "app-id", privilege: "READ_METADATA", grantor: "", grantable: false }],
    catalogs: new Map([
      ["open_c", { name: "open_c", isolationMode: "OPEN" }],
      ["iso_c", { name: "iso_c", isolationMode: "ISOLATED", bindings: [{ workspaceId: 1, bindingType: "BINDING_TYPE_READ_WRITE" }] }],
      ["unk_c", { name: "unk_c", isolationMode: "ISOLATED" }],
    ]),
    secretStatus: { schemas: 0, listFailed: 0, grantsFailed: 0, reasons: {} }, outsideFailed: [],
  } as Index;
}

describe("buildWorkspaces", () => {
  const v = buildWorkspaces(idx(), new Map([["1", "dev"]]), "1", "app-id");
  it("one column per workspace seen, labelled, with this workspace marked", () => {
    expect(v.columns).toEqual([{ id: "1", label: "dev", current: true }, { id: "2", label: "2", current: false }]);
  });
  it("open is for all, bound shows the binding, unbound is 'not bound', unreadable is 'not confirmed'", () => {
    const by = Object.fromEntries(v.catalogs.map((c) => [c.name, c.cells]));
    expect(by.open_c).toEqual(["all", "all"]);
    expect(by.iso_c).toEqual(["read-write", "not bound"]);
    expect(by.unk_c).toEqual(["not confirmed", "not confirmed"]);
  });
  it("outside objects: bindings read, failures not confirmed, connections unsupported", () => {
    const by = Object.fromEntries(v.outside.map((o) => [o.name, o]));
    expect(by.loc_ok.boundTo).toBe("2 (read-only)");
    expect(by.cred_bad).toMatchObject({ confirmed: false, mode: "Not confirmed" });
    expect(by.conn.boundTo).toBe("Workspace binding not supported");
  });
  it("reads READ METADATA from the index", () => {
    expect(v.app.readMetadata).toBe("granted");
    expect(buildWorkspaces(idx(), new Map(), "1", "someone-else").app.readMetadata).toBe("not seen");
  });
});

describe("index build: bindings of external locations", () => {
  it("a failed read marks the object, never an empty binding list", async () => {
    const e = Object.assign(new Error("x"), { httpErr: { statusCode: 500 } });
    const deps = {
      sql: async (q: string) => q.includes("external_locations") ? { columns: ["external_location_name", "external_location_owner", "external_location_privileges"], rows: [] } : { columns: [], rows: [] },
      listCatalogs: async () => [], getBindings: async () => { throw e; }, warn: () => {},
    };
    const i = await buildIndex(deps as never);
    expect([...i.objects.values()].filter((o) => o.bindings === undefined && !o.bindingsFailed && o.type === "external_location")).toEqual([]);
  });
});

describe("external location isolation mode", () => {
  const deps = (iso: () => Promise<"ISOLATED" | "OPEN" | undefined>) => ({
    sql: async (q: string) => q.includes("external_locations")
      ? { columns: ["external_location_name", "external_location_owner", "external_location_privileges"], rows: [["loc", "o", ""]] }
      : { columns: [], rows: [] },
    listCatalogs: async () => [], getBindings: async () => [], getLocationIsolation: iso, warn: () => {},
  });
  const view = async (iso: () => Promise<"ISOLATED" | "OPEN" | undefined>) => {
    const i = await buildIndex(deps(iso) as never);
    return buildWorkspaces(i, new Map(), "1").outside.find((o) => o.name === "loc");
  };
  it("shows Open and Isolated like catalogs", async () => {
    expect(await view(async () => "OPEN")).toMatchObject({ mode: "Open", boundTo: "All workspaces", confirmed: true });
    expect(await view(async () => "ISOLATED")).toMatchObject({ mode: "Isolated" });
  });
  it("a 500 or 429 on the call gives Not confirmed", async () => {
    for (const code of [500, 429]) {
      const r = await view(async () => { throw Object.assign(new Error("x"), { httpErr: { statusCode: code } }); });
      expect(r).toMatchObject({ mode: "Not confirmed", confirmed: false });
    }
  });
  it("an answer with no isolation mode is Not confirmed, never Open", async () => {
    expect(await view(async () => undefined)).toMatchObject({ mode: "Not confirmed", confirmed: false });
  });
});
