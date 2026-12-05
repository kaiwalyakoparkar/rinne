// The Plan tab: tracker.md as one document (each phase a heading with its state, its session and its checklist) and an
// outline beside it (overall progress, the phases, the two files behind the page). Styles: styles/project/plan.css.
import { useEffect, useRef, useState } from "react";
import { sessTitle } from "../Sessions";
import { icons } from "../../shell/Shell";
import { Phase, proj, TabProps } from "./client";
import { Checklist, NoteDialog, progress, sessionState, StateChip, TabHead, useInfo } from "./kit";
import { t } from "../../i18n";

/** A phase whose New session form is open: the next session made in this project is the one for it. */
const waiting = new Map<string, { phase: string; before: string[]; until: number }>();

export function phasePrompt(p: Phase) {
  const todo = p.items.filter((i) => !i.done).map((i) => `- ${i.text}`).join("\n");
  return `Work on this phase of the project plan: ${p.title}\n\n${todo ? t("Open items:\n{todo}\n\n", { todo: todo }) : ""}Read the project's plan.md and tracker.md first. Tick each item in tracker.md when it is really finished.`;
}

type St = "todo" | "doing" | "done";
const WORD: Record<St, [string, string]> = { todo: [t("Not started"), "chip--neutral"], doing: [t("In progress"), "chip--info"], done: [t("Done"), "chip--ok"] };
/** Checklist's own add field (kit.tsx). It stays hidden (plan.css) until the phase's Add item opens it. */
const ADD = ":scope > .stack > form:last-child input";
const addField = (box: Element | null) => box?.querySelector<HTMLInputElement>(ADD) ?? null;
const smooth = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

export function ProjectPlan({ ws, onError, onOpenSession, onNewSession, waiting: asks }: TabProps) {
  const slug = ws.slug;
  // The phase whose change is running: a refusal shows inside that phase as well as on the banner.
  // ponytail: one at a time; two phases changed at the same instant may show an error under the wrong one.
  const acting = useRef("");
  const [bad, setBad] = useState<{ key: string; text: string } | null>(null);
  const { info, act, refresh } = useInfo(slug, (m) => { onError(m); if (acting.current) setBad({ key: acting.current, text: m }); });
  const [note, setNote] = useState<string | null>(null);
  /** Finished phases fold; a phase the user opened or changed here stays as they left it. */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const run = async (key: string, what: string, f: () => Promise<unknown>) => {
    acting.current = key;
    const ok = await act(what, f);
    acting.current = "";
    if (ok) setBad((b) => (b?.key === key ? null : b));
    return ok;
  };
  // The Sessions page may not tell which session the form made: take the first new one of the next ten minutes.
  useEffect(() => {
    const w = waiting.get(slug);
    if (!w) return;
    const made = ws.sessions.find((s) => !w.before.includes(s.name));
    if (made || Date.now() > w.until) waiting.delete(slug);
    if (made && Date.now() <= w.until) run(w.phase, t("link the session to its phase"), () => proj.link(slug, made.name, w.phase));
  }, [ws.sessions.length, slug]);
  async function start(p: Phase) {
    waiting.set(slug, { phase: p.title, before: ws.sessions.map((s) => s.name), until: Date.now() + 10 * 60e3 });
    const term = await onNewSession({ prompt: phasePrompt(p) });
    if (term === null) waiting.delete(slug); // the form was closed
    if (typeof term === "string" && term.startsWith(`${slug}--`)) { waiting.delete(slug); run(p.title, t("link the session to its phase"), () => proj.link(slug, term.slice(slug.length + 2), p.title)); }
  }
  useEffect(() => { if (adding !== null) addField(document.getElementById(`pl-items-${adding}`))?.focus(); }, [adding]);
  if (!info) return <div className="scroll"><div className="main"><p className="small">{t("Loading…")}</p></div></div>;

  const [n, m] = progress(info);
  const phases = info.notes.phases;
  let num = 0;
  const rows = phases.map((p, i) => {
    const key = p.title || "(before)";
    const mine = ws.sessions.filter((s) => p.title && info.state.links[s.name] === p.title && s.status !== "discarded");
    const done = p.items.filter((x) => x.done).length;
    const st: St = p.items.length > 0 && done === p.items.length ? "done" : done > 0 || mine.length > 0 ? "doing" : "todo";
    // "Phase 2: Add the retry" shows as 2 and "Add the retry" in the outline.
    const head = p.title ? /^phase\s*(\d+)\s*[:.–-]\s*(.+)$/i.exec(p.title) : null;
    if (p.title) num++;
    return { p, i, key, mine, done, st, folded: st === "done" && !open[key], num: p.title ? head?.[1] ?? String(num) : "", short: head?.[2] ?? (p.title || t("Before the first phase")) };
  });
  /** The next phase to start: the first one not finished that no session works on. Its Start is the one gold button. */
  const next = rows.find((r) => r.p.title && r.st !== "done" && !r.mine.some((s) => s.status === "active"));
  const needs = rows.flatMap((r) => r.mine).filter((s) => sessionState(s, !!asks?.(s)) === "needs").length;
  const doing = rows.filter((r) => r.st === "doing").length;
  const status = phases.length === 0 ? t("No plan yet")
    : [needs > 0 && t("{n} needs you", { n: needs }), t("{n} of {m} phases done", { n: rows.filter((r) => r.st === "done").length, m: phases.length }), doing > 0 && t("{n} in progress", { n: doing })].filter(Boolean).join(" · ");
  const list = (key: string, op: "tick" | "edit" | "remove" | "add", line: number | null, expect: string, v = "") => {
    setOpen((o) => (o[key] ? o : { ...o, [key]: true }));
    return run(key, t("change the plan"), () => proj.list(slug, "tracker.md", op, line, expect, v));
  };
  const closeAdd = (key: string, refocus: boolean) => { setAdding(null); if (refocus) setTimeout(() => document.querySelector<HTMLElement>(`[data-add="${CSS.escape(key)}"]`)?.focus()); };
  const go = (r: (typeof rows)[number]) => {
    if (r.st === "done") setOpen((o) => ({ ...o, [r.key]: true }));
    const at = document.getElementById(`pl-ph-${r.i}`);
    at?.scrollIntoView({ block: "start", behavior: smooth() });
    at?.querySelector("h2")?.focus({ preventScroll: true });
  };

  return (
    <div className="scroll pl-scroll"><div className="main">
      <TabHead title={t("Plan")} status={status} />
      <div className="pl-cols">
        <aside className="pl-out">
          {phases.length > 0 && <section className="card pl-box">
            {m > 0 ? <>
              <p className="pl-total">{t("{n} of {m} items done", { n, m })}</p>
              <div className="bar" role="progressbar" aria-label={t("Items done")} aria-valuenow={n} aria-valuemin={0} aria-valuemax={m}><span style={{ width: `${(100 * n) / m}%` }} /></div>
            </> : <p className="pl-total">{t("No items yet")}</p>}
            <h2 className="pl-h pl-wide" id="pl-phases">{t("Phases")}</h2>
            <nav className="pl-nav pl-wide" aria-labelledby="pl-phases">
              {rows.map((r) => (
                <button key={r.i} className={`pl-ol pl-ol--${r.st}`} title={r.p.title || undefined} onClick={() => go(r)}>
                  <span className="pl-n">{r.st === "done" ? icons.check : r.num}</span>
                  <span className="in-grow in-trunc">{r.short}</span>
                  {r.p.items.length > 0 && <span className="pl-ol-r">{r.done}/{r.p.items.length}</span>}
                </button>
              ))}
            </nav>
          </section>}
          <section className="card pl-box pl-files">
            <h2 className="pl-h pl-wide">{t("The files behind this page")}</h2>
            {["plan.md", "tracker.md"].map((f) => <button key={f} className="pl-lk" onClick={() => setNote(f)}><span>{f === "plan.md" ? t("Plan text") : t("Tracker text")}</span><span className="mono">{f}</span></button>)}
          </section>
        </aside>

        <article className="card pl-doc">
          {phases.length === 0 && <div className="pl-empty">
            <h2>{t("No phases yet")}</h2>
            <p>{t("Write them in the tracker: a line like “## Phase 1: Read the code”, then one “- [ ] item” per step. Or ask a session to write it.")}</p>
            <div className="row"><button className="btn btn--primary btn--sm" onClick={() => onNewSession({ prompt: `Write a plan for this project in ${info.notes.dir}/plan.md, then ${info.notes.dir}/tracker.md with phases as "## Phase N: title" and "- [ ]" items. Ask me what I want first.` })}>{t("Ask a session")}</button><button className="btn btn--secondary btn--sm" onClick={() => setNote("tracker.md")}>{t("Open the tracker")}</button></div>
          </div>}
          {rows.map((r) => {
            const { p, key } = r;
            const title = p.title || t("Before the first phase");
            const [word, chip] = WORD[r.st];
            return (
              <section key={`${p.line} ${p.title}`} id={`pl-ph-${r.i}`} className={`pl-ph${r.folded ? " pl-ph--folded" : ""}`}>
                <div className="pl-pt">
                  <h2 tabIndex={-1}>{r.st === "done" ? <button className="pl-fold" aria-expanded={!r.folded} onClick={() => setOpen((o) => ({ ...o, [key]: r.folded }))}>{icons.down}<span>{title}</span></button> : title}</h2>
                  <span className={`chip ${chip}`}>{word}</span>
                  {r.st !== "done" && p.items.length > 0 && <span className="pl-count">{t("{n} of {m}", { n: r.done, m: p.items.length })}</span>}
                  {p.title && !r.folded && <button className={`btn btn--sm ${r === next ? "btn--primary" : r.mine.length || r.st === "done" ? "btn--ghost" : "btn--secondary"}`} title={t("Give this phase to a new session")} onClick={() => start(p)}>{r.mine.length ? t("Start another") : t("Start phase")}</button>}
                </div>
                {bad?.key === key && <p className="pl-bad" role="alert">{bad.text}</p>}
                {!r.folded && <>
                  {r.mine.map((s) => {
                    const name = sessTitle(s);
                    return (
                      <div key={s.name} className="pl-ses">
                        <span>{t("Session")}</span>
                        <b className="in-trunc" title={name}>{name}</b>
                        {name !== s.name && <span className="mono pl-ses-name">{s.name}</span>}
                        <StateChip state={sessionState(s, !!asks?.(s))} base={ws.base} />
                        <button className="btn btn--secondary btn--sm" aria-label={t("Open session {name}", { name: s.name })} onClick={() => onOpenSession(s.terminal)}>{t("Open")}</button>
                      </div>
                    );
                  })}
                  <div id={`pl-items-${key}`} className={`pl-items${adding === key ? " pl-adding" : ""}`}
                    onKeyDown={(e) => { if (e.key === "Escape" && e.target === addField(e.currentTarget)) { e.stopPropagation(); closeAdd(key, true); } }}
                    onBlur={(e) => { if (adding === key && !e.currentTarget.contains(e.relatedTarget as Node | null) && !addField(e.currentTarget)?.value) closeAdd(key, false); }}>
                    <Checklist items={p.items} empty={t("No items yet")} label={p.title ? t("Add to {title}", { title: p.title }) : t("Add an item")}
                      onTick={(c) => list(key, "tick", c.line, c.text)} onEdit={(c, v) => list(key, "edit", c.line, c.text, v)} onRemove={(c) => list(key, "remove", c.line, c.text)}
                      onAdd={(v) => (p.title ? list(key, "add", p.line, p.title, v) : list(key, "add", null, "", v))} />
                  </div>
                  {adding !== key && <button className="btn btn--ghost btn--sm pl-add" data-add={key} onClick={() => setAdding(key)}>{icons.plus}{t("Add item")}</button>}
                </>}
              </section>
            );
          })}
        </article>
      </div>
      {note && <NoteDialog slug={slug} file={note} have={info.notes.have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
