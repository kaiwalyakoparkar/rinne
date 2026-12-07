import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { failed } from "../api";
import { inside, useFileDrop } from "../drop";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { base64, findAll, stepTo, typedPath } from "./sessions/term";
import { t } from "../i18n";

type SessionEvent = { type: "Data"; b64: string } | { type: "Closed" };
const decode = (b64: string) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };

/** Claude Code's "trust this folder?" question for a new copy (activity "trust"), answered Yes only on this click. */
export function TrustCard({ id, copy, onError }: { id: string; copy: string; onError: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="card card--attn card--pad trust-card" style={{ gap: 8, alignItems: "flex-start" }}>
      <b>{t("Claude Code asks whether to trust this folder")}</b>
      <span className="mono small" style={{ wordBreak: "break-all" }}>{copy}</span>
      <span className="small">{t("This is Rinne's own copy of the repo you added, so Claude Code has not seen it before. Trusting it lets Claude Code read, edit and run files there.")}</span>
      {/* App.tsx clears the "needs you" counts on this event, without waiting for its next poll. */}
      <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => { setBusy(true); invoke("session_trust", { id }).then(() => window.dispatchEvent(new CustomEvent("rinne-trusted", { detail: id })), (e) => { setBusy(false); onError(String(e)); }); }}>{busy ? t("Continuing…") : t("Trust and continue")}</button>
    </div>
  );
}

/** A session's pane. Files dropped on it (drop.ts: the app keeps their paths) are copied to the project's added files
 * and their paths typed into the prompt. While the pane says "Starting…" (`known` false) the drop waits for the
 * session; while it shows the trust question (`ready` false) the paths wait for the answer, so they never answer it. */
export function DropPane({ id, known, ready, files, onError, className, children }: { id: string; known: boolean; ready: boolean; files: boolean; onError: (msg: string) => void; className?: string; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [ids, setIds] = useState<number[]>([]);
  const [typed, setTyped] = useState<string[]>([]);
  const lost = () => onError(t("Rinne did not get the dropped files. Drop them again."));
  const fail = (e: unknown) => onError(failed(t("attach the dropped files"), e));
  const over = useFileDrop(() => files, (p) => !!el.current && inside(el.current.getBoundingClientRect(), p) && !document.querySelector("[role=dialog]"), (n) => setIds((q) => [...q, n]), lost);
  useEffect(() => {
    if (!known || !ids.length) return;
    setIds([]);
    for (const n of ids) invoke<string[]>("session_add_dropped", { term: id, id: n }).then((l) => l.length ? setTyped((q) => [...q, ...l]) : lost(), fail);
  }, [known, ids]);
  useEffect(() => {
    if (!ready || !typed.length) return;
    setTyped([]);
    invoke("session_write", { id, data: typed.map((p) => `${typedPath(p)} `).join("") }).then(() => el.current?.querySelector<HTMLElement>(".xterm-helper-textarea")?.focus(), fail);
  }, [ready, typed]);
  return (
    <div ref={el} className={className} style={{ position: "relative" }}>
      {children}
      {!ready && ids.length + typed.length > 0 && <p className="small" role="status" style={{ padding: "4px 12px" }}>{t("The dropped files are added once the session is ready.")}</p>}
      {over && <div className="tf-drop" role="status"><span>{t("Drop to attach")}</span></div>}
    </div>
  );
}

/** A file path in terminal text, with an optional :line: `src/a.rs:12`, `./x.md`, `/Users/me/y.ts`, `a.py:3:1`. */
export const PATH = /(?<![\w/.:@-])((?:\.{0,2}\/)?(?:[\w@.+-]+\/)+[\w@.+-]*\w|[\w@+-][\w@.+-]*\.[A-Za-z]\w{0,7}(?=:\d))(?::(\d+)(?::\d+)?)?/g;

/** Open terminals. The self-test reads their screens from here: xterm draws on animation frames, which macOS pauses
 * while the window is covered, so the drawn rows can lag behind what the terminal holds. */
export const liveTerms = new Set<Terminal>();

/** The app's own mono (bundled, styles/base.css), as everywhere else in Rinne; Menlo for signs its subsets leave out.
 * Loaded on first use, not at import: in dev the stylesheet that declares it arrives after this module. */
const MONO = "'JetBrains Mono', Menlo, monospace";
let mono: Promise<unknown> | undefined;
const monoReady = () => (mono ??= Promise.all(["400", "700"].map((w) => document.fonts.load(`${w} 13px 'JetBrains Mono'`))).catch(() => {}));

/** `files`: a file dropped on it, or a picture pasted, is copied to the project's added files and its path typed into
 * the prompt, never sent by itself (project sessions only; bots have their own attachments). */
export default function SessionView({ id, onError, files }: { id: string; onError: (msg: string) => void; files?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!files) return;
    const add = (a: { name: string; data: string }) => invoke<string>("session_add_file", { term: id, name: a.name, data: a.data })
      .then((p) => invoke("session_write", { id, data: `${typedPath(p)} ` })).then(() => term.current?.focus())
      .catch((e) => onError(failed(`add ${a.name}`, e)));
    const paste = (e: ClipboardEvent) => {
      const pic = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (!pic || e.clipboardData?.getData("text/plain")) return; // text pastes as text
      e.preventDefault(); e.stopPropagation();
      pic.arrayBuffer().then((b) => add({ name: pic.name && pic.name !== "image.png" ? pic.name : `pasted ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".")}.${pic.type.split("/")[1] || "png"}`, data: base64(b) }));
    };
    const el = box.current!;
    el.addEventListener("paste", paste, true);
    return () => el.removeEventListener("paste", paste, true);
  }, [id, files]);
  /** Find in the terminal (⌘F): what is looked for, how many matches, and which one is selected (1-based). */
  const [find, setFind] = useState<{ q: string; n: number; at: number } | null>(null);
  const findBox = useRef<HTMLInputElement>(null);
  const openFind = () => { setFind((f) => f ?? { q: "", n: 0, at: 0 }); requestAnimationFrame(() => findBox.current?.select()); };
  const closeFind = () => { setFind(null); term.current?.clearSelection(); term.current?.focus(); };
  /** Select a match: `step` 0 = the newest (for a new text), 1 = next, -1 = previous, wrapping around. */
  function search(q: string, step: 0 | 1 | -1) {
    const t = term.current;
    if (!t) return;
    const hits = findAll(t, q);
    if (!hits.length) { t.clearSelection(); setFind({ q, n: 0, at: 0 }); return; }
    const i = stepTo(find?.at ?? 0, hits.length, step);
    const [y, x] = hits[i - 1];
    t.select(x, y, q.length);
    t.scrollToLine(Math.max(0, y - Math.floor(t.rows / 2)));
    setFind({ q, n: hits.length, at: i });
  }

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

  // Open only once the app's mono is in: xterm measures its cells when it opens and never again on its own.
  useEffect(() => {
    let gone = false, close: (() => void) | undefined;
    monoReady().then(() => { if (!gone) close = openTerm(); });
    return () => { gone = true; close?.(); };
  }, [id]);

  function openTerm() {
    // A thin scrollbar: fit() keeps its width free on the right (14px by default).
    const t = new Terminal({ fontFamily: MONO, fontWeight: "400", fontWeightBold: "700", fontSize: 13, overviewRuler: { width: 6 }, theme: { overviewRulerBorder: "#00000000" } });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    // WebGL draws block and box characters itself, so they fill the row: with Menlo's own glyphs (the default DOM
    // renderer) the Claude Code logo gets a stripe under every row. No WebGL, or its context lost: back to DOM.
    try { const gl = new WebglAddon(); gl.onContextLoss(() => gl.dispose()); t.loadAddon(gl); } catch {}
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
    // ⌘F belongs to Find here, not to the program in the terminal.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f") { e.preventDefault(); openFind(); return false; }
      return true;
    });
    t.onData((data) => invoke("session_write", { id, data }).catch((e) => onError(String(e))));
    // The browser calls this at most once per frame, so dragging a divider fits once per frame.
    const ro = new ResizeObserver(() => { f.fit(); syncSize(); });
    ro.observe(host.current!);
    attach();
    const trusted = (e: Event) => { if ((e as CustomEvent<string>).detail === id) focusIfFree(); };
    window.addEventListener("rinne-trusted", trusted);
    // New terminal colours (prefs.ts): attach again, so hc passes them on and Claude Code switches light or dark.
    window.addEventListener("rinne-term-look", attach);
    return () => {
      window.removeEventListener("rinne-trusted", trusted);
      window.removeEventListener("rinne-term-look", attach);
      ro.disconnect();
      links.dispose();
      invoke("session_detach", { id }).catch(() => {});
      liveTerms.delete(t);
      t.dispose(); // leaves the session running
    };
  }

  return (
    <div ref={box} style={{ position: "relative", flex: 1, minHeight: 0 }}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      {find && (
        <form role="search" aria-label={t("Find in the terminal")} className="tf-find" onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            const k = e.key.toLowerCase();
            if (e.key === "Escape") { e.preventDefault(); closeFind(); }
            else if (e.key === "Enter" || (e.metaKey && k === "g")) { e.preventDefault(); search(find.q, e.shiftKey ? -1 : 1); }
            else if (e.metaKey && k === "f") { e.preventDefault(); findBox.current?.select(); }
          }}>
          <input ref={findBox} className="input" aria-label={t("Text to find")} placeholder={t("Find")} value={find.q} onChange={(e) => search(e.target.value, 0)} />
          <span className="small tf-count" role="status" aria-live="polite">{!find.q ? "" : find.n ? `${find.at} of ${find.n}` : t("No match")}</span>
          <button type="button" className="btn--icon" aria-label={t("Previous match")} title={t("Previous · ⇧↵")} disabled={!find.n} onClick={() => search(find.q, -1)}>↑</button>
          <button type="button" className="btn--icon" aria-label={t("Next match")} title={t("Next · ↵")} disabled={!find.n} onClick={() => search(find.q, 1)}>↓</button>
          <button type="button" className="btn--icon" aria-label={t("Close find")} title={t("Close · esc")} onClick={closeFind}>✕</button>
        </form>
      )}
      {lost && (
        <div style={{ position: "absolute", inset: 0, background: "var(--ink-a18)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div role="alert" className="card card--pad" style={{ maxWidth: 320, gap: 12, alignItems: "flex-start" }}>
            <b>{t("Lost the terminal")}</b>
            <span className="small">{t("The session ended, or Rinne lost its connection. Your session keeps running if it was still working.")}</span>
            <button className="btn btn--primary btn--sm" onClick={attach}>{t("Reconnect")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
