import { useEffect, useRef, useState } from "react";
import { ACTIONS, FIXED, keyLabel, shortcuts, usePrefs } from "../prefs";
import { t } from "../i18n";

/** ⌘K command palette and the ⌘/ shortcuts sheet. Both are role=dialog, so page shortcuts like ⌘N stay quiet under them. */
export type Cmd = { label: string; group: string; run: () => void };

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "var(--ink-a18)", display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: "12vh", zIndex: 20 };

/** `find` adds results that take a moment (conversations, files…); they appear under the ones already listed. */
export function Palette({ cmds, find, onClose }: { cmds: Cmd[]; find?: (q: string) => Promise<Cmd[]>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<{ q: string; cmds: Cmd[] }>({ q: "", cmds: [] });
  const query = q.trim();
  useEffect(() => {
    if (!find || query.length < 2) return;
    let on = true;
    const done = (cmds: Cmd[]) => { if (on) setFound({ q: query, cmds }); };
    const t = setTimeout(() => find(query).then(done, () => done([])), 200);
    return () => { on = false; clearTimeout(t); };
  }, [query]);
  const shown = [...cmds.filter((c) => `${c.group} ${c.label}`.toLowerCase().includes(query.toLowerCase())), ...(found.q === query ? found.cmds : [])];
  const at = Math.min(i, Math.max(0, shown.length - 1));
  useEffect(() => { list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [at]);
  const run = (c?: Cmd) => { if (!c) return; onClose(); c.run(); };
  return (
    <div style={overlay} onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("Command palette")} className="card" style={{ width: "min(560px, calc(100vw - 32px))", overflow: "hidden" }} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          else if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(at + 1, shown.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(at - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); run(shown[at]); }
        }}>
        <input className="input" autoFocus aria-label={t("Search pages, sessions, bots, conversations, files and actions")} placeholder={t("Go to or do…")} value={q} onChange={(e) => { setQ(e.target.value); setI(0); }}
          style={{ width: "100%", border: 0, borderBottom: "1px solid var(--line)", borderRadius: 0, minHeight: 48, outline: "none" }} />
        <div ref={list} role="listbox" aria-label={t("Results")} style={{ maxHeight: 360, overflow: "auto", padding: 6 }}>
          {shown.length === 0 && <p className="small" style={{ padding: 12 }}>{find && query.length >= 2 && found.q !== query ? t("Searching…") : t("Nothing matches.")}</p>}
          {shown.map((c, n) => (
            <div key={n} role="option" aria-selected={n === at} onMouseMove={() => setI(n)} onClick={() => run(c)}
              style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 12px", borderRadius: 8, cursor: "pointer", background: n === at ? "var(--surface-3)" : "transparent" }}>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.label}</span>
              <span className="small" style={{ maxWidth: "45%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.group}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const KEYS: [string, string][] = [
  ["⌘,", t("Settings")],
  ["⌘↵", t("Submit: start a task on Home, create a bot, approve in Inbox")],
  ["↵ / ⇧↵", t("In a bot chat: send / new line")],
  ["↑ ↓ / ↵", t("In the sessions list: move / open the session")],
  [t("Esc"), t("Close a dialog")],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const now = shortcuts(usePrefs());
  const all = [...ACTIONS.filter(([id]) => now[id]).map(([id, what]) => [keyLabel(now[id]), what]), ...FIXED.map(([k, what]) => [keyLabel(k), what]), ...KEYS];
  return (
    <div style={overlay} onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="keys-h" className="card card--pad" style={{ width: "min(480px, calc(100vw - 32px))", maxHeight: "80vh", overflow: "auto" }} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <div className="row"><h2 id="keys-h">{t("Keyboard shortcuts")}</h2><button className="btn btn--ghost btn--sm" autoFocus style={{ marginLeft: "auto" }} onClick={onClose} aria-label={t("Close")}>✕</button></div>
        <table className="t"><tbody>{all.map(([k, d]) => <tr key={k}><td style={{ whiteSpace: "nowrap" }}><kbd>{k}</kbd></td><td className="small">{d}</td></tr>)}</tbody></table>
        <p className="small">{t("Change them in Settings; the menu bar follows. In a terminal, ⌘ shortcuts still work; every other key goes to the agent.")}</p>
      </div>
    </div>
  );
}
