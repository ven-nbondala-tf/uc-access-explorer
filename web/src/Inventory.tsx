import { useEffect, useState } from "react";
import { api, type Inventory as Inv, type Reachable } from "./api";
import { PrincipalSearch } from "./PrincipalSearch";
import { c, mono, th, card } from "./style";
import { Name, Tag, plural } from "./ui";

const sel: React.CSSProperties = { height: 42, padding: "0 12px", border: `1px solid ${c.border}`, borderRadius: 8, background: "#fff", font: "inherit", color: c.ink };
const num = (n: number) => n.toLocaleString("en-US");

function reachableText(r: Reachable): string {
  if (r.kind === "all") return "All workspaces on this metastore";
  if (r.kind === "none") return "Not bound to any workspace";
  if (r.kind === "unknown") return "Not confirmed: binding information could not be read";
  return r.workspaces.map((w) => `${w.label}${w.bindingType === "READ_ONLY" ? " (read-only)" : ""}${w.current ? " (this workspace)" : ""}`).join(", ");
}

interface Props { secretsIndexing: boolean; refreshKey: string; onOpenCatalog: (name: string) => void; onPickPrincipal: (name: string) => void }

export function Inventory({ secretsIndexing, refreshKey, onOpenCatalog, onPickPrincipal }: Props) {
  const [f, setF] = useState({ workspace: "", type: "", owner: "" });
  const [internal, setInternal] = useState(false);
  const [inv, setInv] = useState<Inv>();
  const [failed, setFailed] = useState(false);
  // Keep the first answer's filter options so they do not shrink when a filter is applied.
  const [options, setOptions] = useState<Inv["filters"]>();

  useEffect(() => {
    setFailed(false);
    api.inventory({ ...f, internal }).then((d) => { setInv(d); setOptions((o) => o ?? d.filters); }).catch(() => setFailed(true));
  }, [f, internal, refreshKey]);
  useEffect(() => { api.inventory({ internal }).then((d) => setOptions(d.filters)).catch(() => {}); }, [refreshKey, internal]);

  const filtering = Boolean(f.type || f.owner);
  const labelOf = (v: string) => options?.types.find((t) => t.value === v)?.label.toLowerCase() ?? v;
  return (
    <main style={{ flex: 1, maxWidth: 1320, width: "100%", boxSizing: "border-box", margin: "0 auto", padding: "28px 32px", display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 28, fontWeight: 600, letterSpacing: -0.4 }}>Everything in this metastore</h1>
        {inv && (
          <div style={{ fontSize: 13, color: "#3E444C" }}>
            {plural(inv.totals.catalogs, "catalog")} · {plural(inv.totals.schemas, "schema")} · {plural(inv.totals.tablesAndViews, "table and view", "tables and views")} · {secretsIndexing ? "secrets: indexing…" : plural(inv.totals.secrets, "secret")} · index built {new Date(inv.builtAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
        <PrincipalSearch onPick={onPickPrincipal} />
        <Field label="Workspace">
          <select style={sel} value={f.workspace} onChange={(e) => setF({ ...f, workspace: e.target.value })} aria-label="Workspace">
            <option value="">All</option>
            {options?.workspaces.map((w) => <option key={w.id} value={w.id}>{w.label}{w.current ? " (this workspace)" : ""}</option>)}
          </select>
        </Field>
        <Field label="Object type">
          <select style={sel} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="Object type">
            <option value="">All types</option>
            {options?.types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Owner">
          <select style={{ ...sel, maxWidth: 220 }} value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })} aria-label="Owner">
            <option value="">Anyone</option>
            {options?.owners.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </Field>
      </div>

      <section style={{ ...card, overflowX: "auto" }}>
        <table style={{ width: "100%", fontSize: 13, borderCollapse: "separate", borderSpacing: 0 }}>
          <thead>
            <tr>
              <th scope="col" style={{ ...th, padding: "10px 18px" }}>Catalog</th>
              <th scope="col" style={th}>Owner</th>
              <th scope="col" style={th}>Reachable from</th>
              {filtering && <th scope="col" style={{ ...th, textAlign: "right" }}>Matching</th>}
              <th scope="col" style={{ ...th, textAlign: "right" }}>Schemas</th>
              <th scope="col" style={{ ...th, textAlign: "right" }}>Tables and views</th>
              <th scope="col" style={{ ...th, textAlign: "right" }}>Grants</th>
              <th scope="col" style={{ ...th, textAlign: "right", paddingRight: 18 }}>Principals</th>
            </tr>
          </thead>
          <tbody>
            {inv?.rows.map((r) => (
              <tr key={r.name} onClick={() => onOpenCatalog(r.name)} style={{ cursor: "pointer" }} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onOpenCatalog(r.name); }}>
                <th scope="row" style={{ ...cell, padding: "12px 18px", fontFamily: mono, fontWeight: 400, textAlign: "left" }}>
                  {r.name}{r.label && <span style={{ marginLeft: 8 }}><Tag>{r.label}</Tag></span>}
                  {r.notIndexed && <span style={{ marginLeft: 8, fontSize: 11, color: c.muted, fontFamily: "Inter, system-ui, sans-serif" }}>not indexed</span>}
                </th>
                <td style={{ ...cell, maxWidth: 260, overflow: "hidden" }}>{r.owner ? <Name name={r.owner} /> : "unknown"}</td>
                <td style={{ ...cell, ...(r.reachable.kind === "bound" ? { fontFamily: mono, fontSize: 12 } : {}) }}>{reachableText(r.reachable)}</td>
                {filtering && <td style={{ ...cell, textAlign: "right" }}>{num(r.matching ?? 0)}</td>}
                {r.failed
                  ? <td colSpan={4} style={{ ...cell, textAlign: "right", paddingRight: 18, color: c.warn }}>Not confirmed: reading this catalog failed</td>
                  : <>
                      <td style={{ ...cell, textAlign: "right" }}>{num(r.schemas)}</td>
                      <td style={{ ...cell, textAlign: "right" }}>{num(r.tables)}</td>
                      <td style={{ ...cell, textAlign: "right" }}>{num(r.grants)}</td>
                      <td style={{ ...cell, textAlign: "right", paddingRight: 18 }}>{num(r.principals)}</td>
                    </>}
              </tr>
            ))}
            {inv && inv.rows.length === 0 && <tr><td colSpan={8} style={{ padding: 18, color: c.muted }}>No catalog matches these filters.</td></tr>}
          </tbody>
        </table>
        <div style={{ padding: "12px 18px", borderTop: `1px solid ${c.soft}`, fontSize: 12, color: c.muted, display: "flex", flexWrap: "wrap", gap: "6px 24px" }}>
          <span>{failed ? "The inventory could not be loaded." : inv ? `Showing ${inv.shown} of ${plural(inv.total, "catalog")}. Open a catalog to see its schemas and tables.` : "Loading"}{filtering && f.type ? ` Matching counts ${labelOf(f.type)}${f.owner ? " owned by the selected owner" : ""}.` : filtering ? " Matching counts objects owned by the selected owner." : ""}</span>
          {inv && (inv.notConfirmed.secretSchemas > 0 || inv.notConfirmed.secretGrants > 0 || inv.notConfirmed.outsideTypes.length > 0) && (
            <span role="status" style={{ color: c.warn }}>
              Not confirmed: {inv.notConfirmed.secretSchemas > 0 ? `secrets could not be listed in ${plural(inv.notConfirmed.secretSchemas, "schema")}${inv.notConfirmed.secretReason ? ` (${inv.notConfirmed.secretReason})` : ""}. ` : ""}{inv.notConfirmed.secretGrants > 0 ? `grants could not be read for ${plural(inv.notConfirmed.secretGrants, "secret")}. ` : ""}{inv.notConfirmed.outsideTypes.length > 0 ? `${inv.notConfirmed.outsideTypes.map((t) => t.replace("_", " ")).join(", ")} could not be read.` : ""}
            </span>
          )}
          {inv && <span>External access: {plural(inv.outside.connections, "connection")}, {plural(inv.outside.externalLocations, "external location")}, {plural(inv.outside.storageCredentials, "storage credential")}. Only locations the app's service principal can see are listed.</span>}
          {inv && (inv.hiddenInternal > 0 || internal) && (
            <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
              Show internal catalogs{!internal ? ` (${inv.hiddenInternal})` : ""}
            </label>
          )}
        </div>
      </section>
    </main>
  );
}

const cell: React.CSSProperties = { padding: 12, borderBottom: `1px solid ${c.soft}`, verticalAlign: "middle", textAlign: "left" };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div style={{ flex: "1 1 160px", display: "flex", flexDirection: "column", gap: 6 }}><span style={{ fontSize: 12, fontWeight: 600 }}>{label}</span>{children}</div>;
}
