import { useCallback, useEffect, useState } from "react";
import { api, type IndexStatus, type VerifyAll } from "./api";
import { ObjectPanel } from "./ObjectPanel";
import { Inventory } from "./Inventory";
import { Principal } from "./Principal";
import { Workspaces } from "./Workspaces";
import { Tree, type Selection } from "./Tree";
import { btn, c, mono } from "./style";

export function App() {
  const [status, setStatus] = useState<IndexStatus>();
  const [sel, setSel] = useState<Selection>();
  const [view, setView] = useState<"inventory" | "objects" | "principals" | "workspaces">("inventory");
  const [principal, setPrincipal] = useState<string>();
  const [now, setNow] = useState(Date.now());
  const [verify, setVerify] = useState<VerifyAll | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState(false);

  const refresh = useCallback(() => api.status().then(setStatus).catch(() => {}), []);
  useEffect(() => { refresh(); api.lastVerify().then(setVerify).catch(() => {}); }, [refresh]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  // While the index builds, poll until it is ready.
  useEffect(() => {
    if (status?.state !== "building" && status?.state !== "empty" && status?.secrets !== "indexing") return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [status?.state, status?.secrets, refresh]);

  const rebuild = async () => { await api.rebuild(); setVerify(null); setStatus({ state: "building" }); };
  const runVerify = () => {
    setVerifying(true); setVerifyError(false);
    api.verifyAll().then(setVerify).catch(() => setVerifyError(true)).finally(() => setVerifying(false));
  };

  const flagged = new Set((verify?.mismatchedObjects ?? []).map((o) => `${o.type}:${o.fullName}`));
  const age = status?.builtAt ? Math.max(0, Math.round((now - Date.parse(status.builtAt)) / 1000)) : undefined;
  const ageText = age === undefined ? "" : age < 60 ? `${age}s ago` : age < 3600 ? `${Math.round(age / 60)} min ago` : `${Math.round(age / 3600)} h ago`;
  const totalMismatch = verify ? Object.values(verify.objectsChecked).reduce((n, t) => n + t.mismatched, 0) : 0;
  const totalUnconfirmed = verify ? Object.values(verify.objectsChecked).reduce((n, t) => n + (t.unconfirmed ?? 0), 0) : 0;
  const totalChecked = verify ? Object.values(verify.objectsChecked).reduce((n, t) => n + t.objects, 0) : 0;

  return (
    <div style={{ minHeight: "100vh", background: c.paper, color: c.ink, fontFamily: "Inter, system-ui, sans-serif", fontSize: 14, display: "flex", flexDirection: "column" }}>
      <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 24px", padding: "14px 28px", borderBottom: `1px solid ${c.line}`, background: "#fff" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <span style={{ fontFamily: mono, fontSize: 18, fontWeight: 500, letterSpacing: -0.2 }}>Access Explorer</span>
          <span style={{ fontSize: 12, color: c.muted }}>for Unity Catalog</span>
          <span style={{ fontSize: 12, color: c.muted }}>read-only</span>
          <span style={{ fontSize: 12, padding: "3px 8px", borderRadius: 4, background: c.accentBg, color: c.accentDark, fontWeight: 500 }}>Auditor mode</span>
        </div>
        <nav aria-label="Views" style={{ display: "flex", gap: 4 }}>
          {([["inventory", "Inventory"], ["objects", "Objects"], ["principals", "Principals"], ["workspaces", "Workspaces"]] as const).map(([k, label]) => (
            <button key={k} onClick={() => setView(k)} aria-current={view === k ? "page" : undefined}
              style={{ font: "inherit", border: 0, cursor: "pointer", padding: "8px 12px", borderRadius: 6, fontWeight: 500, background: view === k ? c.ink : "transparent", color: view === k ? "#fff" : c.ink }}>{label}</button>
          ))}
        </nav>
        <div style={{ flex: 1 }} />
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: c.muted }}>
          {status?.state === "building" && <span>Building the index</span>}
          {status?.state === "failed" && <span style={{ color: c.warn }}>Index failed: {status.error}</span>}
          {status?.state === "ready" && <span>Index built {ageText}{status.durationMs ? `, took ${(status.durationMs / 1000).toFixed(1)}s` : ""}</span>}
          <button style={btn} onClick={rebuild} disabled={status?.state === "building"}>Rebuild index</button>
          <button style={btn} onClick={runVerify} disabled={verifying || status?.state !== "ready"}>{verifying ? "Verifying" : "Verify against Unity Catalog"}</button>
        </div>
      </header>

      {(verify || verifyError) && (
        <div role="status" style={{ padding: "8px 28px", fontSize: 13, background: totalMismatch || totalUnconfirmed ? c.warnBg : "#EEF6EE", color: totalMismatch || totalUnconfirmed ? c.warn : "#256029", borderBottom: `1px solid ${c.line}` }}>
          {verifyError ? "The check could not run." : totalMismatch
            ? `Checked live ${totalChecked} objects: ${totalMismatch} differ from Unity Catalog. They are marked with ! in the tree.${totalUnconfirmed ? ` ${totalUnconfirmed} could not be confirmed.` : ""}`
            : totalUnconfirmed
              ? `Checked live ${totalChecked} objects: ${totalChecked - totalUnconfirmed} match Unity Catalog and ${totalUnconfirmed} could not be confirmed (a call failed), so they are not counted as matching.`
              : `Checked live ${totalChecked} objects: every inherited grant matches Unity Catalog.`}
        </div>
      )}

      {view === "inventory" && (
        status?.state === "ready"
          ? <Inventory secretsIndexing={status.secrets === "indexing"} refreshKey={`${status.builtAt}|${status.secrets}`}
              onOpenCatalog={(n) => { setSel({ type: "catalog", fullName: n }); setView("objects"); }}
              onPickPrincipal={(n) => { setPrincipal(n); setView("principals"); }} />
          : <main style={{ flex: 1, padding: 32, color: c.muted }}>Waiting for the index.</main>
      )}
      {view === "workspaces" && (
        status?.state === "ready"
          ? <Workspaces refreshKey={`${status.builtAt}`} status={status} />
          : <main style={{ flex: 1, padding: 32, color: c.muted }}>Waiting for the index.</main>
      )}
      {view === "principals" && (
        status?.state === "ready"
          ? <Principal incomplete={Boolean(status.notConfirmed && (status.notConfirmed.catalogsFailed || status.notConfirmed.secretSchemasListFailed || status.notConfirmed.secretGrantsFailed || status.notConfirmed.outsideTypes.length))} name={principal} onPick={setPrincipal} onOpenObject={(type, fullName) => { setSel({ type, fullName }); setView("objects"); }} />
          : <main style={{ flex: 1, padding: 32, color: c.muted }}>Waiting for the index.</main>
      )}
      {view === "objects" && (
        <div style={{ display: "flex", flexWrap: "wrap", flex: 1 }}>
          <Tree selected={sel} onSelect={setSel} flagged={flagged} refreshKey={`${status?.builtAt}|${status?.secrets}`} secretsIndexing={status?.secrets === "indexing"} />
          {sel
            ? <ObjectPanel key={`${sel.type}:${sel.fullName}:${status?.builtAt}`} sel={sel} flagged={flagged.has(`${sel.type}:${sel.fullName}`)} />
            : <main style={{ flex: "999 1 560px", padding: 32, color: c.muted }}>{status?.state === "ready" ? "Select a catalog, schema or table to see who can access it." : "Waiting for the index."}</main>}
        </div>
      )}
    </div>
  );
}
