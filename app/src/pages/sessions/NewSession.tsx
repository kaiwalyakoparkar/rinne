import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import { pick } from "../../pick";
import { icons } from "../../shell/Shell";
import type { SessInfo, WsInfo } from "../Sessions";
import { branchOk } from "./term";
import { t } from "../../i18n";
import { oneAtATime } from "../bots/send";

/** Mirrors StartOpts in src-tauri/src/sessions.rs, which checks every value again. */
export type StartOpts = { kind: string; model: string; effort: string; mode: string; add_dirs: string[]; chrome: boolean | null; pre: string; prompt: string; track: string; branch: string };
export const NO_OPTS: StartOpts = { kind: "", model: "", effort: "", mode: "", add_dirs: [], chrome: null, pre: "", prompt: "", track: "", branch: "" };
type Defaults = { project: StartOpts | null; global: StartOpts | null; session: StartOpts | null };

export const MODELS = [["", t("Default")], ["opus", t("Opus")], ["sonnet", t("Sonnet")], ["haiku", t("Haiku")]];
export const MODES = [["", t("Default")], ["plan", t("Plan first")], ["acceptEdits", t("Accept edits")], ["auto", t("Auto")], ["dontAsk", t("Don’t ask (refuse instead)")]];
/** The terminal engine takes 32 characters for `<project>--<session>`. */
export const nameRoom = (slug: string) => Math.max(1, 32 - slug.length - 2);

/** New session, or with `resume` Resume with options…: the same form. */
export function NewSession({ ws, track, prompt = "", resume, onClose, onStarted, onError }: { ws: WsInfo; track: string; prompt?: string; resume?: SessInfo; onClose: () => void; onStarted: (term: string) => void; onError: (m: string) => void }) {
  const [name, setName] = useState("");
  const [o, setO] = useState<StartOpts>({ ...NO_OPTS, track, prompt });
  const set = (p: Partial<StartOpts>) => setO((x) => ({ ...x, ...p }));
  const [d, setD] = useState<Defaults | null>(null);
  const [more, setMore] = useState(false);
  const [dir, setDir] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    invoke<Defaults>("session_defaults_get", { slug: ws.slug, name: resume?.name ?? null }).then((x) => {
      setD(x);
      const from = (resume ? x?.session : x?.project ?? x?.global) ?? {};
      setO((cur) => ({ ...NO_OPTS, ...from, prompt: cur.prompt, track: cur.track, branch: cur.branch }));
    }).catch(() => {});
  }, []);
  const room = nameRoom(ws.slug);
  const valid = !!resume || (/^[a-z0-9][a-z0-9-]*$/.test(name) && name.length <= room && !name.startsWith("bot-") && branchOk(o.branch));
  const shell = (resume ? resume.kind : o.kind) === "shell";
  const pre = o.pre.trim() === "" || /^[A-Za-z0-9@%+=:,./_ -]+$/.test(o.pre);
  const once = useRef(oneAtATime()).current; // Enter twice: one session, one first message
  const start = () => once(async () => {
    if (!valid || !pre) return;
    setBusy(true);
    try {
      onStarted(resume
        ? await invoke<string>("session_resume", { slug: ws.slug, name: resume.name, opts: o })
        : await invoke<string>("session_new", { slug: ws.slug, name, opts: o }));
    } catch (e) { onError(failed(resume ? `resume ${resume.name}` : t("start the session"), e)); } finally { setBusy(false); }
  });
  const addDir = (p: string) => { const v = p.trim(); if (v && !o.add_dirs.includes(v)) set({ add_dirs: [...o.add_dirs, v] }); setDir(""); };
  const saveDefaults = (v: StartOpts | null) => invoke("session_defaults_set", { slug: ws.slug, opts: v })
    .then(() => { setD((x) => x && { ...x, project: v }); setSaved(v ? t("Saved. New sessions in this project start with these.") : t("This project uses your general defaults again.")); })
    .catch((e) => onError(failed(t("save the defaults"), e)));
  const select = (label: string, k: "model" | "effort" | "mode", list: string[][]) => (
    <label className="field" style={{ flex: 1, minWidth: 0 }}>{label}<select className="input" value={o[k]} onChange={(e) => set({ [k]: e.target.value })}>
      {list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{!list.some(([v]) => v === o[k]) && <option value={o[k]}>{o[k]}</option>}</select></label>
  );
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ns-h" onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.key === "Enter" && (e.metaKey || (e.target as HTMLElement).id === "ns-name")) { e.preventDefault(); start(); } }}
      style={{ position: "fixed", inset: 0, background: "var(--ink-a18)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10, padding: 16 }}>
      <div className="card card--pad" style={{ width: "min(460px, 100%)", maxHeight: "100%", overflow: "auto", gap: 12 }}>
        <div className="row"><h2 id="ns-h" className="sx-trunc" style={{ minWidth: 0 }}>{resume ? t("Resume {name} with options", { name: resume.name }) : t("New session in {slug}", { slug: ws.slug })}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={onClose} aria-label={t("Close")}>✕</button></div>
        {!resume && <label className="field">{t("Name")}<input id="ns-name" className="input mono" autoFocus value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="upload-bug" />
          {name && !valid && <span className="small" style={{ color: "var(--danger)", fontWeight: 400 }}>{name.startsWith("bot-") ? t("Names starting with bot- are kept for bots.") : name.length > room ? t("At most {room} characters in {slug}.", { room: room, slug: ws.slug }) : t("Lowercase letters, digits and dashes.")}</span>}</label>}
        {!resume && <label className="field">{t("Branch")}<input className="input mono" value={o.branch} onChange={(e) => set({ branch: e.target.value.trim() })} placeholder={`rinne/${name || t("<name>")}`} aria-describedby="ns-branch" />
          <span id="ns-branch" className="small" style={{ fontWeight: 400, color: branchOk(o.branch) ? undefined : "var(--danger)" }}>{branchOk(o.branch) ? t("The git branch its copy works on. Empty = the name above, after rinne/.") : t("Not a branch name git takes. Use letters, digits and - _ . /, like fix/upload-crash.")}</span></label>}
        {!resume && <label className="field">{t("Agent")}<select className="input" value={o.kind} onChange={(e) => set({ kind: e.target.value })}><option value="">{t("Claude Code")}</option><option value="shell">{t("Plain terminal, no agent")}</option><option disabled>{t("Codex · planned")}</option></select></label>}
        {shell ? <span className="small">{t("A terminal in this session’s own copy of the repo. Nothing in it goes through Rinne’s approvals: you type every command yourself.")}</span> : <>
          <label className="field">{resume ? t("Say something first (optional)") : t("First message (optional)")}<textarea className="textarea" rows={2} value={o.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder={t("What should it do?")} /></label>
          <div className="row" style={{ gap: 12 }}>
            {select("Model", "model", MODELS)}
            {select("Effort", "effort", ["", "low", "medium", "high", "xhigh", "max"].map((v) => [v, v || t("Default")]))}
          </div>
          <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start", paddingLeft: 0 }} aria-expanded={more} onClick={() => setMore(!more)}>{more ? "▾" : "▸"} {" "}{t("More options")}</button>
          {more && <>
            <div className="row" style={{ gap: 12 }}>
              {select("Permission mode", "mode", MODES)}
              <label className="field" style={{ flex: 1, minWidth: 0 }}>{t("Chrome")}<select className="input" value={o.chrome == null ? "" : String(o.chrome)} onChange={(e) => set({ chrome: e.target.value === "" ? null : e.target.value === "true" })}><option value="">{t("Default")}</option><option value="true">{t("On")}</option><option value="false">{t("Off")}</option></select></label>
            </div>
            <span className="small">{t("Whatever the mode, calls that leave the session’s own copy still wait in Rinne’s Inbox.")}</span>
            <div className="field" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13, fontWeight: 600, color: "var(--ink-2)" }}>{t("Extra folders")}{o.add_dirs.map((p) => <div key={p} className="row" style={{ gap: 8 }}><span className="mono sx-trunc" title={p} style={{ flex: 1, minWidth: 0 }}>{p}</span><button className="btn--icon" style={{ width: 26, height: 26 }} aria-label={t("Remove {p}", { p: p })} onClick={() => set({ add_dirs: o.add_dirs.filter((x) => x !== p) })}>{icons.close}</button></div>)}
              <div className="row" style={{ gap: 8 }}>
                <input className="input mono" aria-label={t("Folder path")} style={{ flex: 1, minWidth: 0, minHeight: 32 }} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="/path/to/folder" onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey) { e.preventDefault(); addDir(dir); } }} />
                <button className="btn btn--secondary btn--sm" disabled={!dir.trim()} onClick={() => addDir(dir)}>{t("Add")}</button>
                <button className="btn btn--ghost btn--sm" onClick={() => pick("folder", t("Choose a folder Claude Code may also use")).then((p) => p && addDir(p)).catch(() => {})}>{t("Choose…")}</button>
              </div>
              <span className="small" style={{ fontWeight: 400 }}>{t("Claude Code may read these too. Changes there wait for your approval.")}</span>
            </div>
            <label className="field">{t("Command before claude")}<input className="input mono" value={o.pre} onChange={(e) => set({ pre: e.target.value })} placeholder="aws-vault exec work --" />
              {!pre && <span className="small" style={{ color: "var(--danger)", fontWeight: 400 }}>{t("Plain words only: letters, digits and @ % + = : , . / _ -")}</span>}</label>
            {!resume && <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="btn btn--secondary btn--sm" disabled={!pre} onClick={() => saveDefaults({ ...o, kind: "", prompt: "", track: "", branch: "" })}>{t("Use as this project’s defaults")}</button>
              {d?.project && <button className="btn btn--ghost btn--sm" onClick={() => saveDefaults(null)}>{t("Clear them")}</button>}
              <span className="small" role="status">{saved}</span>
            </div>}
          </>}
        </>}
        {track && <span className="small">{t("Track")}{" "}<span className="mono">{track}</span></span>}
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button><button className="btn btn--primary" disabled={busy || !valid || !pre} onClick={start}>{resume ? t("Resume") : t("Start session")} <kbd style={{ border: 0 }}>↵</kbd></button></div>
      </div>
    </div>
  );
}
