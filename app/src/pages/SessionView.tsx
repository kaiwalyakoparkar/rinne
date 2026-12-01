import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

type SessionEvent = { type: "Data"; b64: string } | { type: "Closed" };
const decode = (b64: string) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };

/** Claude Code's "trust this folder?" question for a new copy (activity "trust"), answered Yes only on this click. */
export function TrustCard({ id, copy, onError }: { id: string; copy: string; onError: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="card card--attn card--pad trust-card" style={{ gap: 8, alignItems: "flex-start" }}>
      <b>Claude Code asks whether to trust this folder</b>
      <span className="mono small" style={{ wordBreak: "break-all" }}>{copy}</span>
      <span className="small">This is Rinne's own copy of the repo you added, so Claude Code has not seen it before. Trusting it lets Claude Code read, edit and run files there.</span>
      {/* App.tsx clears the "needs you" counts on this event, without waiting for its next poll. */}
      <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => { setBusy(true); invoke("session_trust", { id }).then(() => window.dispatchEvent(new CustomEvent("rinne-trusted", { detail: id })), (e) => { setBusy(false); onError(String(e)); }); }}>{busy ? "Continuing…" : "Trust and continue"}</button>
    </div>
  );
}

/** A file path in terminal text, with an optional :line: `src/a.rs:12`, `./x.md`, `/Users/me/y.ts`, `a.py:3:1`. */
export const PATH = /(?<![\w/.:@-])((?:\.{0,2}\/)?(?:[\w@.+-]+\/)+[\w@.+-]*\w|[\w@+-][\w@.+-]*\.[A-Za-z]\w{0,7}(?=:\d))(?::(\d+)(?::\d+)?)?/g;

/** Open terminals. The self-test reads their screens from here: xterm draws on animation frames, which macOS pauses
 * while the window is covered, so the drawn rows can lag behind what the terminal holds. */
export const liveTerms = new Set<Terminal>();

export default function SessionView({ id, onError }: { id: string; onError: (msg: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [lost, setLost] = useState(false);

  /** Type here at once after opening, Resume, Reconnect or Trust and continue: take focus unless you are in a field
   * or a dialog (the palette, New session…). A click on a button leaves focus on that button, so that counts as free. */
  const focusIfFree = () => {
    const a = document.activeElement;
    const free = !a || a === document.body || a.tagName === "BUTTON" || a.tagName === "A" || !!host.current?.contains(a);
    if (free && !a?.closest?.("[role=dialog]") && !document.querySelector("[role=dialog]")) term.current?.focus();
  };

  /** Tell hc the terminal's size: only when it changed, and one call at a time, so a slow call can't land after a newer one. */
  const size = useRef({ sent: "", busy: false });
  async function syncSize() {
    const t = term.current!, s = size.current;
    if (s.busy) return;
    s.busy = true;
    for (let now; (now = `${t.cols}x${t.rows}`) !== s.sent; ) {
      s.sent = now;
      await invoke("session_resize", { id, cols: t.cols, rows: t.rows }).catch(() => {});
    }
    s.busy = false;
  }

  async function attach() {
    const t = term.current!;
    fit.current!.fit();
    const at = `${t.cols}x${t.rows}`;
    const ch = new Channel<SessionEvent>();
    ch.onmessage = (ev) => {
      if (ev.type === "Data") t.write(decode(ev.b64));
      else setLost(true);
    };
    try {
      await invoke("session_attach", { id, cols: t.cols, rows: t.rows, onEvent: ch });
      setLost(false);
      size.current.sent = at; // a resize while attaching was lost: send it now
      syncSize();
      focusIfFree();
    } catch (e) {
      setLost(true);
      onError(String(e));
    }
  }

  useEffect(() => {
    // A thin scrollbar: fit() keeps its width free on the right (14px by default).
    const t = new Terminal({ fontFamily: "Menlo, monospace", fontSize: 13, overviewRuler: { width: 6 }, theme: { overviewRulerBorder: "#00000000" } });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    term.current = t;
    liveTerms.add(t);
    fit.current = f;
    // Paths printed here open in Rinne's file panel (pages/project/Files.tsx), which checks them. Only a file that is
    // there is underlined: asked once per text, and again after a while, since sessions make and remove files.
    const asked = new Map<string, { at: number; there: boolean | null; is: Promise<boolean> }>();
    const isFile = (text: string) => {
      const c = asked.get(text);
      if (c && Date.now() - c.at < (c.there === false ? 10e3 : 60e3)) return c.is;
      if (asked.size > 500) asked.clear();
      const e = { at: Date.now(), there: null as boolean | null, is: Promise.resolve(false) };
      e.is = invoke("project_locate", { term: id, text }).then((p) => !!p, () => false).then((b) => (e.there = b));
      asked.set(text, e);
      return e.is;
    };
    // ponytail: one row at a time; a path that wraps over two rows is not a link.
    const links = t.registerLinkProvider({
      provideLinks(y, done) {
        const row = t.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
        const found = [...row.matchAll(PATH)].slice(0, 20);
        if (!found.length) return done(undefined);
        Promise.all(found.map((m) => isFile(m[1]))).then((there) => done(found.filter((_, i) => there[i]).map((m) => {
          const x = m.index + 1;
          return { text: m[0], range: { start: { x, y }, end: { x: x + m[0].length - 1, y } }, activate: () => window.dispatchEvent(new CustomEvent("rinne-open-file", { detail: { term: id, text: m[1], line: m[2] ? Number(m[2]) : undefined } })) };
        })));
      },
    });
    t.onData((data) => invoke("session_write", { id, data }).catch((e) => onError(String(e))));
    // The browser calls this at most once per frame, so dragging a divider fits once per frame.
    const ro = new ResizeObserver(() => { f.fit(); syncSize(); });
    ro.observe(host.current!);
    attach();
    const trusted = (e: Event) => { if ((e as CustomEvent<string>).detail === id) focusIfFree(); };
    window.addEventListener("rinne-trusted", trusted);
    return () => {
      window.removeEventListener("rinne-trusted", trusted);
      ro.disconnect();
      links.dispose();
      invoke("session_detach", { id }).catch(() => {});
      liveTerms.delete(t);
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
