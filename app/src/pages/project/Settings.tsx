import { useEffect, useState } from "react";
import { RoutineList } from "../Schedule";
import { failed } from "../../api";
import { useNav } from "../../shell/nav";
import { base, isDone, proj, TabProps } from "./client";
import { NoteDialog, useInfo } from "./Overview";

/** Snooze choices in local time: Date handles clock changes. */
export function snoozeTimes(now = new Date()): [string, number][] {
  const at = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).getTime();
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [["1 hour", now.getTime() + 3600e3], ["3 hours", now.getTime() + 3 * 3600e3], ["Tomorrow 9:00", at(1)], ["Next Monday 9:00", at(toMonday)]];
}
export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Rows for the project's ⋯ menu. `onChanged`: read the marks again (proj.marks). */
export function ProjectMenuItems({ slug, done, snoozed, onClose, onChanged, onError, onRename, onRemove }: { slug: string; done: boolean; snoozed: boolean; onClose: () => void; onChanged: () => void; onError: (m: string) => void; onRename: () => void; onRemove: () => void }) {
  const [sub, setSub] = useState(false);
  const act = async (what: string, f: () => Promise<unknown>) => { onClose(); try { await f(); onChanged(); } catch (e) { onError(failed(what, e)); } };
  const b = (label: string, f: () => void, danger = false) => <button key={label} role="menuitem" className="btn btn--ghost btn--sm" style={{ color: danger ? "var(--danger)" : "var(--ink)" }} onClick={f}>{label}</button>;
  return <>
    {b("Rename", () => { onClose(); onRename(); })}
    {snoozed ? b("Wake now", () => act("wake the project", () => proj.snooze(slug, 0))) : b(sub ? "Snooze until ▾" : "Snooze ▸", () => setSub(!sub))}
    {sub && snoozeTimes().map(([l, t]) => b(`    ${l}`, () => act("snooze the project", () => proj.snooze(slug, t))))}
    {b(done ? "Mark active" : "Mark done", () => act("mark the project", () => proj.done(slug, !done)))}
    {b("Open folder in Finder", () => act("open the folder", () => proj.finder(slug, "repo")))}
    {b("Remove project", () => { onClose(); onRemove(); }, true)}
  </>;
}

/** Name, snooze, done, notes, schedules, remove. `onRemoved`: leave the project's page. */
export function ProjectSettings({ ws, onError, onRemoved, onChanged }: TabProps & { onRemoved?: () => void; onChanged?: () => void }) {
  const go = useNav();
  const { info, act, refresh } = useInfo(ws.slug, onError);
  const [label, setLabel] = useState<string | null>(null);
  const [pickAt, setPickAt] = useState("");
  const [removing, setRemoving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const slug = ws.slug;
  if (!info) return <div className="scroll"><div className="main"><p className="small">Loading…</p></div></div>;
  const s = info.state, done = isDone(ws, s), snoozed = !done && s.snooze_until > now;
  const doIt = async (what: string, f: () => Promise<unknown>) => { const ok = await act(what, f); if (ok) onChanged?.(); return ok; };
  const at = pickAt ? new Date(pickAt).getTime() : NaN;
  return (
    <div className="scroll"><div className="main" style={{ maxWidth: 760 }}>
      <section className="card card--pad"><h2>Name</h2>
        <form className="row" style={{ flexWrap: "wrap" }} onSubmit={async (e) => { e.preventDefault(); if (await doIt("rename the project", () => proj.label(slug, label ?? ""))) setLabel(null); }}>
          <input className="input in-grow" maxLength={60} aria-label="Project name in Rinne" placeholder={slug} value={label ?? s.label} onChange={(e) => setLabel(e.target.value)} />
          <button className="btn btn--secondary btn--sm" disabled={label == null || label === s.label}>Save</button>
        </form>
        <p className="small">Only the name shown in Rinne. The folder {base(ws.repo)} and its branches keep theirs. Leave it empty to use the folder's name.</p></section>
      <section className="card card--pad"><h2>{done ? "Done" : snoozed ? "Snoozed" : "Active"}</h2>
        <p className="small">{done ? "It is out of the active projects until you mark it active." : snoozed ? `Hidden from the active projects until ${when(s.snooze_until)}. Its sessions keep running.` : "Snooze hides it from the active projects for a while. Its sessions keep running."}</p>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {snoozed ? <button className="btn btn--secondary btn--sm" onClick={() => doIt("wake the project", () => proj.snooze(slug, 0))}>Wake now</button>
            : !done && snoozeTimes().map(([l, t]) => <button key={l} className="btn btn--secondary btn--sm" onClick={() => doIt("snooze the project", () => proj.snooze(slug, t))}>{l}</button>)}
          <button className="btn btn--secondary btn--sm" onClick={() => doIt("mark the project", () => proj.done(slug, !done))}>{done ? "Mark active" : "Mark done"}</button>
        </div>
        {!done && !snoozed && <form className="row" style={{ flexWrap: "wrap", gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (at > Date.now() && (await doIt("snooze the project", () => proj.snooze(slug, at)))) setPickAt(""); }}>
          <label className="row small" style={{ gap: 8 }}>Until <input className="input" type="datetime-local" style={{ minHeight: 32 }} value={pickAt} onChange={(e) => setPickAt(e.target.value)} /></label>
          <button className="btn btn--secondary btn--sm" disabled={!(at > now)}>Snooze</button>{pickAt && !(at > now) && <span className="small">Pick a time that is still to come.</span>}</form>}</section>
      <section className="card card--pad"><h2>Notes</h2><p className="small">Every new session of this project is told where these are. They are in <span className="mono">{info.notes.dir}</span>.</p>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>{["brief.md", "plan.md", "tracker.md", "todos.md", "memory.md"].map((f) => <button key={f} className="btn btn--secondary btn--sm" onClick={() => setNote(f)}>{f}{!info.notes.have.includes(f) && " (none yet)"}</button>)}</div></section>
      <section className="card card--pad"><h2>Notes without asking</h2>
        <label className="row" style={{ alignItems: "flex-start", gap: 12 }}><input type="checkbox" style={{ flex: "none", marginTop: 2 }} checked={!!s.free_notes} onChange={(e) => { const on = e.target.checked; act("change the setting", () => proj.freeNotes(slug, on)); }} /><span>Let sessions update plan, tracker, todos and memory without asking</span></label>
        <p className="small">Off: every such change waits in the Inbox. On: plan.md, tracker.md, todos.md and memory.md in the notes folder of this project only; brief.md and everything else still ask. Sessions started from now on get it. Turning it off works at once, for running sessions too.</p></section>
      <section className="card card--pad"><div className="row"><h2>Schedules</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "schedules" })}>All schedules</button></div><RoutineList target={{ kind: "project", slug, track: "" }} onError={onError} /></section>
      <section className="card card--pad"><h2>Folder</h2><p className="mono" style={{ overflowWrap: "anywhere" }}>{ws.repo}</p><div><button className="btn btn--secondary btn--sm" onClick={() => proj.finder(slug, "repo").catch((e) => onError(String(e)))}>Open in Finder</button></div></section>
      <section className="card card--pad"><h2>Remove from Rinne</h2>
        <p className="small">Your repo, its files and its branches stay as they are. Rinne forgets the project and deletes only its own copies of finished sessions. The project's notes go to the Trash. Active sessions must be merged or discarded first.</p>
        <div className="row">{removing ? <><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={async () => { setRemoving(false); try { await proj.remove(slug); onRemoved?.(); } catch (e) { onError(failed("remove the project", e)); } }}>Remove {slug}</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>Keep it</button></> : <button className="btn btn--secondary btn--sm" onClick={() => setRemoving(true)}>Remove project…</button>}</div></section>
      {note && <NoteDialog slug={slug} file={note} have={info.notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
