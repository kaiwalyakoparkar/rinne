import { useEffect, useRef, useState } from "react";

/** ⌘K command palette and the ⌘/ shortcuts sheet. Both are role=dialog, so page shortcuts like ⌘N stay quiet under them. */
export type Cmd = { label: string; group: string; run: () => void };

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "var(--ink-a18)", display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: "12vh", zIndex: 20 };

export function Palette({ cmds, onClose }: { cmds: Cmd[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = cmds.filter((c) => `${c.group} ${c.label}`.toLowerCase().includes(q.trim().toLowerCase()));
  const at = Math.min(i, Math.max(0, shown.length - 1));
  useEffect(() => { list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [at]);
  const run = (c?: Cmd) => { if (!c) return; onClose(); c.run(); };
  return (
    <div style={overlay} onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="card" style={{ width: "min(560px, calc(100vw - 32px))", overflow: "hidden" }} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          else if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(at + 1, shown.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(at - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); run(shown[at]); }
        }}>
        <input className="input" autoFocus aria-label="Search pages, sessions, bots, workflows and actions" placeholder="Go to or do…" value={q} onChange={(e) => { setQ(e.target.value); setI(0); }}
          style={{ width: "100%", border: 0, borderBottom: "1px solid var(--line)", borderRadius: 0, minHeight: 48, outline: "none" }} />
        <div ref={list} role="listbox" aria-label="Results" style={{ maxHeight: 360, overflow: "auto", padding: 6 }}>
          {shown.length === 0 && <p className="small" style={{ padding: 12 }}>Nothing matches.</p>}
          {shown.map((c, n) => (
            <div key={c.group + c.label} role="option" aria-selected={n === at} onMouseMove={() => setI(n)} onClick={() => run(c)}
              style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 12px", borderRadius: 8, cursor: "pointer", background: n === at ? "var(--surface-3)" : "transparent" }}>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.label}</span>
              <span className="small">{c.group}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const KEYS: [string, string][] = [
  ["⌘K", "Open the command palette"],
  ["⌘1 – ⌘7", "Home, Inbox, Bots, Sessions, Harness, Connections, Schedules"],
  ["⌘/", "Show these shortcuts"],
  ["⌘N", "New session"],
  ["⌘,", "Settings (Connections)"],
  ["⌘↵", "Submit: start a task on Home, create a bot, approve in Inbox"],
  ["↵ / ⇧↵", "In a bot chat: send / new line"],
  ["↑ ↓ / ↵", "In the sessions list: move / open the session"],
  ["Esc", "Close a dialog"],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div style={overlay} onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="keys-h" className="card card--pad" style={{ width: "min(480px, calc(100vw - 32px))" }} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <div className="row"><h2 id="keys-h">Keyboard shortcuts</h2><button className="btn btn--ghost btn--sm" autoFocus style={{ marginLeft: "auto" }} onClick={onClose} aria-label="Close">✕</button></div>
        <table className="t"><tbody>{KEYS.map(([k, d]) => <tr key={k}><td style={{ whiteSpace: "nowrap" }}><kbd>{k}</kbd></td><td className="small">{d}</td></tr>)}</tbody></table>
        <p className="small">The menu bar lists them too. In a terminal, ⌘ shortcuts still work; every other key goes to the agent.</p>
      </div>
    </div>
  );
}
