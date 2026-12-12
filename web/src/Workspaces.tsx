import { useEffect, useState } from "react";
import { api, type IndexStatus, type WorkspacesView, type WsCell } from "./api";
import { c, card, mono, th } from "./style";
import { Breaks, Name, Tag } from "./ui";

const CELL: Record<WsCell, string> = { all: "All workspaces", "read-write": "Read-write", "read-only": "Read-only", "not bound": "Not bound", "not confirmed": "Not confirmed" };
const cell = { padding: "10px 12px", fontSize: 13, borderBottom: `1px solid ${c.soft}` } as const;

export function Workspaces({ refreshKey, status }: { refreshKey: string; status: IndexStatus }) {
  const [v, setV] = useState<WorkspacesView>();
  const [error, setError] = useState(false);
  useEffect(() => { setError(false); api.workspaces().then(setV).catch(() => setError(true)); }, [refreshKey]);
  if (error) return <main style={{ flex: 1, padding: 32, color: c.warn }}>Not confirmed: the workspaces view could not be loaded.</main>;
  if (!v) return <main style={{ flex: 1, padding: 32, color: c.muted }}>Loading.</main>;
  const tone = (x: WsCell) => (x === "not confirmed" ? c.warn : x === "not bound" ? c.muted : c.ink);
  const stats = status.databricks ?? {};
  
  return (
    <main style={{ flex: 1, padding: "24px 28px", display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ flex: "1 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <h1 style={{ margin: "0 0 6px", fontSize: 20, fontWeight: 600 }}>Which workspaces can reach what</h1>
          <p style={{ margin: 0, fontSize: 13, color: c.muted, maxWidth: 640 }}>
            An open object is reachable from every workspace on this metastore. An isolated one only from the workspaces it is bound to, whatever its grants say.
          </p>
          <p style={{ margin: "6px 0 0", fontSize: 12, color: c.muted, maxWidth: 640 }}>
            Catalogs isolated to other workspaces appear here only if they are bound to this workspace. A read-only binding is enough.
          </p>
        </div>

        <section aria-label="Catalogs" style={{ ...card, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              <th style={th}>Catalog</th><th style={th}>Mode</th>
              {v.columns.map((col) => <th key={col.id} style={{ ...th, textTransform: "none", letterSpacing: 0 }}>{col.label}{col.current ? " (this workspace)" : ""}</th>)}
            </tr></thead>
            <tbody>
              {v.catalogs.map((r) => (
                <tr key={r.name}>
                  <td style={{ ...cell, fontFamily: mono }}>{r.name}{r.label ? <span style={{ marginLeft: 8 }}><Tag>{r.label}</Tag></span> : null}</td>
                  <td style={cell}>{r.mode}</td>
                  {r.cells.map((x, i) => <td key={i} style={{ ...cell, color: tone(x) }}>{CELL[x]}</td>)}
                </tr>
              ))}
              {v.catalogs.length === 0 && <tr><td style={{ ...cell, color: c.muted }} colSpan={2 + v.columns.length}>No catalogs.</td></tr>}
            </tbody>
          </table>
        </section>

        <section aria-label="External access" style={{ ...card, overflowX: "auto" }}>
          <h2 style={{ margin: 0, padding: "12px 12px 0", fontSize: 14, fontWeight: 600 }}>External access</h2>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={th}>Object</th><th style={th}>Type</th><th style={th}>Mode</th><th style={th}>Bound to</th></tr></thead>
            <tbody>
              {v.outside.map((r) => (
                <tr key={r.type + r.name}>
                  <td style={{ ...cell, fontFamily: mono }}>{r.name}</td>
                  <td style={cell}>{r.type}</td>
                  <td style={{ ...cell, color: r.confirmed ? c.ink : c.warn }}>{r.mode}</td>
                  <td style={{ ...cell, color: r.confirmed ? c.ink : c.warn }}>{r.boundTo}{r.untested ? <span style={{ color: c.muted }}> (untested on a real object)</span> : null}</td>
                </tr>
              ))}
              {v.outside.length === 0 && <tr><td style={{ ...cell, color: c.muted }} colSpan={4}>None found. Only objects the app can see are listed.</td></tr>}
            </tbody>
          </table>
        </section>
      </div>

      <aside aria-label="How this app reads" style={{ ...card, flex: "0 1 320px", padding: 16, display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>How this app reads</h2>
        <div>
          <div style={{ color: c.muted }}>Runs as</div>
          {v.app.runsAs ? <div style={{ fontFamily: mono }}><Name name={v.app.runsAs} /></div> : <div>unknown</div>}
          <div>Service principal, not an admin</div>
        </div>
        <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 12px" }}>
          <dt style={{ color: c.muted }}>READ METADATA on the metastore</dt><dd style={{ margin: 0 }}>{v.app.readMetadata === "granted" ? "Granted" : "Not seen in the index"}</dd>
          <dt style={{ color: c.muted }}>Can change grants</dt><dd style={{ margin: 0 }}>No</dd>
          <dt style={{ color: c.muted }}>User lookup</dt><dd style={{ margin: 0 }}>Off</dd>
        </dl>
        <p style={{ margin: 0, color: c.muted, fontSize: 12 }}>
          To turn user lookup on, add the service principal to this workspace's admins group. It then reads group membership, still without changing grants.
        </p>
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Calls to Databricks since the last index</div>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
            <thead><tr><th style={{ ...th, padding: "4px 6px" }}>Part</th><th style={{ ...th, padding: "4px 6px" }}>Calls</th><th style={{ ...th, padding: "4px 6px" }}>Retries</th><th style={{ ...th, padding: "4px 6px" }}>Failed</th></tr></thead>
            <tbody>
              {(["index", "secrets", "verify", "live"] as const).map((k) => (
                <tr key={k}><td style={{ padding: "3px 6px" }}>{k}</td><td style={{ padding: "3px 6px" }}>{stats[k]?.calls ?? 0}</td><td style={{ padding: "3px 6px" }}>{stats[k]?.retries ?? 0}</td><td style={{ padding: "3px 6px" }}>{stats[k]?.failed ?? 0}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Governance workspace</div>
          <p style={{ margin: "0 0 6px", color: c.muted, fontSize: 12 }}>
            To see an isolated catalog here, bind it to the workspace that runs this app. The app never does this. A catalog owner or metastore admin runs it once, for example:
          </p>
          <div style={{ margin: 0, padding: 8, background: c.paper, border: `1px solid ${c.line}`, borderRadius: 6, fontFamily: mono, fontSize: 11, display: "flex", flexDirection: "column", gap: 4 }}>
            <div><Breaks text="PATCH /api/2.1/unity-catalog/bindings/catalog/<catalog>" /></div>
            <div><Breaks text={'{"add":[{"workspace_id":<workspace-id>,"binding_type":"BINDING_TYPE_READ_ONLY"}]}'} /></div>
          </div>
        </div>
        <p style={{ margin: 0, color: c.muted, fontSize: 12 }}>
          Who can open this app is set in the app's permissions. Everyone who opens it sees every grant, so keep that list short.
        </p>
      </aside>
    </main>
  );
}
