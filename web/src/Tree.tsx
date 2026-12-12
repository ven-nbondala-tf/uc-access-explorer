import { useEffect, useState } from "react";
import { api, type ObjectType, type TreeCatalog, type TreeChild } from "./api";
import { c, mono } from "./style";
import { Tag } from "./ui";

export interface Selection { type: ObjectType; fullName: string }

interface Props {
  selected?: Selection;
  onSelect: (s: Selection) => void;
  flagged: Set<string>;
  refreshKey: string | undefined;
  secretsIndexing?: boolean;
}

const TYPE_MARK: Record<ObjectType, string> = { catalog: "", schema: "", table: "", view: "view", volume: "volume", function: "fn", connection: "", secret: "secret", external_location: "", storage_credential: "" };

export function Tree({ selected, onSelect, flagged, refreshKey, secretsIndexing }: Props) {
  const [showInternal, setShowInternal] = useState(false);
  const [catalogs, setCatalogs] = useState<TreeCatalog[]>([]);
  const [hidden, setHidden] = useState(0);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [kids, setKids] = useState<Record<string, TreeChild[]>>({});
  const [outside, setOutside] = useState<{ connections: string[]; externalLocations: string[]; storageCredentials: string[]; hiddenInternal: number }>({ connections: [], externalLocations: [], storageCredentials: [], hiddenInternal: 0 });
  const [openOutside, setOpenOutside] = useState<Record<string, boolean>>({});

  useEffect(() => {
    api.catalogs(showInternal).then((d) => { setCatalogs(d.catalogs); setHidden(d.hiddenInternal); }).catch(() => {});
  }, [showInternal, refreshKey]);

  useEffect(() => {
    api.outside(showInternal).then(setOutside).catch(() => {});
  }, [refreshKey, showInternal]);

  // A rebuilt index may have new children, so cached children are dropped.
  useEffect(() => {
    setKids({});
    setOpen(new Set());
  }, [refreshKey]);

  const toggle = (parent: string) => {
    const next = new Set(open);
    if (next.has(parent)) next.delete(parent);
    else {
      next.add(parent);
      if (!kids[parent]) api.children(parent).then((d) => setKids((k) => ({ ...k, [parent]: d.children }))).catch(() => {});
    }
    setOpen(next);
  };

  const row = (type: ObjectType, fullName: string, label: string, depth: number, expandable: boolean, extra?: React.ReactNode) => {
    const isSel = selected?.fullName === fullName && selected.type === type;
    return (
      <div
        key={`${type}:${fullName}`}
        role="treeitem"
        aria-selected={isSel}
        style={{ display: "flex", alignItems: "center", gap: 8, padding: `6px 8px 6px ${8 + depth * 16}px`, borderRadius: 6, cursor: "pointer", background: isSel ? c.accentBg : "transparent", color: isSel ? c.accentDark : c.ink, fontWeight: isSel ? 500 : 400 }}
        onClick={() => { onSelect({ type, fullName }); if (expandable) toggle(fullName); }}
      >
        <span style={{ width: 10, color: "#8A8F96" }}>{expandable ? (open.has(fullName) ? "▾" : "▸") : ""}</span>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={fullName}>{label}</span>
        {TYPE_MARK[type] && <span style={{ fontSize: 10, color: c.muted }}>{TYPE_MARK[type]}</span>}
        {flagged.has(`${type}:${fullName}`) && <span title="Differs from Unity Catalog" style={{ color: c.warn, fontWeight: 700 }}>!</span>}
        {extra}
      </div>
    );
  };

  return (
    <aside style={{ flex: "1 1 260px", maxWidth: 300, padding: "20px 16px", borderRight: `1px solid ${c.line}`, background: c.side, fontSize: 13 }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, textTransform: "uppercase", color: c.muted, padding: "0 8px 10px" }}>Data</div>
      <div role="tree" style={{ display: "flex", flexDirection: "column", gap: 2, fontFamily: mono }}>
        {catalogs.map((cat) => (
          <div key={cat.name}>
            {row("catalog", cat.name, cat.name, 0, !cat.notIndexed,
              <>
                {cat.label && <Tag>{cat.label}</Tag>}
                {cat.catalogType === "INTERNAL_CATALOG" && <Tag>Internal</Tag>}
                {cat.notIndexed && <span style={{ fontSize: 10, color: c.muted }}>not indexed</span>}
                {cat.failed && <span style={{ fontSize: 10, color: c.warn }}>not confirmed</span>}
              </>)}
            {open.has(cat.name) && (kids[cat.name] ?? []).map((s) => (
              <div key={s.fullName}>
                {row("schema", s.fullName, s.name, 1, true)}
                {open.has(s.fullName) && (kids[s.fullName] ?? []).map((o) => row(o.type, o.fullName, o.name, 2, false))}
              </div>
            ))}
          </div>
        ))}
      </div>
      {secretsIndexing && <div role="status" style={{ fontSize: 12, color: c.muted, padding: "10px 8px 0" }}>Secrets: indexing…</div>}
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, textTransform: "uppercase", color: c.muted, padding: "22px 8px 10px" }}>External access</div>
      {([["connection", "Connections", outside.connections], ["external_location", "External locations", outside.externalLocations], ["storage_credential", "Storage credentials", outside.storageCredentials]] as const).map(([type, label, names]) => (
        <div key={type} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <div role="treeitem" aria-expanded={!!openOutside[type]} onClick={() => setOpenOutside({ ...openOutside, [type]: !openOutside[type] })}
            style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontSize: 13 }}>
            <span style={{ width: 10, color: "#8A8F96" }}>{openOutside[type] ? "▾" : "▸"}</span>
            <span style={{ flex: 1 }}>{label}</span>
            <span style={{ color: c.muted }}>{names.length}</span>
          </div>
          {openOutside[type] && type === "external_location" && <div style={{ fontSize: 12, color: c.muted, padding: "2px 8px 4px 30px" }}>Only locations the app's service principal can see are listed.</div>}
          {openOutside[type] && names.map((n) => {
            const isSel = selected?.type === type && selected.fullName === n;
            return (
              <div key={n} role="treeitem" aria-selected={isSel} onClick={() => onSelect({ type, fullName: n })}
                style={{ fontFamily: mono, padding: "6px 8px 6px 26px", borderRadius: 6, cursor: "pointer", background: isSel ? c.accentBg : "transparent", color: isSel ? c.accentDark : c.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                title={n}>{n}{n.startsWith("__databricks") && <span style={{ color: c.muted }}> Internal</span>}{flagged.has(`${type}:${n}`) && <span style={{ color: c.warn, fontWeight: 700 }}> !</span>}</div>
            );
          })}
        </div>
      ))}
      <label style={{ display: "flex", alignItems: "center", gap: 8, padding: "16px 8px 0", fontSize: 12, color: c.muted }}>
        <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} />
        Show internal catalogs{!showInternal && hidden > 0 ? ` (${hidden})` : ""}
      </label>
    </aside>
  );
}
