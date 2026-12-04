import { KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import { pick } from "../../pick";
import { icons } from "../../shell/Shell";
import type { SessInfo, WsInfo } from "../Sessions";
import { branchOk } from "./term";
import { freeName, suggestName } from "./suggest";
import { t } from "../../i18n";
import { oneAtATime } from "../bots/send";

/** Mirrors StartOpts in src-tauri/src/sessions.rs, which checks every value again. */
export type StartOpts = { kind: string; model: string; effort: string; mode: string; add_dirs: string[]; chrome: boolean | null; pre: string; prompt: string; track: string; branch: string };
export const NO_OPTS: StartOpts = { kind: "", model: "", effort: "", mode: "", add_dirs: [], chrome: null, pre: "", prompt: "", track: "", branch: "" };
type Defaults = { project: StartOpts | null; global: StartOpts | null; session: StartOpts | null };

export const MODELS = [["", t("Default")], ["opus", t("Opus")], ["sonnet", t("Sonnet")], ["haiku", t("Haiku")]];
export const MODES = [["", t("Default")], ["plan", t("Plan first")], ["acceptEdits", t("Accept edits")], ["auto", t("Auto")], ["dontAsk", t("Don’t ask (refuse instead)")]];
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"].map((v) => [v, v || t("Default")]);
/** The terminal engine takes 32 characters for `<project>--<session>`. */
export const nameRoom = (slug: string) => Math.max(1, 32 - slug.length - 2);

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const label = (list: string[][], v: string) => list.find(([k]) => k === v)?.[1] ?? v;
/** A textarea one line high that grows with what is typed (up to its CSS max-height). */
const grow = (el: HTMLTextAreaElement | null) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight + 2}px`; } };

/** A native select drawn as a chip, "Model  Default ⌄": the keyboard works as on any select. */
function Chip({ name, value, list, onChange }: { name: string; value: string; list: string[][]; onChange: (v: string) => void }) {
  return (
    <label className="ns-chip"><span aria-hidden="true">{name}</span>
      <select aria-label={name} value={value} onChange={(e) => onChange(e.target.value)}>
        {list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{!list.some(([v]) => v === value) && <option value={value}>{value}</option>}
      </select>{icons.down}
    </label>
  );
}

/** New session, or with `resume` Resume with options…: one popover that drops from the + it was opened with
 * (`place` "list": in the sessions list, under its header) or floats under `anchor` (default: the top bar's New
 * session button). Its errors show in it, not in the app's banner. */
export function NewSession({ ws, track, prompt = "", resume, place, anchor, onClose, onStarted }: { ws: WsInfo; track: string; prompt?: string; resume?: SessInfo; place: "list" | "float"; anchor?: HTMLElement | null; onClose: () => void; onStarted: (term: string) => void }) {
  /** What was typed as the name; null = the name follows the first message (suggestName). */
  const [typed, setTyped] = useState<string | null>(null);
  const [o, setO] = useState<StartOpts>({ ...NO_OPTS, track, prompt });
  const set = (p: Partial<StartOpts>) => setO((x) => ({ ...x, ...p }));
  const [d, setD] = useState<Defaults | null>(null);
  const [open, setOpen] = useState(!!resume);
  const [more, setMore] = useState(false);
  const [dir, setDir] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pos, setPos] = useState<{ top?: number; left?: number; maxHeight?: number; notch: number | null }>({ notch: null });
  const box = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), msg = useRef<HTMLTextAreaElement>(null);
  const back = useRef(document.activeElement as HTMLElement | null), hang = useRef<HTMLElement | null>(null), busyNow = useRef(false), pen = useRef<CanvasRenderingContext2D | null>(null);
  busyNow.current = busy;
  useEffect(() => {
    invoke<Defaults>("session_defaults_get", { slug: ws.slug, name: resume?.name ?? null }).then((x) => {
      setD(x);
      const from = (resume ? x?.session : x?.project ?? x?.global) ?? {};
      setO((cur) => ({ ...NO_OPTS, ...from, prompt: cur.prompt, track: cur.track, branch: cur.branch }));
    }).catch(() => {});
  }, []);
  const room = nameRoom(ws.slug);
  const names = ws.sessions.map((s) => s.name);
  const name = typed ?? suggestName(o.prompt, names, room);
  const taken = !resume && names.includes(name); // the backend checks again: it has the last word
  const nameOk = /^[a-z0-9][a-z0-9-]*$/.test(name) && name.length <= room && !name.startsWith("bot-") && !taken;
  const valid = !!resume || (nameOk && branchOk(o.branch));
  const shell = (resume ? resume.kind : o.kind) === "shell";
  const pre = o.pre.trim() === "" || /^[A-Za-z0-9@%+=:,./_ -]+$/.test(o.pre);
  const problem = err || (!resume && name && !nameOk ? (taken ? t("{name} is taken. Try {next}.", { name: name, next: freeName(name, names, room) }) : name.startsWith("bot-") ? t("Names starting with bot- are kept for bots.") : name.length > room ? t("At most {room} characters in {slug}.", { room: room, slug: ws.slug }) : t("Lowercase letters, digits and dashes.")) : "")
    || (!resume && !branchOk(o.branch) ? t("Not a branch name git takes. Use letters, digits and - _ . /, like fix/upload-crash.") : "");

  // Hang from the anchor: in the list, only the notch moves; floating, the popover sits under its anchor (the top bar's
  // New session button unless given), or under the top centre of the page when that is not on screen.
  useLayoutEffect(() => {
    const el = box.current!;
    const put = () => {
      const a = anchor ?? (place === "float" ? document.querySelector<HTMLElement>("[data-ns-anchor]") : null);
      const r = a?.getBoundingClientRect();
      const seen = !!r && r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
      hang.current = seen ? a! : null;
      const w = el.offsetWidth, at = (x: number) => Math.min(Math.max(x, 22), w - 22);
      if (place === "list") return setPos({ notch: seen ? at(r!.left + r!.width / 2 - el.getBoundingClientRect().left) : null });
      if (seen) { const mid = r!.left + r!.width / 2, left = Math.min(Math.max(mid - w / 2, 8), innerWidth - w - 8); return setPos({ top: r!.bottom + 10, left, maxHeight: innerHeight - r!.bottom - 22, notch: at(mid - left) }); }
      const c = document.querySelector(".sx-main")?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, 0);
      setPos({ top: c.top + 12, left: Math.max(8, c.left + (c.width - w) / 2), notch: null });
    };
    put();
    if (resume && !shell) msg.current?.focus({ preventScroll: true });
    else if (!resume) { field.current?.focus({ preventScroll: true }); if (typed === null) field.current?.select(); }
    if (!still()) el.animate(drop(el), { duration: 180, easing: "cubic-bezier(.16,1,.3,1)" });
    addEventListener("resize", put);
    return () => removeEventListener("resize", put);
  }, []);
  /** The drop: in the list it also opens room for itself, so the list below slides down with it. */
  const drop = (el: HTMLElement): Keyframe[] => [
    { opacity: 0, transform: "translateY(-8px) scale(.96)", ...(place === "list" ? { marginBottom: `${-el.offsetHeight - 6}px` } : {}) },
    { opacity: 1, transform: "none", ...(place === "list" ? { marginBottom: "8px" } : {}) },
  ];
  // Click outside closes; the buttons that open it toggle it themselves (data-ns-toggle). Not while it starts.
  useEffect(() => {
    const f = (e: PointerEvent) => { const n = e.target as Element; if (!busyNow.current && !box.current?.contains(n) && !(!resume && n.closest?.("[data-ns-toggle]"))) onClose(); };
    document.addEventListener("pointerdown", f, true);
    return () => document.removeEventListener("pointerdown", f, true);
  }, []);
  const close = () => { onClose(); const b = back.current; (b && b !== document.body && b.isConnected ? b : hang.current ?? anchor)?.focus(); };

  const once = useRef(oneAtATime()).current; // Enter twice: one session, one first message
  const start = () => once(async () => {
    if (busyNow.current || !valid || !pre) return;
    setBusy(true); busyNow.current = true; setErr("");
    try {
      const term = resume
        ? await invoke<string>("session_resume", { slug: ws.slug, name: resume.name, opts: o })
        : await invoke<string>("session_new", { slug: ws.slug, name, opts: o });
      const el = box.current;
      if (el && !still()) await el.animate(drop(el).reverse(), { duration: 160, easing: "cubic-bezier(.7,0,.84,0)", fill: "forwards" }).finished.catch(() => {});
      onStarted(term);
    } catch (e) {
      setErr(failed(resume ? `resume ${resume.name}` : t("start the session"), e)); setBusy(false);
    }
  });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !busyNow.current) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.metaKey || e.target === field.current)) { e.preventDefault(); start(); }
  };
  const addDir = (p: string) => { const v = p.trim(); if (v && !o.add_dirs.includes(v)) set({ add_dirs: [...o.add_dirs, v] }); setDir(""); };
  const saveDefaults = (v: StartOpts | null) => invoke("session_defaults_set", { slug: ws.slug, opts: v })
    .then(() => { setD((x) => x && { ...x, project: v }); setSaved(v ? t("Saved. New sessions in this project start with these.") : t("This project uses your general defaults again.")); })
    .catch((e) => setErr(failed(t("save the defaults"), e)));

  /** Only what differs from the defaults: "Opus · high effort"; nothing when all are default. */
  const mid = shell ? "" : [o.model && label(MODELS, o.model), o.effort && t("{effort} effort", { effort: o.effort }), o.mode && label(MODES, o.mode)].filter(Boolean).join(" · ");
  const dot = <span className="ns-dot" aria-hidden="true">·</span>;
  const suggested = !resume && typed === null && !!name;
  // The name fits its field: 24px, down to 17px for a long one (14px for the hint in a long language). Also sizes the
  // mark behind a suggested name.
  useLayoutEffect(() => {
    const f = field.current;
    if (!f) return;
    const c = (pen.current ??= document.createElement("canvas").getContext("2d"));
    if (!c) return;
    c.font = "600 24px Manrope, system-ui, sans-serif";
    const v = name || f.placeholder, w = Math.max(1, c.measureText(v).width - 0.36 * v.length), px = Math.max(name ? 17 : 14, Math.min(24, Math.floor((24 * f.clientWidth) / w)));
    f.style.fontSize = `${px}px`;
    f.style.setProperty("--sug-w", `${Math.ceil((w * px) / 24) + 4}px`);
  }, [name, busy]);
  const go = (
    <button type="button" className="ns-go" disabled={!busy && (!valid || !pre)} aria-busy={busy || undefined} aria-label={resume ? t("Resume") : t("Start session")} title={resume ? t("Resume") : t("Start session · Enter")} onClick={start}>
      {busy ? <svg className="ns-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9" /></svg> : icons.enter}{resume && <span>{t("Resume")}</span>}
    </button>
  );
  return (
    <div ref={box} role="dialog" aria-modal="false" aria-label={resume ? t("Resume {name} with options", { name: resume.name }) : t("New session in {slug}", { slug: ws.slug })}
      className={`ns ns--${place}`} data-set={open || undefined} onKeyDown={keys}
      style={{ top: pos.top, left: pos.left, maxHeight: pos.maxHeight, transformOrigin: pos.notch == null ? "50% 0" : `${pos.notch}px 0` }}>
      {pos.notch != null && <span className="ns-notch" style={{ left: pos.notch }} aria-hidden="true" />}
      <div className={`ns-field${resume ? " ns-field--still" : ""}`}>
        {resume ? <span className="ns-name sx-trunc">{resume.name}</span>
          : <input ref={field} className={suggested ? "ns-name ns-name--sug" : "ns-name"} aria-label={t("Name")} aria-invalid={!!problem || undefined} aria-describedby="ns-sub" value={name} placeholder={t("Session name")} readOnly={busy} spellCheck={false} autoComplete="off" autoCapitalize="off"
              onChange={(e) => { setTyped(e.target.value.toLowerCase().replace(/ /g, "-")); setErr(""); }} onFocus={(e) => typed === null && e.target.select()} />}
        {go}
      </div>
      <div className="ns-quiet">
        {/* One line: agent · what differs from the defaults (cut short with …) · gear. Open, the chips say it all: only the gear. */}
        <button type="button" className="ns-line" aria-expanded={open} aria-controls="ns-set" aria-label={open ? t("Agent, model and more") : undefined} title={t("Agent, model and more")} onClick={() => setOpen(!open)}>
          {!open && <>{shell ? <span className="mono" aria-hidden="true">&gt;_</span> : <span className="sx-agent" aria-hidden="true">✳</span>}
            <span className="ns-l1">{shell ? t("Plain terminal") : t("Claude Code")}</span>{mid && <>{dot}<span className="ns-mid">{mid}</span></>}{dot}</>}{icons.gear}
        </button>
        {(problem || !open) && <p id="ns-sub" className={`ns-sub${problem ? " ns-bad" : ""}`}>
          {problem || <>{icons.git}<span className="mono sx-trunc">{resume ? resume.branch ?? `rinne/${resume.name}` : o.branch || `rinne/${name || "…"}`}</span>{track && <span className="sx-trunc">· {t("Track")} <span className="mono">{track}</span></span>}</>}
        </p>}
        {!open && !shell && o.prompt && <p className="ns-sub ns-quote sx-trunc" title={o.prompt}>“{o.prompt}”</p>}
      </div>
      <div id="ns-set" className="ns-set" inert={!open}>
        <div className="ns-setin">
          <div className="ns-chips">
            {!resume && <Chip name={t("Agent")} value={o.kind} list={[["", t("Claude Code")], ["shell", t("Plain terminal")]]} onChange={(kind) => set({ kind })} />}
            {!shell && <Chip name={t("Model")} value={o.model} list={MODELS} onChange={(model) => set({ model })} />}
            {!shell && <Chip name={t("Effort")} value={o.effort} list={EFFORTS} onChange={(effort) => set({ effort })} />}
          </div>
          {!resume && <>
            <div className="ns-row">
              <span className="ns-ico" aria-hidden="true">{icons.git}</span>
              <input className="ns-in mono" aria-label={t("Branch")} aria-describedby="ns-sub" aria-invalid={!branchOk(o.branch) || undefined} value={o.branch} placeholder={`rinne/${name || "…"}`} spellCheck={false} autoComplete="off" onChange={(e) => set({ branch: e.target.value.trim() })} />
            </div>
          </>}
          {shell ? <p className="ns-help">{t("A terminal in this session’s own copy of the repo. Nothing in it goes through Rinne’s approvals: you type every command yourself.")}</p> : <>
            <textarea ref={(el) => { msg.current = el; grow(el); }} className="ns-in ns-msg" rows={1} aria-label={resume ? t("Say something first (optional)") : t("First message (optional)")} placeholder={resume ? t("Say something first (optional)") : t("What should it do? (optional)")}
              value={o.prompt} onChange={(e) => { set({ prompt: e.target.value }); if (typed === "") setTyped(null); }} />
            <button type="button" className="ns-more" aria-expanded={more} onClick={() => setMore(!more)}>{icons.down}{t("More options")}</button>
            {more && <div className="ns-moreset">
              <div className="ns-chips">
                <Chip name={t("Permission mode")} value={o.mode} list={MODES} onChange={(mode) => set({ mode })} />
                <Chip name={t("Chrome")} value={o.chrome == null ? "" : String(o.chrome)} list={[["", t("Default")], ["true", t("On")], ["false", t("Off")]]} onChange={(v) => set({ chrome: v === "" ? null : v === "true" })} />
              </div>
              <p className="ns-help">{t("Whatever the mode, calls that leave the session’s own copy still wait in Rinne’s Inbox.")}</p>
              <span className="ns-lab">{t("Extra folders")}</span>
              {o.add_dirs.map((p) => <div key={p} className="ns-row"><span className="mono sx-trunc" title={p} style={{ flex: 1, minWidth: 0 }}>{p}</span><button type="button" className="btn--icon ns-x" aria-label={t("Remove {p}", { p: p })} onClick={() => set({ add_dirs: o.add_dirs.filter((x) => x !== p) })}>{icons.close}</button></div>)}
              <div className="ns-row">
                <input className="ns-in mono" aria-label={t("Folder path")} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="/path/to/folder" spellCheck={false} onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey) { e.preventDefault(); addDir(dir); } }} />
                <button type="button" className="btn btn--secondary btn--sm" disabled={!dir.trim()} onClick={() => addDir(dir)}>{t("Add")}</button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => pick("folder", t("Choose a folder Claude Code may also use")).then((p) => p && addDir(p)).catch(() => {})}>{t("Choose…")}</button>
              </div>
              <p className="ns-help">{t("Claude Code may read these too. Changes there wait for your approval.")}</p>
              <label className="ns-row"><span className="ns-lab">{t("Command before claude")}</span><input className="ns-in mono" aria-invalid={!pre || undefined} value={o.pre} onChange={(e) => set({ pre: e.target.value })} placeholder="aws-vault exec work --" spellCheck={false} /></label>
              {!pre && <p className="ns-help ns-bad">{t("Plain words only: letters, digits and @ % + = : , . / _ -")}</p>}
              {!resume && <div className="ns-row" style={{ flexWrap: "wrap" }}>
                <button type="button" className="btn btn--secondary btn--sm" disabled={!pre} onClick={() => saveDefaults({ ...o, kind: "", prompt: "", track: "", branch: "" })}>{t("Use as this project’s defaults")}</button>
                {d?.project && <button type="button" className="btn btn--ghost btn--sm" onClick={() => saveDefaults(null)}>{t("Clear them")}</button>}
                <span className="small" role="status">{saved}</span>
              </div>}
            </div>}
          </>}
        </div>
      </div>
    </div>
  );
}
