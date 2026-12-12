import { useEffect, useState } from "react";
import { api, type PrincipalKind, type PrincipalMatch } from "./api";
import { c } from "./style";

// What the app can say about each kind of principal in auditor mode.
export const KIND_NOTE: Record<PrincipalKind, string> = {
  group: "Account group · its grants, and grants from its parent groups per object",
  "service principal": "Service principal · its grants, and grants from its parent groups per object",
  user: "User · their direct grants only. Grants through their groups need user lookup mode.",
};
export const KIND_LABEL: Record<PrincipalKind, string> = { group: "Account group", "service principal": "Service principal", user: "User" };

interface Props { onPick: (name: string) => void; initial?: string; autoFocus?: boolean; emptyHint?: boolean }

export function PrincipalSearch({ onPick, initial = "", autoFocus, emptyHint }: Props) {
  const [text, setText] = useState(initial);
  const [matches, setMatches] = useState<PrincipalMatch[]>([]);
  const [open, setOpen] = useState(false);
  const [searched, setSearched] = useState("");

  useEffect(() => {
    if (!text.trim()) { setMatches([]); setSearched(""); return; }
    const t = setTimeout(() => {
      api.searchPrincipals(text).then((d) => { setMatches(d.matches); setSearched(text); }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [text]);

  const pick = (name: string) => { setText(name); setOpen(false); onPick(name); };

  return (
    <div style={{ flex: "2 1 320px", display: "flex", flexDirection: "column", gap: 6, position: "relative" }}>
      <label htmlFor="principal-search" style={{ fontSize: 12, fontWeight: 600 }}>Access of a user, group or service principal</label>
      <div className="field" style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px" }}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={c.accent} strokeWidth="2"><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
        <input id="principal-search" type="search" value={text} autoFocus={autoFocus} placeholder="Search by name"
          onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) pick(matches[0].name); if (e.key === "Escape") setOpen(false); }}
          style={{ flex: 1, border: 0, background: "transparent", font: "inherit", color: c.ink, outline: "none" }} />
      </div>
      {emptyHint && <div style={{ fontSize: 12, color: c.muted }}>Only principals that hold a grant or own an object are listed.</div>}
      {open && text.trim() && (
        <div role="listbox" aria-label="Matching principals" style={{ position: "absolute", top: 76, left: 0, right: 0, zIndex: 2, background: "#fff", border: `1px solid ${c.border}`, borderRadius: 8, boxShadow: "0 8px 24px rgba(30,35,41,0.12)", padding: 6, display: "flex", flexDirection: "column", maxHeight: 360, overflowY: "auto" }}>
          {matches.map((m) => (
            <div key={m.name} role="option" aria-selected="false" onClick={() => pick(m.name)}
              style={{ padding: 10, borderRadius: 6, cursor: "pointer", color: m.kind === "user" ? "#6B7078" : c.ink }}>
              <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{m.name}</strong>
              <span style={{ display: "block", fontSize: 12, color: c.muted }}>{KIND_NOTE[m.kind]}</span>
            </div>
          ))}
          {matches.length === 0 && searched === text && <div style={{ padding: 10, fontSize: 13, color: c.muted }}>No match. Only principals that hold a grant or own an object are listed.</div>}
        </div>
      )}
    </div>
  );
}
