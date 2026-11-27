import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

type SessionEvent = { type: "Data"; b64: string } | { type: "Closed" };
const decode = (b64: string) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };

export default function SessionView({ id, onError }: { id: string; onError: (msg: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [lost, setLost] = useState(false);

  async function attach() {
    const t = term.current!;
    fit.current!.fit();
    const ch = new Channel<SessionEvent>();
    ch.onmessage = (ev) => {
      if (ev.type === "Data") t.write(decode(ev.b64));
      else setLost(true);
    };
    try {
      await invoke("session_attach", { id, cols: t.cols, rows: t.rows, onEvent: ch });
      setLost(false);
    } catch (e) {
      setLost(true);
      onError(String(e));
    }
  }

  useEffect(() => {
    const t = new Terminal({ fontFamily: "Menlo, monospace", fontSize: 13 });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    term.current = t;
    fit.current = f;
    t.onData((data) => invoke("session_write", { id, data }).catch((e) => onError(String(e))));
    const ro = new ResizeObserver(() => {
      f.fit();
      invoke("session_resize", { id, cols: t.cols, rows: t.rows }).catch(() => {});
    });
    ro.observe(host.current!);
    attach();
    return () => {
      ro.disconnect();
      invoke("session_detach", { id }).catch(() => {});
      t.dispose(); // leaves the session running
    };
  }, [id]);

  return (
    <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      {lost && (
        <div style={{ position: "absolute", inset: 0, background: "var(--ink-a18)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div role="alert" className="card card--pad" style={{ maxWidth: 320, gap: 12, alignItems: "flex-start" }}>
            <b>Lost the terminal</b>
            <span className="small">The session ended, or Rinne lost its connection. Your session keeps running if it was still working.</span>
            <button className="btn btn--primary btn--sm" onClick={attach}>Reconnect</button>
          </div>
        </div>
      )}
    </div>
  );
}
