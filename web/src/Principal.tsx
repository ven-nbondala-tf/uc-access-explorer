import { useEffect, useState } from "react";
import { api, type LivePlan, type LiveResult, type ObjectType, type PrincipalAccess, type PrincipalRow } from "./api";
import { PrincipalSearch, KIND_LABEL } from "./PrincipalSearch";
import { btn, btnOn, c, card, mono, th } from "./style";
import { Name, plural } from "./ui";

const TABS: [string, string][] = [
  ["all", "All"], ["catalogs", "Catalogs"], ["schemas", "Schemas"], ["tables", "Tables and views"], ["volumes", "Volumes"], ["functions", "Functions"],
  ["connections", "Connections"], ["external_locations", "External locations"], ["storage_credentials", "Storage credentials"], ["secrets", "Secrets"],
];
const TYPE_NAME: Record<string, string> = {
  catalog: "Catalog", schema: "Schema", table: "Table", view: "View", volume: "Volume", function: "Function", connection: "Connection",
  secret: "Secret", external_location: "External location", storage_credential: "Storage credential",
};

function through(r: PrincipalRow): string {
  return r.through.map((t) => {
    if (t.source === "OWNER") return "Owner";
    if (t.source === "DIRECT") return "Direct grant";
    if (t.source === "SCHEMA") return `Grant on schema ${t.from}`;
    if (t.source === "CATALOG") return `Grant on catalog ${t.from}`;
    return "Grant on the metastore";
  }).join("; ");
}
// Ownership is not a grant: an owned object with no grants reads "All (as owner)". A grant of ALL PRIVILEGES reads as it is.
const privText = (r: PrincipalRow) => (r.privileges.length ? r.privileges.join(", ") : "All (as owner)");

interface Props { incomplete?: boolean; name: string | undefined; onPick: (name: string) => void; onOpenObject: (type: ObjectType, fullName: string) => void }

export function Principal({ name, onPick, onOpenObject, incomplete }: Props) {
  const [tab, setTab] = useState("all");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<PrincipalAccess>();
  const [error, setError] = useState(false);

  useEffect(() => { setTab("all"); setOffset(0); }, [name]);
  useEffect(() => {
    if (!name) return;
    setError(false);
    api.principalAccess(name, tab === "all" ? undefined : tab, offset).then(setData).catch(() => setError(true));
  }, [name, tab, offset]);

  return (
    <main style={{ flex: 1, maxWidth: 1320, width: "100%", boxSizing: "border-box", margin: "0 auto", padding: "28px 32px", display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <PrincipalSearch key={name ?? "none"} initial={name ?? ""} onPick={onPick} emptyHint={!name} autoFocus={!name} />
      </div>
      {name && data && data.name === name && (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 28, fontWeight: 600, letterSpacing: -0.4, overflowWrap: "anywhere" }}><Name name={name} /></h1>
              <span style={{ fontSize: 12, padding: "3px 8px", border: `1px solid ${c.border}`, borderRadius: 4, color: c.muted }}>{KIND_LABEL[data.kind]}</span>
            </div>
            <div style={{ fontSize: 13, color: "#3E444C" }}>
              {data.kind === "user"
                ? "Direct grants only. Grants through this user's groups need user lookup mode."
                : "Grants made to this principal. Grants it receives through parent groups are added by the live check below."}
              {" "}Owns {data.owns} {data.owns === 1 ? "object" : "objects"}. Index built {new Date(data.indexedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
            </div>
          </div>

          {incomplete && <div role="status" style={{ fontSize: 13, color: c.warn }}>Not confirmed: part of the index could not be read, so this list may be incomplete.</div>}
          {data.kind !== "user" && <LiveCheck name={name} onOpenObject={onOpenObject} />}

          <div role="tablist" aria-label="Object types" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {TABS.filter(([k]) => k === "all" || (data.counts[k] ?? 0) > 0).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} style={tab === k ? btnOn : btn} onClick={() => { setTab(k); setOffset(0); }}>{label} {data.counts[k] ?? 0}</button>
            ))}
          </div>

          <section style={{ ...card, overflowX: "auto" }}>
            <ObjectTable rows={data.rows} onOpenObject={onOpenObject} empty="Nothing in the index is granted to this principal." />
            <div style={{ padding: "12px 18px", borderTop: `1px solid ${c.soft}`, fontSize: 12, color: c.muted, display: "flex", gap: 12, alignItems: "center" }}>
              <span>Showing {data.total === 0 ? 0 : data.offset + 1} to {data.offset + data.rows.length} of {data.total}. Open an object to see the full path.</span>
              <span style={{ flex: 1 }} />
              <button style={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous</button>
              <button style={btn} disabled={offset + 100 >= data.total} onClick={() => setOffset(offset + 100)}>Next</button>
            </div>
          </section>
          {data.ownedTotal > 0 && (
            <details style={{ ...card, overflowX: "auto" }}>
              <summary style={{ cursor: "pointer", padding: "12px 18px", fontWeight: 600, fontSize: 14 }}>Owns {plural(data.ownedTotal, "object")}</summary>
              <ObjectTable rows={data.owned} onOpenObject={onOpenObject} empty="" />
              {data.ownedTotal > data.owned.length && <div style={{ padding: "12px 18px", borderTop: `1px solid ${c.soft}`, fontSize: 12, color: c.muted }}>Showing the first {data.owned.length} of {data.ownedTotal}.</div>}
            </details>
          )}
        </>
      )}
      {name && error && <div style={{ color: c.warn }}>The access list could not be loaded.</div>}
    </main>
  );
}

function ObjectTable({ rows, onOpenObject, empty }: { rows: PrincipalRow[]; onOpenObject: (type: ObjectType, fullName: string) => void; empty: string }) {
  return (
    <table style={{ width: "100%", fontSize: 13, borderCollapse: "separate", borderSpacing: 0 }}>
      <thead><tr>
        <th scope="col" style={{ ...th, padding: "10px 18px" }}>Object</th><th scope="col" style={th}>Type</th><th scope="col" style={th}>Privileges</th><th scope="col" style={th}>Through</th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.type}:${r.fullName}`} onClick={() => onOpenObject(r.type, r.fullName)} style={{ cursor: "pointer" }} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onOpenObject(r.type, r.fullName); }}>
            <th scope="row" style={{ ...cell, padding: "12px 18px", fontFamily: mono, fontWeight: 400, overflowWrap: "anywhere" }}>{r.fullName}</th>
            <td style={cell}>{TYPE_NAME[r.type]}</td>
            <td style={{ ...cell, fontFamily: mono, fontSize: 12 }}>{privText(r)}</td>
            <td style={cell}>{through(r)}</td>
          </tr>
        ))}
        {rows.length === 0 && empty && <tr><td colSpan={4} style={{ padding: 18, color: c.muted }}>{empty}</td></tr>}
      </tbody>
    </table>
  );
}

const cell: React.CSSProperties = { padding: 12, borderBottom: `1px solid ${c.soft}`, verticalAlign: "top", textAlign: "left" };

// Asks Unity Catalog which grants this principal also gets through its parent groups. It is a read, but
// it makes one call per securable, so the count is shown and the user starts it.
function LiveCheck({ name, onOpenObject }: { name: string; onOpenObject: (t: ObjectType, n: string) => void }) {
  const [scope, setScope] = useState<"levels" | "all">("levels");
  const [plan, setPlan] = useState<LivePlan>();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<LiveResult>();
  const [error, setError] = useState(false);

  useEffect(() => { setResult(undefined); }, [name, scope]);
  useEffect(() => { setPlan(undefined); api.livePlan(name, scope).then(setPlan).catch(() => {}); }, [name, scope]);

  const run = () => {
    setRunning(true); setError(false); setResult(undefined);
    api.live(name, scope).then(setResult).catch(() => setError(true)).finally(() => setRunning(false));
  };
  const calls = plan?.calls ?? 0;
  const made = plan?.truncated ? plan.cap : calls;

  return (
    <section aria-label="Parent group check" style={{ ...card, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <strong style={{ fontWeight: 600 }}>Grants through parent groups</strong>
        <select aria-label="Scope of the live check" value={scope} onChange={(e) => setScope(e.target.value as "levels" | "all")} style={{ height: 34, padding: "0 10px", border: `1px solid ${c.border}`, borderRadius: 6, background: "#fff", font: "inherit" }}>
          <option value="levels">Catalogs, schemas and external access</option>
          <option value="all">Everything, including tables, volumes, functions and secrets</option>
        </select>
        <button style={btn} onClick={run} disabled={running || !plan?.allowed}>{running ? "Checking" : `Check live${plan?.allowed ? ` (${made} calls)` : ""}`}</button>
        <span style={{ fontSize: 12, color: c.muted }}>Read-only. Three calls run at a time{plan?.truncated ? `, capped at ${plan.cap}` : ""}.</span>
      </div>
      {error && <div style={{ color: c.warn, fontSize: 13 }}>The live check could not run.</div>}
      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div role="status" style={{ fontSize: 13, color: result.status === "confirmed" ? c.ink : c.warn }}>{result.summary} <span style={{ color: c.muted }}>({(result.ms / 1000).toFixed(1)} s)</span></div>
          {result.found.length > 0 && (
            <table style={{ width: "100%", fontSize: 13, borderCollapse: "separate", borderSpacing: 0 }}>
              <thead><tr><th scope="col" style={th}>Object</th><th scope="col" style={th}>Type</th><th scope="col" style={th}>Privileges</th><th scope="col" style={th}>Through</th></tr></thead>
              <tbody>
                {result.found.flatMap((f) => f.parents.map((p) => (
                  <tr key={`${f.type}:${f.fullName}:${p.holder}`} onClick={() => onOpenObject(f.type as ObjectType, f.fullName)} style={{ cursor: "pointer" }}>
                    <th scope="row" style={{ ...cell, fontFamily: mono, fontWeight: 400, overflowWrap: "anywhere" }}>{f.fullName}</th>
                    <td style={cell}>{TYPE_NAME[f.type] ?? f.type}</td>
                    <td style={{ ...cell, fontFamily: mono, fontSize: 12 }}>{p.privileges.join(", ")}</td>
                    <td style={cell}>Group <span style={{ fontFamily: mono, fontSize: 12 }}>{p.holder}</span> (checked live)</td>
                  </tr>
                )))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
