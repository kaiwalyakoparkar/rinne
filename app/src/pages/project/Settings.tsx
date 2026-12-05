import { ReactNode, useEffect, useId, useRef, useState } from "react";
import { RoutineList } from "../Schedule";
import { failed } from "../../api";
import { useNav } from "../../shell/nav";
import { base, isDone, proj, TabProps, Template } from "./client";
import { NoteDialog, useInfo } from "./kit";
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

const NOTES = ["brief.md", "plan.md", "tracker.md", "todos.md", "memory.md"];

/** One label-left row of a settings card: a group named by its label. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="st-row"><h3 id={id} className="st-lb">{label}</h3><div className="st-val">{children}</div></div>;
}

/** Starter notes: fill this project's missing notes from a template, or keep its notes as a new one. */
function Templates({ slug, have, onError, onChanged }: { slug: string; have: string[]; onError: (m: string) => void; onChanged: () => void }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [use, setUse] = useState("");
  const [name, setName] = useState("");
  const [said, setSaid] = useState("");
  const [trashing, setTrashing] = useState<string | null>(null);
  const [kept, setKept] = useState<string | null>(null); // its Remove takes the focus back after Keep
  const load = () => proj.templates().then((l) => { setList(l); setUse((u) => (l.some((x) => x.name === u) ? u : l[0]?.name ?? "")); }).catch((e) => onError(failed(t("read the templates"), e)));
  useEffect(() => { load(); }, []);
  const chosen = list?.find((x) => x.name === use);
  const missing = chosen?.files.filter((f) => !have.includes(f)) ?? [];
  return (
    <Row label={t("Templates")}>
      {list && <form className="st-line" onSubmit={(e) => { e.preventDefault(); proj.templateApply(slug, use).then((w) => { setSaid(w.length ? t("Added {join}.", { join: w.join(", ") }) : t("This project has all of those notes already.")); onChanged(); }, (x) => onError(failed(t("use the template"), x))); }}>
        <select className="input" aria-label={t("Template")} value={use} onChange={(e) => setUse(e.target.value)}>{list.map((x) => <option key={x.name} value={x.name}>{x.name}{x.builtin ? t(" (built in)") : ""} · {x.files.join(", ")}</option>)}</select>
        <button className="btn btn--secondary btn--sm" disabled={!missing.length}>{missing.length ? t("Add {join}", { join: missing.join(", ") }) : t("Nothing to add")}</button>
      </form>}
      <form className="st-line" onSubmit={(e) => { e.preventDefault(); proj.templateSave(slug, name.trim()).then((f) => { setSaid(t("Saved “{trim}” with {join}.", { trim: name.trim(), join: f.join(", ") })); setName(""); load(); }, (x) => onError(failed(t("save the template"), x))); }}>
        <input className="input" maxLength={60} aria-label={t("New template name")} placeholder={t("Name for a template made from these notes")} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn--secondary btn--sm" disabled={!name.trim() || !have.length} title={have.length ? undefined : t("This project has no notes yet")}>{t("Save as template")}</button>
      </form>
      {list?.filter((x) => !x.builtin).map((x) => <div key={x.name} className="st-line st-tpl">
        <span className="in-grow in-trunc"><b>{x.name}</b> · {x.files.join(", ")}</span>
        {trashing === x.name ? <>
          <button className="btn btn--secondary btn--sm st-danger-btn" onClick={() => { setTrashing(null); proj.templateTrash(x.name).then(load, (e) => onError(failed(t("remove the template"), e))); }}>{t("Move to Trash")}</button>
          <button className="btn btn--ghost btn--sm" autoFocus onClick={() => { setTrashing(null); setKept(x.name); }}>{t("Keep")}</button>
        </> : <button className="btn btn--ghost btn--sm" autoFocus={kept === x.name} aria-label={t("Remove template {name}", { name: x.name })} onClick={() => setTrashing(x.name)}>{t("Remove")}</button>}
      </div>)}
      {said && <p className="st-ok" role="status">{said}</p>}
      <p className="st-help">{t("A template is a set of starter notes (brief, plan, todos…) to give a project. Using one only adds the notes this project does not have yet.")}</p>
    </Row>
  );
}

/** A project option as a switch (a checkbox underneath): its name, one plain line, and the full story on demand. */
function Option({ on, title, line, more, onChange }: { on: boolean; title: string; line: string; more: string; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="st-opt">
      <input id={id} type="checkbox" className="st-sw" checked={on} aria-describedby={`${id}-d`} onChange={(e) => onChange(e.target.checked)} />
      <div className="st-val">
        <label htmlFor={id} className="st-ot">{title}</label>
        <p id={`${id}-d`} className="st-help">{line}</p>
        <details className="st-more"><summary>{t("How it works")}</summary><p className="st-help">{more}</p></details>
      </div>
    </div>
  );
}

/** This project's schedules. RoutineList is shared with the Schedules page and keeps its list to itself, so "n of m
 * on" is read off its switches. */
function Schedules({ slug, onError }: { slug: string; onError: (m: string) => void }) {
  const go = useNav();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [[on, all], setCount] = useState([0, 0]);
  useEffect(() => {
    const el = box.current!;
    const count = () => { const s = [...el.querySelectorAll<HTMLInputElement>(".sc-line > input")], n = s.filter((i) => i.checked).length; setCount((c) => (c[0] === n && c[1] === s.length ? c : [n, s.length])); };
    const watch = new MutationObserver(count); // a row comes or goes, or its switch's label says on/off
    watch.observe(el, { subtree: true, childList: true, attributeFilter: ["aria-label"] });
    count();
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={box} role="group" aria-labelledby={id} className="st-sched">
      <div className="st-sh">
        <h3 id={id}>{t("Schedules")}</h3>
        {all > 0 && <span className="st-help">{t("{on} of {all} on", { on, all })}</span>}
        <button className="btn btn--ghost btn--sm st-end" onClick={() => go({ page: "schedules" })}>{t("All schedules")}</button>
      </div>
      <RoutineList target={{ kind: "project", slug, track: "" }} onError={onError} />
    </div>
  );
}

/** About (name, state, folder, notes, templates) beside Automation (options, schedules); Remove apart at the bottom.
 * `onRemoved`: leave the project's page. */
export function ProjectSettings({ ws, onError, onRemoved, onChanged }: TabProps & { onRemoved?: () => void; onChanged?: () => void }) {
  const { info, act, refresh } = useInfo(ws.slug, onError);
  const [label, setLabel] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickAt, setPickAt] = useState("");
  const [removing, setRemoving] = useState<boolean | null>(null); // false: kept, its button takes the focus back
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [about, auto, dz] = [useId(), useId(), useId()];
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const slug = ws.slug;
  if (!info) return <div className="scroll"><div className="main"><p className="small">{t("Loading…")}</p></div></div>;
  const s = info.state, done = isDone(ws, s), snoozed = !done && s.snooze_until > now;
  const doIt = async (what: string, f: () => Promise<unknown>) => { const ok = await act(what, f); if (ok) onChanged?.(); return ok; };
  const at = pickAt ? new Date(pickAt).getTime() : NaN;
  const [word, chip, help] = done ? [t("Done"), "chip--neutral", t("It is out of the active projects until you mark it active.")]
    : snoozed ? [t("Snoozed"), "chip--neutral", t("Hidden from the active projects until {when}. Its sessions keep running.", { when: when(s.snooze_until) })]
    : [t("Active"), "chip--ok", t("Snooze hides it from the active projects for a while. Its sessions keep running.")];
  return (
    <div className="scroll st-scroll"><div className="main st">
      <div className="st-cols">
        <section className="card st-card" aria-labelledby={about}>
          <h2 id={about}>{t("About this project")}</h2>
          <Row label={t("Name")}>
            <form className="st-line" onSubmit={async (e) => { e.preventDefault(); if (await doIt(t("rename the project"), () => proj.label(slug, label ?? ""))) { setLabel(null); setSaved(true); } }}>
              <input className="input" maxLength={60} aria-label={t("Project name in Rinne")} placeholder={slug} value={label ?? s.label} onChange={(e) => { setLabel(e.target.value); setSaved(false); }} />
              <button className="btn btn--secondary btn--sm" disabled={label == null || label === s.label}>{t("Save")}</button>
              {saved && <span className="st-ok" role="status">{t("Saved")}</span>}
            </form>
            <p className="st-help">{t("Only the name shown in Rinne. The folder {base} and its branches keep theirs. Leave it empty to use the folder's name.", { base: base(ws.repo) })}</p>
          </Row>
          <Row label={t("State")}>
            <div className="st-line" role="status"><span className={`chip ${chip}`}>{word}</span><span className="st-help">{help}</span></div>
            <div className="st-line">
              {snoozed ? <button className="btn btn--secondary btn--sm" onClick={() => doIt(t("wake the project"), () => proj.snooze(slug, 0))}>{t("Wake now")}</button>
                : !done && snoozeTimes().map(([l, ms]) => <button key={l} className="btn btn--secondary btn--sm" onClick={() => doIt(t("snooze the project"), () => proj.snooze(slug, ms))}>{l}</button>)}
              {!done && !snoozed && <button className="btn btn--ghost btn--sm" aria-expanded={picking} onClick={() => setPicking(!picking)}>{t("Until…")}</button>}
              <button className={`btn btn--sm ${done ? "btn--secondary" : "btn--ghost"}`} onClick={() => doIt(t("mark the project"), () => proj.done(slug, !done))}>{done ? t("Mark active") : t("Mark done")}</button>
            </div>
            {picking && !done && !snoozed && <form className="st-line" onSubmit={async (e) => { e.preventDefault(); if (at > Date.now() && (await doIt(t("snooze the project"), () => proj.snooze(slug, at)))) { setPickAt(""); setPicking(false); } }}>
              <label className="st-line st-until">{t("Until")}<input className="input" type="datetime-local" autoFocus value={pickAt} onChange={(e) => setPickAt(e.target.value)} /></label>
              <button className="btn btn--secondary btn--sm" disabled={!(at > now)}>{t("Snooze")}</button>
              {pickAt && !(at > now) && <span className="st-help">{t("Pick a time that is still to come.")}</span>}
            </form>}
          </Row>
          <Row label={t("Folder")}>
            <div className="st-line"><span className="mono st-path">{ws.repo}</span><button className="btn btn--secondary btn--sm st-end" onClick={() => proj.finder(slug, "repo").catch((e) => onError(String(e)))}>{t("Open in Finder")}</button></div>
          </Row>
          <Row label={t("Notes")}>
            <div className="st-line">{NOTES.map((f) => { const has = info.notes.have.includes(f); return <button key={f} className={`st-note${has ? "" : " st-note--none"}`} onClick={() => setNote(f)}>{f}{!has && <span>{t(" (none yet)")}</span>}</button>; })}</div>
            <p className="st-help">{t("Every new session of this project is told where these are. They are in")}{" "}<span className="mono">{info.notes.dir}</span>.</p>
          </Row>
          <Templates slug={slug} have={info.notes.have} onError={onError} onChanged={refresh} />
        </section>
        <section className="card st-card" aria-labelledby={auto}>
          <h2 id={auto}>{t("Automation")}</h2>
          <Option on={!!s.ide} title={t("Let Claude Code use Rinne as its editor")} line={t("A change a session proposes opens beside its terminal, with Accept and Reject.")}
            more={t("On: sessions of this project started from now on connect to Rinne the way Claude Code connects to an editor. A change it proposes opens in the file panel beside the terminal with Accept and Reject; Accept saves it, only on your click. Claude Code also sees which file is open there and what you selected. Every call still goes through Rinne’s approvals. While such a session runs, Rinne keeps one small file in Claude Code’s own folder (ide/) so Claude Code can find it; it goes when the last one stops and when you quit.")}
            onChange={(on) => act(t("change the setting"), () => proj.ide(slug, on))} />
          <Option on={!!s.free_notes} title={t("Let sessions update plan, tracker, todos and memory without asking")} line={t("Off: each change to these notes waits in the Inbox for your OK.")}
            more={t("Off: every such change waits in the Inbox. On: plan.md, tracker.md, todos.md and memory.md in the notes folder of this project only; brief.md and everything else still ask. Sessions started from now on get it. Turning it off works at once, for running sessions too.")}
            onChange={(on) => act(t("change the setting"), () => proj.freeNotes(slug, on))} />
          <Schedules slug={slug} onError={onError} />
        </section>
      </div>
      <section className="st-danger" aria-labelledby={dz}>
        <div className="st-val"><h2 id={dz}>{t("Remove project")}</h2>
          <p className="st-help">{t("Your repo, its files and its branches stay as they are. Rinne forgets the project and deletes only its own copies of finished sessions. The project's notes go to the Trash. Active sessions must be merged or discarded first.")}</p></div>
        <div className="st-line">{removing ? <>
          <button className="btn btn--secondary btn--sm st-danger-btn" onClick={async () => { setRemoving(false); try { await proj.remove(slug); onRemoved?.(); } catch (e) { onError(failed(t("remove the project"), e)); } }}>{t("Remove {slug}", { slug })}</button>
          <button className="btn btn--ghost btn--sm" autoFocus onClick={() => setRemoving(false)}>{t("Keep it")}</button>
        </> : <button className="btn btn--secondary btn--sm st-danger-btn" autoFocus={removing === false} onClick={() => setRemoving(true)}>{t("Remove project…")}</button>}</div>
      </section>
      {note && <NoteDialog slug={slug} file={note} have={info.notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
