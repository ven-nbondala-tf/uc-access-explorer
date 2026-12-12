import { useState, type CSSProperties, type MouseEvent } from "react";
import { c, mono } from "./style";

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (s: string) => UUID.test(s);
// A service principal shows its application ID as the name. Shorten it from the middle: first 8, last 6.
export const shortId = (s: string) => (isId(s) ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = (e: MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {});
  };
  return (
    <button type="button" aria-label={label} title={label} onClick={copy}
      style={{ font: "inherit", fontSize: 11, padding: "1px 6px", borderRadius: 4, border: `1px solid ${c.border}`, background: "#fff", color: c.muted, cursor: "pointer", flex: "none" }}>
      {done ? "Copied" : "Copy"}
    </button>
  );
}

// A principal or owner name on one line. A long name ends in an ellipsis and shows in full on hover.
// A service principal ID is shortened from the middle and has a copy button.
export function Name({ name, mono: useMono, style }: { name: string; mono?: boolean; style?: CSSProperties }) {
  const id = isId(name);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%", minWidth: 0, verticalAlign: "bottom" }}>
      <span title={name} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, fontFamily: id || useMono ? mono : undefined, ...style }}>{shortId(name)}</span>
      {id && <CopyButton value={name} label="Copy service principal ID" />}
    </span>
  );
}

// The one tag style for System and Internal catalogs.
export function Tag({ children }: { children: string }) {
  return <span style={{ fontSize: 11, padding: "1px 6px", border: `1px solid ${c.border}`, borderRadius: 4, color: c.muted, fontFamily: "Inter, system-ui, sans-serif", fontWeight: 400, lineHeight: 1.4, whiteSpace: "nowrap", flex: "none" }}>{children}</span>;
}

// Code text that wraps only after one of the given characters.
export function Breaks({ text, after = "/,:" }: { text: string; after?: string }) {
  const re = new RegExp(`(?<=[${after.replace(/[\]\\^-]/g, "\\$&")}])`);
  return <>{text.split(re).map((part, i, a) => <span key={i} style={{ whiteSpace: "nowrap" }}>{part}{i < a.length - 1 && <wbr />}</span>)}</>;
}
