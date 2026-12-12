import type { CSSProperties } from "react";

export const mono = "'DM Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
export const c = { ink: "#1E2329", muted: "#5F6670", line: "#E2DED5", soft: "#E7E3DA", paper: "#F7F5F0", side: "#FBFAF7", accent: "#5B4BC4", accentDark: "#3F3296", accentBg: "#ECE9FA", chip: "#E3DFF8", border: "#D9D4C9", warn: "#9A3412", warnBg: "#FDEDE3" };

export const btn: CSSProperties = { font: "inherit", fontSize: 12, padding: "6px 10px", borderRadius: 6, border: `1px solid ${c.border}`, background: "#fff", color: c.ink, cursor: "pointer" };
export const btnOn: CSSProperties = { ...btn, border: `1px solid ${c.ink}`, background: c.ink, color: "#fff" };
export const card: CSSProperties = { background: "#fff", border: `1px solid ${c.line}`, borderRadius: 10 };
export const th: CSSProperties = { padding: "10px 12px", fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, color: c.muted, textAlign: "left", borderBottom: `1px solid ${c.soft}` };
