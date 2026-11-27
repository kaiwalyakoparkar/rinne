import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SessionView from "./SessionView";

type SessionInfo = { id: string; state: string; pid: number | null };

export default function App() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [cwd, setCwd] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    try {
      setSessions(await invoke<SessionInfo[]>("session_list"));
    } catch (e) {
      setError(String(e));
    }
  }

  async function start() {
    setError("");
    try {
      const s = await invoke<SessionInfo>("session_start", { cwd: cwd.trim() });
      await refresh();
      setOpen(s.id);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "system-ui", fontSize: 13 }}>
      <aside style={{ width: 240, borderRight: "1px solid #ddd", padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        <strong>Rinne</strong>
        <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/folder" />
        <button onClick={start} disabled={!cwd.trim()}>New session</button>
        <button onClick={refresh}>Refresh</button>
        {sessions.map((s) => (
          <button key={s.id} onClick={() => setOpen(s.id)}
                  style={{ textAlign: "left", fontWeight: s.id === open ? 600 : 400 }}>
            {s.id} · {s.state} · pid {s.pid ?? "-"}
          </button>
        ))}
      </aside>
      <main style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        {error && <div style={{ background: "#fde8e8", color: "#8a1c1c", padding: 8 }}>{error}</div>}
        {open ? <SessionView key={open} id={open} onError={setError} /> : <p style={{ padding: 16 }}>No session open.</p>}
      </main>
    </div>
  );
}
