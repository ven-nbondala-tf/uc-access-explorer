import { StatementExecutionClient } from "@databricks/sdk-statementexecution/v1";
import { call } from "./limiter.js";

// The app only reads. A statement must be a single SELECT, and it may only
// read from system.information_schema.
const FORBIDDEN = /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|call|use|set|copy|optimize|vacuum|refresh)\b/i;

export function assertReadOnlySql(sql: string): void {
  const s = sql.trim().replace(/;+\s*$/, "");
  if (!/^select\b/i.test(s)) throw new Error("Only SELECT statements are allowed");
  if (s.includes(";")) throw new Error("Only one statement is allowed");
  if (FORBIDDEN.test(s)) throw new Error("Statement contains a keyword that is not allowed");
  if (!/system\.information_schema\./i.test(s) && !/\bfrom\s+information_schema\./i.test(s)) {
    throw new Error("Statements may only read system.information_schema");
  }
}

// Quotes a value as a SQL string literal. Names come from Unity Catalog, but
// they are checked anyway.
export function sqlString(value: string): string {
  if (/[\u0000-\u001f]/.test(value)) throw new Error("Invalid character in a name");
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "''") + "'";
}

export interface SqlResult {
  columns: string[];
  rows: unknown[][];
  ms: number;
}

let client: StatementExecutionClient | undefined;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runSelect(warehouseId: string, sql: string): Promise<SqlResult> {
  assertReadOnlySql(sql);
  client ??= new StatementExecutionClient({});
  const c = client;
  const started = Date.now();
  let res = await call(() =>
    c.executeStatement({ statement: sql, warehouseId, waitTimeout: "30s" } as never),
  );
  // The statement may still be running after the wait timeout. Poll for it.
  const deadline = Date.now() + 3 * 60_000;
  while (["PENDING", "RUNNING"].includes(String(res.status?.state)) && Date.now() < deadline) {
    await sleep(1000);
    const id = res.statementId;
    res = await call(() => c.getStatementResult({ statementId: id } as never));
  }
  const state = String(res.status?.state ?? "UNKNOWN");
  if (state !== "SUCCEEDED") {
    const msg = res.status?.error?.message ?? "";
    throw new Error(`Statement ${state}${msg ? ": " + msg : ""}`.slice(0, 300));
  }
  const columns = (res.manifest?.schema?.columns ?? []).map((col) => String(col.name));
  const rows: unknown[][] = [...((res.result?.dataArray ?? []) as unknown[][])];
  // Large results come back in chunks. Read every chunk.
  const chunks = Number(res.manifest?.totalChunkCount ?? 1);
  for (let i = 1; i < chunks; i++) {
    const id = res.statementId;
    const chunk = await call(() => c.getResultData({ statementId: id, chunkIndex: i } as never));
    rows.push(...((chunk.dataArray ?? []) as unknown[][]));
  }
  return { columns, rows, ms: Date.now() - started };
}
