import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { assertReadOnlySql } from "../src/databricks/sql.js";

describe("assertReadOnlySql", () => {
  it("accepts a SELECT on information_schema", () => {
    expect(() => assertReadOnlySql("SELECT * FROM system.information_schema.table_privileges")).not.toThrow();
  });
  it.each([
    "DROP TABLE x",
    "GRANT SELECT ON TABLE a.b.c TO `u`",
    "SELECT 1; DROP TABLE x",
    "SELECT * FROM main.default.t",
    "INSERT INTO t VALUES (1)",
    "SELECT * FROM system.information_schema.tables WHERE x = 1; SELECT 2",
  ])("rejects %s", (sql) => {
    expect(() => assertReadOnlySql(sql)).toThrow();
  });
});

describe("source has no Databricks write calls", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = path.join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
    });
  it("never calls a write method or the grants update", () => {
    const src = walk(path.resolve(__dirname, "../src")).map((p) => readFileSync(p, "utf8")).join("\n");
    expect(src).not.toMatch(/updatePermissions|\.update\w*\(|\.create\w*\(|\.delete\w*\(|method:\s*["'](POST|PATCH|PUT|DELETE)/);
  });
});
