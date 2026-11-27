import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

type SessionEvent = { type: "Data"; bytes: number[] } | { type: "Closed" };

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
      if (ev.type === "Data") t.write(new Uint8Array(ev.bytes));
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
        <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.6)", color: "#fff",
                      display: "flex", gap: 12, alignItems: "center", justifyContent: "center" }}>
          The session ended, or Rinne lost its connection. <button className="btn btn--secondary btn--sm" onClick={attach}>Reconnect</button>
        </div>
      )}
    </div>
  );
}
