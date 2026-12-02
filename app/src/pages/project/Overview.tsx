import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { failed } from "../../api";
import { pick } from "../../pick";
import { icons } from "../../shell/Shell";
import { since } from "../../status";
import { sessTitle, stateChip } from "../Sessions";
import { Over } from "../Search";
import { base, Check, Info, proj, RepoInfo, TabProps } from "./client";
import { ProjectTasks } from "./Tasks";
import { Viewer } from "./Viewer";
import { t, t as tr } from "../../i18n";

/** Read the project's own records, again every few seconds: sessions tick items and write notes too. */
export function useInfo(slug: string, onError: (m: string) => void) {
  const [info, setInfo] = useState<Info | null>(null);
  const said = useRef("");
  const refresh = () => proj.read(slug).then((i) => { setInfo(i); said.current = ""; }, (e) => { if (said.current !== String(e)) { said.current = String(e); onError(failed(t("read the project"), e)); } });
  useEffect(() => { setInfo(null); refresh(); const t = setInterval(refresh, 5000); return () => clearInterval(t); }, [slug]);
  /** Do it, then read again either way; a refused change explains itself. */
  const act = async (what: string, f: () => Promise<unknown>) => { try { await f(); return true; } catch (e) { onError(failed(what, e)); return false; } finally { refresh(); } };
  return { info, refresh, act };
}

/** A checklist: tick, edit, remove, add. */
export function Checklist({ items, label, empty, onTick, onEdit, onRemove, onAdd }: { items: Check[]; label: string; empty?: string; onTick: (c: Check) => void; onEdit: (c: Check, v: string) => void; onRemove: (c: Check) => void; onAdd: (v: string) => Promise<boolean> }) {
  const [edit, setEdit] = useState<{ line: number; text: string } | null>(null);
  const [add, setAdd] = useState("");
  return (
    <div className="stack" style={{ gap: 4 }}>
      {items.length === 0 && empty && <p className="small">{empty}</p>}
      {items.map((c) => (
        <div key={`${c.line} ${c.text}`} className="pj-item">
          <input type="checkbox" checked={c.done} aria-label={c.text} onChange={() => onTick(c)} />
          {edit?.line === c.line ? (
            <form className="row in-grow" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); if (edit.text.trim()) { onEdit(c, edit.text); setEdit(null); } }} onKeyDown={(e) => { if (e.key === "Escape") setEdit(null); }}>
              <input className="input in-grow" autoFocus style={{ minHeight: 30, minWidth: 0 }} aria-label={t("Edit item")} maxLength={500} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} /><button className="btn btn--secondary btn--sm">{t("Save")}</button>
            </form>
          ) : <>
            <span className="in-grow" style={{ overflowWrap: "anywhere", color: c.done ? "var(--ink-3)" : undefined, textDecoration: c.done ? "line-through" : undefined }}>{c.text}</span>
            <span className="pj-acts"><button className="btn btn--ghost btn--sm" onClick={() => setEdit({ line: c.line, text: c.text })}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" aria-label={t("Remove {text}", { text: c.text })} onClick={() => onRemove(c)}>{t("Remove")}</button></span>
          </>}
        </div>
      ))}
      <form className="row" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (add.trim() && (await onAdd(add))) setAdd(""); }}>
        <input className="input in-grow" style={{ minHeight: 32, minWidth: 0 }} aria-label={label} placeholder={label} maxLength={500} value={add} onChange={(e) => setAdd(e.target.value)} /><button className="btn btn--secondary btn--sm" disabled={!add.trim()}>{t("Add")}</button>
      </form>
    </div>
  );
}

export function Progress({ n, m }: { n: number; m: number }) {
  return <div className="row" style={{ gap: 12 }}><div className="bar" style={{ flex: 1 }} role="progressbar" aria-valuenow={n} aria-valuemin={0} aria-valuemax={m}><span style={{ width: `${m ? (100 * n) / m : 0}%` }} /></div><span className="mono">{n}/{m}</span></div>;
}

export const progress = (i: Info) => { const all = i.notes.phases.flatMap((p) => p.items); return [all.filter((x) => x.done).length, all.length] as const; };

/** One of the project's notes in an editor, made the first time it is saved. */
export function NoteDialog({ slug, file, have, onClose, onError }: { slug: string; file: string; have: boolean; onClose: () => void; onError: (m: string) => void }) {
  const [made, setMade] = useState(have);
  const [busy, setBusy] = useState(false);
  const START: Record<string, string> = { "brief.md": "# Brief\n\nWhat this project is, who it is for, and the rules every session should know.\n", "plan.md": t("# Plan\n"), "tracker.md": "# Tracker\n\n## Phase 1: \n- [ ] \n", "todos.md": t("# Todos\n\n"), "memory.md": t("# Memory\n") };
  const make = () => { setBusy(true); proj.noteSave(slug, file, null, START[file] ?? "", false).then(() => setMade(true)).catch((e) => onError(failed(`make ${file}`, e))).finally(() => setBusy(false)); };
  return (
    <Over title={file} onClose={onClose}>
      <div style={{ height: "70vh", display: "flex", minHeight: 0 }}>
        {made ? <Viewer slug={slug} at="notes" rel={file} note onError={onError} /> : <div className="empty" style={{ flex: 1 }}><p>{t("{file} is not there yet. Every session of this project is told about it once it is.", { file: file })}</p><button className="btn btn--primary btn--sm" disabled={busy} onClick={make}>{t("Make {file}", { file: file })}</button></div>}
      </div>
    </Over>
  );
}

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
