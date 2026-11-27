import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SessionView from "./SessionView";
import { useNav } from "../shell/nav";

type SessionInfo = { id: string; state: string; pid: number | null };

/** M1 session list + terminal. M4 replaces the list with workspaces, own copies and merge back. */
export default function Sessions({ open, onError }: { open?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [cwd, setCwd] = useState("");
  const refresh = () => invoke<SessionInfo[]>("session_list").then(setSessions).catch((e) => onError(String(e)));
  useEffect(() => { refresh(); }, []);
  async function start() {
    try {
      const s = await invoke<SessionInfo>("session_start", { cwd: cwd.trim() });
      await refresh();
      go({ page: "sessions", session: s.id });
    } catch (e) { onError(String(e)); }
  }
  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <aside style={{ width: 260, borderRight: "1px solid var(--line)", padding: 16, display: "flex", flexDirection: "column", gap: 8, overflow: "auto" }}>
        <h2>Sessions</h2>
        <input className="input" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/repo" />
        <button className="btn btn--primary" onClick={start} disabled={!cwd.trim()}>New session</button>
        {sessions.map((s) => (
          <button key={s.id} className="btn btn--ghost btn--sm" style={{ justifyContent: "flex-start", fontWeight: s.id === open ? 700 : 500 }} onClick={() => go({ page: "sessions", session: s.id })}>
            <span className="mono">{s.id}</span><span className="small">{s.state}</span>
          </button>
        ))}
      </aside>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", background: "#000" }}>
        {open ? <SessionView key={open} id={open} onError={onError} /> : <div className="empty" style={{ background: "var(--canvas)", flex: 1 }}>No session open.</div>}
      </div>
    </div>
  );
}
