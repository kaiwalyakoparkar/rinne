import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { pick } from "../../pick";
import { icons } from "../../shell/Shell";
import { since } from "../../status";
import { sessTitle, stateChip } from "../Sessions";
import { Over } from "../Search";
import { base, Check, proj, RepoInfo, TabProps } from "./client";
import { Checklist, NoteDialog, progress, Progress, useInfo } from "./kit";
import { ProjectTasks } from "./Tasks";
import { Viewer } from "./Viewer";
import { t, t as tr } from "../../i18n";

export function ProjectOverview({ ws, onError, onOpenSession, onNewSession, onOpenFile, waiting }: TabProps & { onOpenFile?: (at: string, rel: string) => void }) {
  const { info, act, refresh } = useInfo(ws.slug, onError);
  const [recent, setRecent] = useState<{ root: string; rel: string; at_ms: number }[]>([]);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [track, setTrack] = useState<{ from: string; to: string; folder: string } | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState<{ at: string; rel: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const slug = ws.slug;
  useEffect(() => { const f = () => { proj.recent(slug).then(setRecent).catch(() => {}); proj.git(slug, false).then(setRepos).catch(() => {}); }; f(); const t = setInterval(f, 15000); return () => clearInterval(t); }, [slug, info?.state.folders.length]);
  const addFiles = async (paths: string[]) => { for (const p of paths) await act(`add ${base(p)}`, () => proj.addFile(slug, p)); };
  // Tauri reports dropped files with their real paths (the web page itself is never given them).
  const addRef = useRef(addFiles);
  addRef.current = addFiles;
  useEffect(() => {
    if (!isTauri()) return;
    const un = getCurrentWebview().onDragDropEvent((e) => {
      const t = e.payload.type;
      setOver(t === "enter" || t === "over");
      if (t === "drop" && !document.querySelector("[role=dialog]")) addRef.current(e.payload.paths);
    });
    return () => { un.then((f) => f()).catch(() => {}); };
  }, []);
  if (!info) return <div className="scroll"><div className="main"><p className="small">{t("Loading…")}</p></div></div>;
  const { state, notes } = info;
  const [n, m] = progress(info);
  const names = [...new Set([...state.tracks.map((t) => t.name), ...ws.sessions.map((s) => s.track).filter(Boolean)])];
  const open = (at: string, rel: string) => (onOpenFile ? onOpenFile(at, rel) : setFile({ at, rel }));
  const list = (file: "todos.md", op: "tick" | "edit" | "remove" | "add", c: Check | null, v = "") => act(t("change the todos"), () => proj.list(slug, file, op, c?.line ?? null, c?.text ?? "", v));
  const sessionsOf = (t: string) => ws.sessions.filter((s) => s.track === t && s.status !== "discarded");
  const row = (t: string) => {
    const rec = state.tracks.find((x) => x.name === t);
    return (
      <section key={t || "-"} className="card card--list">
        <div className="li" style={{ flexWrap: "wrap" }}><h2 className="in-trunc">{t || tr("Other sessions")}</h2><span className="small">{t ? rec?.folder && tr("Works in {folder}", { folder: rec.folder }) : tr("Not in a track")}</span>
          <span className="row" style={{ marginLeft: "auto", gap: 4 }}>
            {t && (drop === t ? <><span className="small">{tr("Delete the track? Its sessions stay.")}</span><button className="btn btn--secondary btn--sm" onClick={() => { setDrop(null); act(tr("delete the track"), () => proj.track(slug, t, "", "")); }}>{tr("Delete")}</button><button className="btn btn--ghost btn--sm" onClick={() => setDrop(null)}>{tr("Keep")}</button></>
              : <><button className="btn btn--ghost btn--sm" onClick={() => setTrack({ from: t, to: t, folder: rec?.folder ?? "" })}>{tr("Edit")}</button><button className="btn btn--ghost btn--sm" onClick={() => setDrop(t)}>{tr("Delete")}</button></>)}
            <button className="btn btn--secondary btn--sm" onClick={() => onNewSession({ track: t })}>{tr("{plus}Session", { plus: icons.plus })}</button>
          </span></div>
        {sessionsOf(t).length === 0 && <div className="li small">{tr("No sessions yet.")}</div>}
        {sessionsOf(t).map((s) => <button key={s.name} className="in-row" onClick={() => onOpenSession(s.terminal)}><span className="in-grow in-trunc">{sessTitle(s)}</span>{state.links[s.name] && <span className="chip chip--neutral in-trunc" style={{ maxWidth: 160 }} title={tr("Started for {x}", { x: state.links[s.name] })}>{state.links[s.name]}</span>}<span className="small">{since(s.last_ms ?? s.created_ms)}</span>{stateChip(s, !!waiting?.(s))}</button>)}
      </section>
    );
  };
  return (
    <div className="scroll" style={{ containerType: "inline-size" }}><div className="main">
      <div className="pj-cols">
        <div className="stack" style={{ gap: 16 }}>
          <div className="row"><span className="eyebrow">{t("Tracks")}</span><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => setTrack({ from: "", to: "", folder: "" })}>{t("{plus}New track", { plus: icons.plus })}</button></div>
          {track && <form className="card card--pad" style={{ gap: 8, padding: 16 }} onKeyDown={(e) => { if (e.key === "Escape") setTrack(null); }} onSubmit={async (e) => { e.preventDefault(); if (await act(t("save the track"), () => proj.track(slug, track.from, track.to.trim(), track.folder.trim()))) setTrack(null); }}>
            <label className="field">{t("Track name")}<input className="input" autoFocus maxLength={60} value={track.to} onChange={(e) => setTrack({ ...track, to: e.target.value })} placeholder={t("Uploads")} /></label>
            <label className="field">{t("Folder in the repo (optional)")}<input className="input mono" value={track.folder} onChange={(e) => setTrack({ ...track, folder: e.target.value })} placeholder="src/upload" /></label>
            <div className="row"><button className="btn btn--primary btn--sm" disabled={!track.to.trim()}>{track.from ? t("Save") : t("Make track")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setTrack(null)}>{t("Cancel")}</button></div>
          </form>}
          {names.map(row)}
          {(sessionsOf("").length > 0 || names.length === 0) && row("")}
          <ProjectTasks slug={slug} onError={onError} />
        </div>
        <div className="stack" style={{ gap: 16 }}>
          <section className="card card--pad" style={{ padding: 16, gap: 8 }}><h2>{t("Plan")}</h2>{m ? <Progress n={n} m={m} /> : <p className="small">{t("No plan yet. Make one on the Plan tab.")}</p>}
            <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>{["brief.md", "memory.md"].map((f) => <button key={f} className="btn btn--ghost btn--sm" onClick={() => setNote(f)}>{f === "brief.md" ? t("Brief") : t("Memory")}{!notes.have.includes(f) && t(" (none yet)")}</button>)}</div></section>
          <section className="card card--pad" style={{ padding: 16, gap: 8 }}><h2>{t("Todos")}{" "}<span className="small">{t("{length} open", { length: notes.todos.filter((t) => !t.done).length })}</span></h2>
            <Checklist items={notes.todos} label={t("Add a todo")} onTick={(c) => list("todos.md", "tick", c)} onEdit={(c, v) => list("todos.md", "edit", c, v)} onRemove={(c) => list("todos.md", "remove", c)} onAdd={(v) => list("todos.md", "add", null, v)} /></section>
          <section className="card card--pad" style={{ padding: 16, gap: 8 }}><h2>{t("Recent files")}</h2>{recent.length === 0 && <p className="small">{t("No changed files.")}</p>}
            {recent.map((r) => <button key={r.root + r.rel} className="pj-node" title={`${r.root} · ${r.rel}`} onClick={() => open(r.root, r.rel)}><span className="in-grow in-trunc">{r.rel}</span><span className="small">{r.root === "repo" ? "repo" : r.root.slice(8)} · {since(r.at_ms)}</span></button>)}</section>
          <section className="card card--pad" style={{ padding: 16, gap: 8, outline: over ? "2px dashed var(--accent)" : undefined }}><div className="row"><h2>{t("Added files")}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={async () => { const p = await pick("file", t("Add a file to the project")).catch(() => null); if (p) addFiles([p]); }}>{t("Choose…")}</button></div>
            <p className="small">{over ? t("Drop to add a copy.") : t("Drop files on this page, or choose them. Sessions can read the copies.")}</p>
            {notes.added.map((f) => <button key={f} className="pj-node" onClick={() => open("notes", `added-files/${f}`)}><span className="in-trunc">{f}</span></button>)}</section>
          <section className="card card--pad" style={{ padding: 16, gap: 8 }}><div className="row"><h2>{t("Attached folders")}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={async () => { const p = await pick("folder", t("Attach another folder")).catch(() => null); if (p) act(t("attach the folder"), () => proj.attach(slug, p)); }}>{t("Attach…")}</button></div>
            {state.folders.length === 0 && <p className="small">{t("Other folders new sessions may read. Changes there wait for your approval.")}</p>}
            {state.folders.map((f, i) => { const r = repos.find((x) => x.root === `folder:${i}`); return (
              <div key={f} className="pj-item"><span className="in-grow"><span className="in-trunc" style={{ display: "block" }} title={f}>{base(f)}</span><span className="small">{!r ? "" : r.branch == null ? t("Not a git repository") : `${r.branch}${r.changes.length ? t(" · {length} not committed", { length: r.changes.length }) : ""}`}</span></span>
                {r && r.changes.length > 0 && <span className="dot" title={t("Has changes that are not committed")} style={{ background: "var(--warn-dot)" }} />}
                <button className="btn btn--ghost btn--sm" title={t("The folder itself stays")} onClick={() => act(t("remove the folder"), () => proj.unattach(slug, f))}>{t("Remove")}</button></div>); })}</section>
        </div>
      </div>
      {file && <Over title={base(file.rel)} onClose={() => setFile(null)}><div style={{ height: "70vh", display: "flex", minHeight: 0 }}><Viewer slug={slug} at={file.at} rel={file.rel} onError={onError} /></div></Over>}
      {note && <NoteDialog slug={slug} file={note} have={notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
