import { useEffect, useState } from "react";
import { api, type AccessGroup, type HoldCount, type ObjectView } from "./api";
import type { Selection } from "./Tree";
import { btn, btnOn, c, card, mono, th } from "./style";
import { Name, Tag, shortId } from "./ui";

const TYPE_LABEL: Record<string, string> = { external_location: "External location", storage_credential: "Storage credential", secret: "Secret", connection: "Connection", catalog: "Catalog", schema: "Schema", table: "Table", view: "View", volume: "Volume", function: "Function" };
const SQL_TYPE: Record<string, string> = { external_location: "EXTERNAL LOCATION", storage_credential: "STORAGE CREDENTIAL", secret: "SECRET", connection: "CONNECTION", catalog: "CATALOG", schema: "SCHEMA", table: "TABLE", view: "VIEW", volume: "VOLUME", function: "FUNCTION" };
const q = (s: string) => "`" + s.replace(/`/g, "``") + "`";

type Tab = "all" | "direct" | "inherited";

// Text that wraps after a dot or a comma. A single name with neither is broken only as a last resort.
function Breakable({ text }: { text: string }) {
  const parts = text.split(/(?<=[.,])/);
  return (
    <>
      {parts.map((part, i) => (
        <span key={i} style={{ overflowWrap: "break-word" }}>{part.replace(/ /g, "\u00a0")}{i < parts.length - 1 && <wbr />}</span>
      ))}
    </>
  );
}

function Source({ g, type, fullName }: { g: AccessGroup; type: string; fullName: string }) {
  const chip = (bg: string, fg: string, label: string, border?: string) => (
    <span style={{ fontSize: 12, padding: "2px 7px", borderRadius: 4, background: bg, color: fg, border }}>{label}</span>
  );
  if (g.source === "OWNER") return <>{chip(c.ink, "#fff", "Owner")} of the {TYPE_LABEL[type].toLowerCase()}</>;
  if (g.source === "DIRECT") return <>{chip("#fff", c.ink, "Direct", "1px solid #B9B3A6")} on the {TYPE_LABEL[type].toLowerCase()}</>;
  if (g.source === "METASTORE") return <>{chip(c.chip, c.accentDark, "Inherited")} from the metastore</>;
  return <>{chip(c.chip, c.accentDark, "Inherited")} from {g.source === "SCHEMA" ? "schema" : "catalog"} <span style={{ fontFamily: mono }}>{g.from}</span></>;
}

function Why({ g, view, onVerify, checking }: { g: AccessGroup; view: ObjectView; onVerify: () => void; checking: boolean }) {
  const t = SQL_TYPE[view.type];
  const priv = g.privileges.join(", ");
  const steps: { title: string; sub?: string }[] = [];
  if (g.source === "OWNER") {
    steps.push({ title: `Owner of ${view.fullName}`, sub: "Owners hold every privilege on the object" });
  } else if (g.source === "METASTORE") {
    steps.push({ title: `GRANT ${priv} ON METASTORE`, sub: `to ${shortId(g.principal)}${g.grantors.length ? ", by " + g.grantors.join(", ") : ""}` });
    steps.push({ title: "Inherited by every catalog, schema and object", sub: "including ones created later" });
  } else {
    const onType = g.source === "DIRECT" ? t : g.source === "SCHEMA" ? "SCHEMA" : "CATALOG";
    steps.push({ title: `GRANT ${priv} ON ${onType} ${g.from}`, sub: `to ${shortId(g.principal)}${g.grantors.length ? ", by " + g.grantors.join(", ") : ""}` });
    if (g.source !== "DIRECT") steps.push({ title: `Inherited by every object in the ${g.source === "SCHEMA" ? "schema" : "catalog"}`, sub: "including objects created later" });
  }
  const failed = g.requirements.filter((r) => r.status === "no");
  const revoke = g.source === "OWNER" || g.source === "METASTORE" ? undefined : `REVOKE ${priv} ON ${g.source === "DIRECT" ? t : g.source} ${g.from} FROM ${q(g.principal)};`;
  const v = view.verify;

  return (
    <aside aria-label="Why this access" style={{ ...card, flex: "1 1 300px", maxWidth: 380, padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, textTransform: "uppercase", color: c.accent }}>Why</div>
        <h2 style={{ margin: "6px 0 0", fontSize: 16, fontWeight: 600, wordBreak: "break-word", color: failed.length ? c.warn : undefined }}>
          {failed.length
            ? `${priv} granted to ${shortId(g.principal)} can't be used on ${view.name}: ${failed.map((r) => r.privilege).join(" and ")} missing`
            : `How ${shortId(g.principal)} reaches ${view.name}`}
        </h2>
      </div>
      <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>
        {steps.map((s, i) => (
          <li key={i} style={{ display: "flex", gap: 12 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
              <span style={{ width: 10, height: 10, borderRadius: "50%", background: c.accent, marginTop: 4 }} />
              <span style={{ flex: 1, width: 2, background: "#D9D4F2" }} />
            </div>
            <div style={{ paddingBottom: 16, minWidth: 0 }}>
              <div style={{ fontFamily: s.title.startsWith("GRANT") ? mono : undefined, fontSize: 13, ...(s.title.startsWith("GRANT") ? {} : { wordBreak: "break-word" }) }}>{s.title.startsWith("GRANT") ? <Breakable text={s.title} /> : s.title}</div>
              {s.sub && <div style={{ fontSize: 12, color: c.muted }}>{s.sub}</div>}
            </div>
          </li>
        ))}
      </ol>
      {(g.requirements.length > 0 || g.skipsUseChecks) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Also needs {view.type === "schema" ? "USE CATALOG" : "USE CATALOG and USE SCHEMA"}</div>
          {g.skipsUseChecks && <div style={{ fontSize: 12, color: c.muted }}>Not required: {g.skipsUseChecks} skips these checks.</div>}
          {g.requirements.map((r) => (
            <div key={r.privilege} style={{ display: "flex", gap: 8, fontSize: 13 }}>
              <span aria-label={r.status} style={{ width: 14, fontWeight: 700, color: r.status === "yes" ? "#256029" : r.status === "no" ? c.warn : c.muted }}>
                {r.status === "yes" ? "✓" : r.status === "no" ? "✗" : "?"}
              </span>
              <div>
                <div>{r.privilege} on <span style={{ fontFamily: mono, fontSize: 12 }}>{r.on}</span></div>
                <div style={{ fontSize: 12, color: r.status === "no" ? c.warn : c.muted }}>
                  {r.status === "yes" ? r.via : r.status === "unconfirmed" && r.via ? r.via : r.status === "no"
                    ? g.kind === "group"
                      ? `not granted to ${shortId(g.principal)} or any group it belongs to (checked live)`
                      : `not granted to ${shortId(g.principal)}, to account users, or through ownership (nested group membership is not checked)`
                    : "can't confirm in auditor mode: a group holds it, and the app can't expand groups"}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {g.kind === "group" && (
        <div style={{ borderTop: `1px solid ${c.soft}`, paddingTop: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Members who get this</div>
          <div style={{ fontSize: 13, color: "#3E444C" }}>Listed as granted: the group, not its members. Auditor mode does not expand groups.</div>
        </div>
      )}
      <div style={{ borderTop: `1px solid ${c.soft}`, paddingTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Check against Unity Catalog</div>
          <button style={btn} onClick={onVerify} disabled={checking}>{checking ? "Checking" : "Check live"}</button>
        </div>
        {v && !v.error && (
          <div style={{ fontSize: 12, color: v.matches ? c.muted : c.warn }}>
            {v.label}: {v.matches ? "the inherited rows match." : `${v.missing?.length ?? 0} computed rows are not in the view, ${v.extra?.length ?? 0} view rows are not computed.`}
          </div>
        )}
        {v?.error && <div style={{ fontSize: 12, color: c.warn }}>Not confirmed: the live check did not answer ({v.error}).</div>}
      </div>
      {revoke && (
        <div style={{ borderTop: `1px solid ${c.soft}`, paddingTop: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>To remove it</div>
          <div style={{ fontFamily: mono, fontSize: 12, padding: 10, background: c.ink, color: "#E9E6DF", borderRadius: 6 }}><Breakable text={revoke} /></div>
          <div style={{ fontSize: 12, color: c.muted, marginTop: 6 }}>Shown for reference. The app never changes grants.</div>
        </div>
      )}
    </aside>
  );
}

export function ObjectPanel({ sel, flagged }: { sel: Selection; flagged: boolean }) {
  const [view, setView] = useState<ObjectView>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<Tab>("all");
  const [pick, setPick] = useState(0);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setView(undefined); setErr(undefined); setPick(0);
    api.object(sel.type, sel.fullName).then(setView).catch((e) => setErr(String(e.message)));
  }, [sel.type, sel.fullName]);

  if (err) return <main style={{ padding: 32 }}>Could not load this object ({err}).</main>;
  if (!view) return <main style={{ padding: 32, color: c.muted }}>Loading</main>;

  const shown = view.groups.filter((g) => tab === "all" || (tab === "direct" ? g.source === "DIRECT" || g.source === "OWNER" : g.source !== "DIRECT" && g.source !== "OWNER"));
  const sel0 = shown[Math.min(pick, shown.length - 1)];
  const cat = view.catalog;
  const iso = !cat ? "" : cat.isolationMode === "ISOLATED"
    ? `isolated${cat.boundWorkspaces !== undefined ? `, bound to ${cat.boundWorkspaces} workspace${cat.boundWorkspaces === 1 ? "" : "s"}` : ""}`
    : cat.isolationMode === "OPEN" ? "open to all workspaces" : "";
  const stat = (n: number, label: string, note?: string, warn?: boolean) => (
    <div style={{ ...card, flex: "1 1 160px", padding: "14px 16px" }}>
      <div style={{ fontSize: 26, fontWeight: 600 }}>{n}</div>
      <div style={{ fontSize: 12, color: c.muted }}>{label}</div>
      {note && <div style={{ fontSize: 12, marginTop: 4, color: warn ? c.warn : c.muted }}>{note}</div>}
    </div>
  );
  const hold = (h: HoldCount, priv: string) => {
    const parts: string[] = [];
    if (h.cantUse > 0) parts.push(`${h.cantUse} can't use it: ${h.missing.map((m) => `${m.count} missing ${m.privilege}`).join(", ")}`);
    if (h.unconfirmed > 0) parts.push(`${h.unconfirmed} can't be confirmed in auditor mode`);
    return stat(h.hold, `${h.hold === 1 ? "principal holds" : "principals hold"} ${priv}`, parts.length ? parts.join("; ") : "all can use it", h.cantUse > 0);
  };
  const PRIVS: Record<string, [string, string | undefined]> = {
    table: ["SELECT", "MODIFY"], view: ["SELECT", "MODIFY"], schema: ["SELECT", "MODIFY"], catalog: ["SELECT", "MODIFY"],
    volume: ["READ VOLUME", "WRITE VOLUME"], function: ["EXECUTE", undefined], connection: ["USE CONNECTION", undefined], secret: ["READ SECRET", "WRITE SECRET"], external_location: ["READ FILES", "WRITE FILES"], storage_credential: ["READ FILES", "WRITE FILES"],
  };
  const [readPriv, modifyPriv] = PRIVS[view.type];

  return (
    <main style={{ flex: "999 1 560px", minWidth: 0, padding: "28px 32px", display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {(view.parentPath.length > 0 || !cat) && <div style={{ fontFamily: mono, fontSize: 13, color: c.muted }}>{view.parentPath.join(" / ") || "External access"}</div>}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 12 }}>
          <h1 style={{ margin: 0, fontFamily: mono, fontSize: 30, fontWeight: 500, letterSpacing: -0.4, wordBreak: "break-word" }}>{view.name}</h1>
          <span style={{ fontSize: 12, padding: "3px 8px", border: `1px solid ${c.border}`, borderRadius: 4, color: "#3E444C" }}>{TYPE_LABEL[view.type]}</span>
          {cat?.catalogType === "SYSTEM_CATALOG" && <Tag>System</Tag>}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 24px", fontSize: 13, color: "#3E444C" }}>
          {view.owner && <span style={{ display: "inline-flex", gap: 6, alignItems: "center", maxWidth: "100%" }}>Owner <strong style={{ fontWeight: 600, color: c.ink, minWidth: 0, display: "inline-flex" }}><Name name={view.owner} /></strong></span>}
          {iso && <span>Catalog <strong style={{ fontWeight: 600, color: c.ink }}>{iso.split(",")[0]}</strong>{iso.includes(",") ? "," + iso.split(",").slice(1).join(",") : ""}</span>}
        </div>
        {cat && <div style={{ fontSize: 13, color: "#3E444C" }}>
          Can browse this catalog's metadata: {view.browse.length ? <span style={{ fontFamily: mono, fontSize: 12 }}>{view.browse.join(", ")}</span> : <span style={{ color: c.muted }}>no one is granted BROWSE</span>}
        </div>}
        {flagged && <div style={{ fontSize: 13, color: c.warn, background: c.warnBg, padding: "8px 12px", borderRadius: 6 }}>The last check against Unity Catalog found a difference for this object.</div>}
        {cat?.notIndexed && <div style={{ fontSize: 13, color: c.muted }}>This catalog is not indexed. Live per-object checks come in a later version.</div>}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {hold(view.counts.read, readPriv)}
        {modifyPriv && hold(view.counts.modify, modifyPriv)}
        {stat(view.counts.inherited, `${view.counts.inherited === 1 ? "principal" : "principals"} through inherited grants`)}
        {stat(view.counts.direct, `${view.counts.direct === 1 ? "principal" : "principals"} granted on the ${TYPE_LABEL[view.type].toLowerCase()} itself`)}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
        <section style={{ ...card, flex: "999 1 520px", minWidth: 0, overflowX: "auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 18px", borderBottom: `1px solid ${c.soft}` }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Who can access it</h2>
            {view.grantsUnconfirmed && <span role="status" style={{ fontSize: 12, color: c.warn }}>Not confirmed: the app could not read this object's grants, so this list may be incomplete.</span>}
            <div style={{ display: "flex", gap: 6 }} role="tablist">
              {(["all", "direct", "inherited"] as Tab[]).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} style={tab === t ? btnOn : btn} onClick={() => { setTab(t); setPick(0); }}>
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse", tableLayout: "fixed" }}>
            <thead><tr>
              <th scope="col" style={{ ...th, paddingLeft: 18, width: "30%" }}>Principal</th>
              <th scope="col" style={{ ...th, width: "30%" }}>Privileges</th>
              <th scope="col" style={{ ...th, width: "40%" }}>Where it comes from</th>
            </tr></thead>
            <tbody>
              {shown.map((g, i) => {
                const on = g === sel0;
                const bg = on ? "#F4F2FC" : undefined;
                const cant = g.requirements.some((r) => r.status === "no");
                return (
                  <tr key={`${shortId(g.principal)}|${g.source}|${g.from}`} onClick={() => setPick(i)} style={{ cursor: "pointer", background: bg, borderBottom: `1px solid ${c.soft}`, opacity: cant ? 0.6 : 1 }}>
                    <th scope="row" style={{ padding: "12px 18px", fontWeight: 500, textAlign: "left", verticalAlign: "top", overflow: "hidden" }}>
                      <div><Name name={g.principal} /></div>
                      <div style={{ fontSize: 12, fontWeight: 400, color: c.muted, display: "flex", alignItems: "center", gap: 8, marginTop: 4, lineHeight: 1.4 }}>
                        <span>{g.kind}</span>
                        {cant && <span style={{ padding: "1px 6px", borderRadius: 4, border: `1px solid ${c.warn}`, color: c.warn }}>can't be used</span>}
                      </div>
                    </th>
                    <td style={{ padding: 12, fontFamily: mono, fontSize: 12, verticalAlign: "top" }}>{g.source === "OWNER" ? "All (as owner)" : g.privileges.join(", ")}</td>
                    <td style={{ padding: "12px 18px 12px 12px", verticalAlign: "top" }}><Source g={g} type={view.type} fullName={view.fullName} /></td>
                  </tr>
                );
              })}
              {shown.length === 0 && <tr><td colSpan={3} style={{ padding: 18, color: c.muted }}>Nothing in this view.</td></tr>}
            </tbody>
          </table>
        </section>
        {sel0 && (
          <Why g={sel0} view={view} checking={checking}
            onVerify={() => { setChecking(true); api.object(sel.type, sel.fullName, true).then(setView).finally(() => setChecking(false)); }} />
        )}
      </div>
    </main>
  );
}
