import { useEffect, useState } from "react";
import { RoutineList } from "../Schedule";
import { failed } from "../../api";
import { useNav } from "../../shell/nav";
import { base, isDone, proj, TabProps, Template } from "./client";
import { NoteDialog, useInfo } from "./Overview";
import { t, t as tr } from "../../i18n";

/** Snooze choices in local time: Date handles clock changes. */
export function snoozeTimes(now = new Date()): [string, number][] {
  const at = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).getTime();
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  return [[t("1 hour"), now.getTime() + 3600e3], [t("3 hours"), now.getTime() + 3 * 3600e3], [t("Tomorrow 9:00"), at(1)], [t("Next Monday 9:00"), at(toMonday)]];
}
export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Rows for the project's ⋯ menu. `onChanged`: read the marks again (proj.marks). */
export function ProjectMenuItems({ slug, done, snoozed, onClose, onChanged, onError, onRename, onRemove }: { slug: string; done: boolean; snoozed: boolean; onClose: () => void; onChanged: () => void; onError: (m: string) => void; onRename: () => void; onRemove: () => void }) {
  const [sub, setSub] = useState(false);
  const act = async (what: string, f: () => Promise<unknown>) => { onClose(); try { await f(); onChanged(); } catch (e) { onError(failed(what, e)); } };
  const b = (label: string, f: () => void, danger = false) => <button key={label} role="menuitem" className="btn btn--ghost btn--sm" style={{ color: danger ? "var(--danger)" : "var(--ink)" }} onClick={f}>{label}</button>;
  return <>
    {b(t("Rename"), () => { onClose(); onRename(); })}
    {snoozed ? b(t("Wake now"), () => act(t("wake the project"), () => proj.snooze(slug, 0))) : b(sub ? t("Snooze until ▾") : t("Snooze ▸"), () => setSub(!sub))}
    {sub && snoozeTimes().map(([l, t]) => b(`    ${l}`, () => act(tr("snooze the project"), () => proj.snooze(slug, t))))}
    {b(done ? t("Mark active") : t("Mark done"), () => act(t("mark the project"), () => proj.done(slug, !done)))}
    {b(t("Open folder in Finder"), () => act(t("open the folder"), () => proj.finder(slug, "repo")))}
    {b(t("Remove project"), () => { onClose(); onRemove(); }, true)}
  </>;
}

/** Starter notes: fill this project's missing notes from a template, or keep its notes as a new one. */
function Templates({ slug, have, onError, onChanged }: { slug: string; have: string[]; onError: (m: string) => void; onChanged: () => void }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [use, setUse] = useState("");
  const [name, setName] = useState("");
  const [said, setSaid] = useState("");
  const [trashing, setTrashing] = useState<string | null>(null);
  const load = () => proj.templates().then((l) => { setList(l); setUse((u) => (l.some((t) => t.name === u) ? u : l[0]?.name ?? "")); }).catch((e) => onError(failed(t("read the templates"), e)));
  useEffect(() => { load(); }, []);
  const chosen = list?.find((t) => t.name === use);
  const missing = chosen?.files.filter((f) => !have.includes(f)) ?? [];
  return (
    <section className="card card--pad"><h2>{t("Templates")}</h2>
      <p className="small">{t("A template is a set of starter notes (brief, plan, todos…) to give a project. Using one only adds the notes this project does not have yet.")}</p>
      {list && <form className="row" style={{ flexWrap: "wrap", gap: 8 }} onSubmit={(e) => { e.preventDefault(); proj.templateApply(slug, use).then((w) => { setSaid(w.length ? t("Added {join}.", { join: w.join(", ") }) : t("This project has all of those notes already.")); onChanged(); }, (x) => onError(failed(t("use the template"), x))); }}>
        <select className="input" aria-label={t("Template")} style={{ minHeight: 32, flex: "1 1 160px", minWidth: 0 }} value={use} onChange={(e) => setUse(e.target.value)}>{list.map((t) => <option key={t.name} value={t.name}>{t.name}{t.builtin ? tr(" (built in)") : ""} · {t.files.join(", ")}</option>)}</select>
        <button className="btn btn--secondary btn--sm" disabled={!missing.length}>{missing.length ? t("Add {join}", { join: missing.join(", ") }) : t("Nothing to add")}</button>
      </form>}
      <form className="row" style={{ flexWrap: "wrap", gap: 8 }} onSubmit={(e) => { e.preventDefault(); proj.templateSave(slug, name.trim()).then((f) => { setSaid(t("Saved “{trim}” with {join}.", { trim: name.trim(), join: f.join(", ") })); setName(""); load(); }, (x) => onError(failed(t("save the template"), x))); }}>
        <input className="input in-grow" maxLength={60} aria-label={t("New template name")} placeholder={t("Name for a template made from these notes")} style={{ minHeight: 32, minWidth: 0 }} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn--secondary btn--sm" disabled={!name.trim() || !have.length} title={have.length ? undefined : t("This project has no notes yet")}>{t("Save as template")}</button>
      </form>
      {list?.filter((t) => !t.builtin).map((t) => <div key={t.name} className="row small" style={{ gap: 8 }}><span className="in-grow in-trunc">{t.name} · {t.files.join(", ")}</span>
        {trashing === t.name ? <><button className="btn btn--secondary btn--sm" onClick={() => { setTrashing(null); proj.templateTrash(t.name).then(load, (x) => onError(failed(tr("remove the template"), x))); }}>{tr("Move to Trash")}</button><button className="btn btn--ghost btn--sm" onClick={() => setTrashing(null)}>{tr("Keep")}</button></>
          : <button className="btn btn--ghost btn--sm" aria-label={tr("Remove template {name}", { name: t.name })} onClick={() => setTrashing(t.name)}>{tr("Remove")}</button>}</div>)}
      {said && <p className="small" role="status">{said}</p>}
    </section>
  );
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
  if (!info) return <div className="scroll"><div className="main"><p className="small">{t("Loading…")}</p></div></div>;
  const s = info.state, done = isDone(ws, s), snoozed = !done && s.snooze_until > now;
  const doIt = async (what: string, f: () => Promise<unknown>) => { const ok = await act(what, f); if (ok) onChanged?.(); return ok; };
  const at = pickAt ? new Date(pickAt).getTime() : NaN;
  return (
    <div className="scroll"><div className="main" style={{ maxWidth: 760 }}>
      <section className="card card--pad"><h2>{t("Name")}</h2>
        <form className="row" style={{ flexWrap: "wrap" }} onSubmit={async (e) => { e.preventDefault(); if (await doIt(t("rename the project"), () => proj.label(slug, label ?? ""))) setLabel(null); }}>
          <input className="input in-grow" maxLength={60} aria-label={t("Project name in Rinne")} placeholder={slug} value={label ?? s.label} onChange={(e) => setLabel(e.target.value)} />
          <button className="btn btn--secondary btn--sm" disabled={label == null || label === s.label}>{t("Save")}</button>
        </form>
        <p className="small">{t("Only the name shown in Rinne. The folder {base} and its branches keep theirs. Leave it empty to use the folder's name.", { base: base(ws.repo) })}</p></section>
      <section className="card card--pad"><h2>{done ? t("Done") : snoozed ? t("Snoozed") : t("Active")}</h2>
        <p className="small">{done ? t("It is out of the active projects until you mark it active.") : snoozed ? t("Hidden from the active projects until {when}. Its sessions keep running.", { when: when(s.snooze_until) }) : t("Snooze hides it from the active projects for a while. Its sessions keep running.")}</p>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {snoozed ? <button className="btn btn--secondary btn--sm" onClick={() => doIt(t("wake the project"), () => proj.snooze(slug, 0))}>{t("Wake now")}</button>
            : !done && snoozeTimes().map(([l, t]) => <button key={l} className="btn btn--secondary btn--sm" onClick={() => doIt(tr("snooze the project"), () => proj.snooze(slug, t))}>{l}</button>)}
          <button className="btn btn--secondary btn--sm" onClick={() => doIt(t("mark the project"), () => proj.done(slug, !done))}>{done ? t("Mark active") : t("Mark done")}</button>
        </div>
        {!done && !snoozed && <form className="row" style={{ flexWrap: "wrap", gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (at > Date.now() && (await doIt(t("snooze the project"), () => proj.snooze(slug, at)))) setPickAt(""); }}>
          <label className="row small" style={{ gap: 8 }}>{t("Until")}{" "}<input className="input" type="datetime-local" style={{ minHeight: 32 }} value={pickAt} onChange={(e) => setPickAt(e.target.value)} /></label>
          <button className="btn btn--secondary btn--sm" disabled={!(at > now)}>{t("Snooze")}</button>{pickAt && !(at > now) && <span className="small">{t("Pick a time that is still to come.")}</span>}</form>}</section>
      <section className="card card--pad"><h2>{t("Notes")}</h2><p className="small">{t("Every new session of this project is told where these are. They are in")}{" "}<span className="mono">{info.notes.dir}</span>.</p>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>{["brief.md", "plan.md", "tracker.md", "todos.md", "memory.md"].map((f) => <button key={f} className="btn btn--secondary btn--sm" onClick={() => setNote(f)}>{f}{!info.notes.have.includes(f) && t(" (none yet)")}</button>)}</div></section>
      <Templates slug={slug} have={info.notes.have} onError={onError} onChanged={refresh} />
      <section className="card card--pad"><h2>{t("Editor link")}</h2>
        <label className="row" style={{ alignItems: "flex-start", gap: 12 }}><input type="checkbox" style={{ flex: "none", marginTop: 2 }} checked={!!s.ide} onChange={(e) => { const on = e.target.checked; act(t("change the setting"), () => proj.ide(slug, on)); }} /><span>{t("Let Claude Code use Rinne as its editor")}</span></label>
        <p className="small">{t("On: sessions of this project started from now on connect to Rinne the way Claude Code connects to an editor. A change it proposes opens in the file panel beside the terminal with Accept and Reject; Accept saves it, only on your click. Claude Code also sees which file is open there and what you selected. Every call still goes through Rinne’s approvals. While such a session runs, Rinne keeps one small file in Claude Code’s own folder (ide/) so Claude Code can find it; it goes when the last one stops and when you quit.")}</p></section>
      <section className="card card--pad"><h2>{t("Notes without asking")}</h2>
        <label className="row" style={{ alignItems: "flex-start", gap: 12 }}><input type="checkbox" style={{ flex: "none", marginTop: 2 }} checked={!!s.free_notes} onChange={(e) => { const on = e.target.checked; act(t("change the setting"), () => proj.freeNotes(slug, on)); }} /><span>{t("Let sessions update plan, tracker, todos and memory without asking")}</span></label>
        <p className="small">{t("Off: every such change waits in the Inbox. On: plan.md, tracker.md, todos.md and memory.md in the notes folder of this project only; brief.md and everything else still ask. Sessions started from now on get it. Turning it off works at once, for running sessions too.")}</p></section>
      <section className="card card--pad"><div className="row"><h2>{t("Schedules")}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "schedules" })}>{t("All schedules")}</button></div><RoutineList target={{ kind: "project", slug, track: "" }} onError={onError} /></section>
      <section className="card card--pad"><h2>{t("Folder")}</h2><p className="mono" style={{ overflowWrap: "anywhere" }}>{ws.repo}</p><div><button className="btn btn--secondary btn--sm" onClick={() => proj.finder(slug, "repo").catch((e) => onError(String(e)))}>{t("Open in Finder")}</button></div></section>
      <section className="card card--pad"><h2>{t("Remove from Rinne")}</h2>
        <p className="small">{t("Your repo, its files and its branches stay as they are. Rinne forgets the project and deletes only its own copies of finished sessions. The project's notes go to the Trash. Active sessions must be merged or discarded first.")}</p>
        <div className="row">{removing ? <><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={async () => { setRemoving(false); try { await proj.remove(slug); onRemoved?.(); } catch (e) { onError(failed(t("remove the project"), e)); } }}>{t("Remove {slug}", { slug: slug })}</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>{t("Keep it")}</button></> : <button className="btn btn--secondary btn--sm" onClick={() => setRemoving(true)}>{t("Remove project…")}</button>}</div></section>
      {note && <NoteDialog slug={slug} file={note} have={info.notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
