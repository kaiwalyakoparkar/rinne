import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { pick } from "../../pick";
import { icons } from "../../shell/Shell";
import { since, STATUS } from "../../status";
import { sessTitle, type SessInfo } from "../Sessions";
import { Over } from "../Search";
import { base, Check, proj, RepoInfo, TabProps } from "./client";
import { Checklist, NoteDialog, progress, Progress, RowMenu, sessionState, SessionState, StateChip, useInfo } from "./kit";
import { ProjectTasks } from "./Tasks";
import { Viewer } from "./Viewer";
import { t } from "../../i18n";

/** The board's four columns, and the states each one holds, in the order they are listed in it. */
type Col = "needs" | "working" | "finished" | "merged";
const COLS: [Col, SessionState[]][] = [["needs", ["needs", "stopped"]], ["working", ["working"]], ["finished", ["ready", "finished"]], ["merged", ["merged"]]];
/** Cards a column shows before "Show N more". */
const CAP = 5;
const lastMs = (s: SessInfo) => s.last_ms ?? s.created_ms;
// ponytail: Overview has no prop to change tab, so "Review in Git" clicks the page's own Git tab (the 4th of the
// project tab list, in the app and in the preview). Upgrade: an onTab prop from Sessions.tsx.
const toGit = () => document.querySelectorAll<HTMLElement>("[role=tablist] > [role=tab]")[3]?.click();

export function ProjectOverview({ ws, onError, onOpenSession, onNewSession, onOpenFile, waiting }: TabProps & { onOpenFile?: (at: string, rel: string) => void }) {
  const { info, act, refresh } = useInfo(ws.slug, onError);
  const [recent, setRecent] = useState<{ root: string; rel: string; at_ms: number }[]>([]);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [track, setTrack] = useState<{ from: string; to: string; folder: string } | null>(null);
  const [editing, setEditing] = useState(false);
  /** The track chip picked: null = all tracks, "" = sessions in no track. */
  const [sel, setSel] = useState<string | null>(null);
  const [more, setMore] = useState<Col[]>([]);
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
  const live = ws.sessions.filter((s) => s.status !== "discarded");
  const names = [...new Set([...state.tracks.map((x) => x.name), ...live.map((s) => s.track).filter(Boolean)])];
  const inTrack = (k: string) => live.filter((s) => (s.track || "") === k);
  const cur = sel === null || sel === "" || names.includes(sel) ? sel : null; // a track deleted or renamed: all tracks
  const shown = cur === null ? live : inTrack(cur);
  const states = new Map(shown.map((s) => [s, sessionState(s, !!waiting?.(s))]));
  const cols = COLS.map(([c, sts]) => [c, shown.filter((s) => sts.includes(states.get(s)!)).sort((a, b) => sts.indexOf(states.get(a)!) - sts.indexOf(states.get(b)!) || lastMs(b) - lastMs(a))] as const);
  const gold = cols[0][1].find((s) => states.get(s) === "needs"); // the one gold button: the first session waiting for you
  const open = (at: string, rel: string) => (onOpenFile ? onOpenFile(at, rel) : setFile({ at, rel }));
  const list = (file: "todos.md", op: "tick" | "edit" | "remove" | "add", c: Check | null, v = "") => act(t("change the todos"), () => proj.list(slug, file, op, c?.line ?? null, c?.text ?? "", v));
  const newSession = () => onNewSession({ track: cur ?? "" });
  const colName: Record<Col, string> = { needs: STATUS.needs.label, working: STATUS.working.label, finished: STATUS.finished.label, merged: t("In {base}", { base: ws.base }) };
  const colNone: Record<Col, string> = { needs: t("Nothing needs you."), working: t("No session is working."), finished: t("Nothing finished yet."), merged: t("Nothing merged yet.") };

  const chip = (label: string, k: string | null, count: number, title?: string) => (
    <button key={k ?? "\0"} className="ov-chip" aria-pressed={cur === k} title={title} onClick={() => setSel(k)}><span className="in-trunc">{label}</span><span className="ov-n">{count}</span></button>
  );
  const card = (s: SessInfo) => {
    const st = states.get(s)!, link = state.links[s.name];
    const action = st === "needs" || st === "stopped" ? <button className={`btn btn--sm ${s === gold ? "btn--primary" : "btn--secondary"}`} onClick={() => onOpenSession(s.terminal)}>{t("Open session")}</button>
      : st === "ready" ? <button className="btn btn--secondary btn--sm" onClick={toGit}>{t("Review in Git")}</button> : null;
    return (
      <li key={s.name} className={`ov-card ov-card--${st}`}>
        <button className="ov-open" onClick={() => onOpenSession(s.terminal)}>
          <span className="ov-title">{sessTitle(s)}</span>
          <span className="ov-meta"><StateChip state={st} base={ws.base} /><span className="mono in-trunc">{s.name}</span><span className="ov-age">{since(lastMs(s))}</span></span>
          {((cur === null && s.track) || link) && <span className="ov-tags">
            {cur === null && s.track && <span className="ov-tag mono in-trunc">{s.track}</span>}
            {link && <span className="chip chip--neutral in-trunc ov-link" title={t("Started for {x}", { x: link })}>{link}</span>}
          </span>}
        </button>
        {st !== "merged" && <RowMenu name={s.name} items={[{ label: t("Open session"), run: () => onOpenSession(s.terminal) }, { label: t("Review in Git"), run: toGit }]} />}
        {action && <div className="ov-acts">{action}</div>}
      </li>
    );
  };

  return (
    <div className="scroll ov-scroll"><div className="main ov">
      {Object.entries(ws.overlaps).map(([f, ss]) => (
        <div key={f} role="alert" className="ov-alert">
          {icons.alert}
          <span className="ov-alert-text"><b><span className="mono">{f}</span>{" "}{t("is changed by")}{" "}{ss.join(" and ")}.</b><span className="small">{t("Whoever merges second is replayed on {base} first, and may hit a conflict.", { base: ws.base })}</span></span>
          <button className="btn btn--secondary btn--sm" onClick={toGit}>{t("Review in Git")}</button>
        </div>
      ))}

      <div className="ov-bar">
        {names.length > 0 && <div className="ov-chips" role="group" aria-label={t("Tracks")}>
          {chip(t("All tracks"), null, live.length)}
          {names.map((k) => { const f = state.tracks.find((x) => x.name === k)?.folder; return chip(k, k, inTrack(k).length, f ? t("Works in {folder}", { folder: f }) : undefined); })}
          {inTrack("").length > 0 && chip(t("No track"), "", inTrack("").length)}
        </div>}
        <div className="ov-bar-acts">
          <button className="btn btn--ghost btn--sm" aria-expanded={editing} onClick={() => { setEditing(!editing); setTrack(null); }}>{t("Edit tracks")}</button>
          {live.length > 0 && <button className="btn btn--secondary btn--sm" onClick={newSession}>{icons.plus}{t("New session")}</button>}
        </div>
      </div>

      {editing && <section className="card ov-tracks" aria-label={t("Tracks")}>
        <div className="ov-boxh"><h2>{t("Tracks")}</h2><button className="btn btn--ghost btn--sm" onClick={() => setTrack({ from: "", to: "", folder: "" })}>{t("{plus}New track", { plus: icons.plus })}</button></div>
        {track && <form className="ov-form" onKeyDown={(e) => { if (e.key === "Escape") setTrack(null); }} onSubmit={async (e) => { e.preventDefault(); if (await act(t("save the track"), () => proj.track(slug, track.from, track.to.trim(), track.folder.trim()))) setTrack(null); }}>
          <label className="field">{t("Track name")}<input className="input" autoFocus maxLength={60} value={track.to} onChange={(e) => setTrack({ ...track, to: e.target.value })} placeholder={t("Uploads")} /></label>
          <label className="field">{t("Folder in the repo (optional)")}<input className="input mono" value={track.folder} onChange={(e) => setTrack({ ...track, folder: e.target.value })} placeholder="src/upload" /></label>
          <div className="row" style={{ gap: 8 }}><button className="btn btn--primary btn--sm" disabled={!track.to.trim()}>{track.from ? t("Save") : t("Make track")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setTrack(null)}>{t("Cancel")}</button></div>
        </form>}
        {names.length === 0 && !track && <p className="small">{t("No tracks yet. A track groups the sessions that work on one part of the repo.")}</p>}
        {names.length > 0 && <ul className="ov-tracklist">{names.map((k) => { const f = state.tracks.find((x) => x.name === k)?.folder ?? ""; return (
          <li key={k} className="ov-track">
            <div className="in-grow"><h3 className="in-trunc">{k}</h3>{f && <span className="small">{t("Works in {folder}", { folder: f })}</span>}</div>
            {inTrack(k).length === 0 && <span className="small">{t("No sessions yet.")}</span>}
            <RowMenu name={k} items={[{ label: t("Edit"), run: () => setTrack({ from: k, to: k, folder: f }) }, { label: t("Delete"), confirm: { ask: t("Delete the track? Its sessions stay."), yes: t("Delete") }, run: () => act(t("delete the track"), () => proj.track(slug, k, "", "")) }]} />
          </li>); })}</ul>}
      </section>}

      {live.length === 0 ? (
        <section className="ov-empty">
          <h2>{t("No sessions yet")}</h2>
          <p>{t("A session is Claude Code working in its own copy of the repo, on its own branch. Start one and it shows here by state: what needs you, what is working, what is finished, and what is in {base}.", { base: ws.base })}</p>
          <button className="btn btn--primary btn--sm" onClick={newSession}>{icons.plus}{t("New session")}</button>
        </section>
      ) : shown.length === 0 ? (
        <div className="ov-none"><b>{t("No sessions in {track} yet.", { track: cur ?? "" })}</b><span className="small">{t("New session starts one in this track.")}</span></div>
      ) : (
        <div className="ov-board">
          {cols.map(([c, l]) => { const all = more.includes(c); return (
            <section key={c} className={`ov-col ov-col--${c}`}>
              <h2 className="ov-colh"><span className="dot" aria-hidden="true" />{colName[c]}<span className="ov-n">{l.length}</span></h2>
              {l.length === 0 ? <p className="small ov-colnone">{colNone[c]}</p> : <ul className="ov-cards">{(all ? l : l.slice(0, CAP)).map(card)}</ul>}
              {l.length > CAP && <button className="btn btn--ghost btn--sm ov-more" aria-expanded={all} onClick={() => setMore(all ? more.filter((x) => x !== c) : [...more, c])}>{all ? t("Show fewer") : t("Show {n} more", { n: l.length - CAP })}</button>}
            </section>); })}
        </div>
      )}

      <div className="ov-under">
        <section className="card ov-box">
          <div className="ov-boxh"><h2>{t("Plan")}</h2></div>
          {m ? <Progress n={n} m={m} /> : <p className="small">{t("No plan yet. Make one on the Plan tab.")}</p>}
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>{["brief.md", "memory.md"].map((f) => <button key={f} className="btn btn--secondary btn--sm" onClick={() => setNote(f)}>{f === "brief.md" ? t("Brief") : t("Memory")}{!notes.have.includes(f) && t(" (none yet)")}</button>)}</div>
        </section>
        <section className="card ov-box">
          <h2>{t("Todos")}{" "}<span className="small">{t("{length} open", { length: notes.todos.filter((x) => !x.done).length })}</span></h2>
          <Checklist items={notes.todos} label={t("Add a todo")} onTick={(c) => list("todos.md", "tick", c)} onEdit={(c, v) => list("todos.md", "edit", c, v)} onRemove={(c) => list("todos.md", "remove", c)} onAdd={(v) => list("todos.md", "add", null, v)} />
        </section>
        <section className={`card ov-box${over ? " ov-box--drop" : ""}`}>
          <div className="ov-boxh"><h2>{t("Files")}</h2><button className="btn btn--ghost btn--sm" onClick={async () => { const p = await pick("file", t("Add a file to the project")).catch(() => null); if (p) addFiles([p]); }}>{t("Choose…")}</button></div>
          <h3 className="ov-h3">{t("Recent files")}</h3>
          {recent.length === 0 ? <p className="small">{t("No changed files.")}</p>
            : <div>{recent.map((r) => <button key={r.root + r.rel} className="pj-node" title={`${r.root} · ${r.rel}`} onClick={() => open(r.root, r.rel)}><span className="in-grow in-trunc">{r.rel}</span><span className="small ov-age">{r.root === "repo" ? "repo" : r.root.slice(8)} · {since(r.at_ms)}</span></button>)}</div>}
          <h3 className="ov-h3">{t("Added files")}</h3>
          {notes.added.length > 0 && <div>{notes.added.map((f) => <button key={f} className="pj-node" onClick={() => open("notes", `added-files/${f}`)}><span className="in-trunc">{f}</span></button>)}</div>}
          <p className="small">{over ? t("Drop to add a copy.") : t("Drop files on this page, or choose them. Sessions can read the copies.")}</p>
        </section>
        <section className="card ov-box">
          <div className="ov-boxh"><h2>{t("Attached folders")}</h2><button className="btn btn--ghost btn--sm" onClick={async () => { const p = await pick("folder", t("Attach another folder")).catch(() => null); if (p) act(t("attach the folder"), () => proj.attach(slug, p)); }}>{t("Attach…")}</button></div>
          {state.folders.length === 0 && <p className="small">{t("Other folders new sessions may read. Changes there wait for your approval.")}</p>}
          {state.folders.map((f, i) => { const r = repos.find((x) => x.root === `folder:${i}`); return (
            <div key={f} className="ov-folder">
              <span className="in-grow"><span className="in-trunc" style={{ display: "block" }} title={f}>{base(f)}</span><span className="small">{!r ? "" : r.branch == null ? t("Not a git repository") : `${r.branch}${r.changes.length ? t(" · {length} not committed", { length: r.changes.length }) : ""}`}</span></span>
              {r && r.changes.length > 0 && <span className="dot" title={t("Has changes that are not committed")} style={{ background: "var(--warn-dot)" }} />}
              <RowMenu name={base(f)} items={[{ label: t("Remove"), confirm: { ask: t("Remove {name} from this project? The folder itself stays.", { name: base(f) }), yes: t("Remove") }, run: () => act(t("remove the folder"), () => proj.unattach(slug, f)) }]} />
            </div>); })}
          <ProjectTasks slug={slug} onError={onError} />
        </section>
      </div>
      {file && <Over title={base(file.rel)} onClose={() => setFile(null)}><div style={{ height: "70vh", display: "flex", minHeight: 0 }}><Viewer slug={slug} at={file.at} rel={file.rel} onError={onError} /></div></Over>}
      {note && <NoteDialog slug={slug} file={note} have={notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
