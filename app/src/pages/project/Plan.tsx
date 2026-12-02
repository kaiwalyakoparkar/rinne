import { useEffect, useState } from "react";
import { stateChip } from "../Sessions";
import { Check, Phase, proj, TabProps } from "./client";
import { Checklist, NoteDialog, progress, Progress, useInfo } from "./Overview";
import { t } from "../../i18n";

/** A phase whose New session form is open: the next session made in this project is the one for it. */
const waiting = new Map<string, { phase: string; before: string[]; until: number }>();

export function phasePrompt(p: Phase) {
  const todo = p.items.filter((i) => !i.done).map((i) => `- ${i.text}`).join("\n");
  return `Work on this phase of the project plan: ${p.title}\n\n${todo ? t("Open items:\n{todo}\n\n", { todo: todo }) : ""}Read the project's plan.md and tracker.md first. Tick each item in tracker.md when it is really finished.`;
}

export function ProjectPlan({ ws, onError, onOpenSession, onNewSession, waiting: asks }: TabProps) {
  const { info, act, refresh } = useInfo(ws.slug, onError);
  const [note, setNote] = useState<string | null>(null);
  const slug = ws.slug;
  // The Sessions page may not tell which session the form made: take the first new one of the next ten minutes.
  useEffect(() => {
    const w = waiting.get(slug);
    if (!w) return;
    const made = ws.sessions.find((s) => !w.before.includes(s.name));
    if (made || Date.now() > w.until) waiting.delete(slug);
    if (made && Date.now() <= w.until) act(t("link the session to its phase"), () => proj.link(slug, made.name, w.phase));
  }, [ws.sessions.length, slug]);
  async function start(p: Phase) {
    waiting.set(slug, { phase: p.title, before: ws.sessions.map((s) => s.name), until: Date.now() + 10 * 60e3 });
    const term = await onNewSession({ prompt: phasePrompt(p) });
    if (term === null) waiting.delete(slug); // the form was closed
    if (typeof term === "string" && term.startsWith(`${slug}--`)) { waiting.delete(slug); act(t("link the session to its phase"), () => proj.link(slug, term.slice(slug.length + 2), p.title)); }
  }
  if (!info) return <div className="scroll"><div className="main"><p className="small">{t("Loading…")}</p></div></div>;
  const [n, m] = progress(info);
  const have = info.notes.have;
  const list = (op: "tick" | "edit" | "remove" | "add", line: number | null, expect: string, v = "") => act(t("change the plan"), () => proj.list(slug, "tracker.md", op, line, expect, v));
  const raw = <div className="row" style={{ gap: 8 }}>{["plan.md", "tracker.md"].map((f) => <button key={f} className="btn btn--secondary btn--sm" onClick={() => setNote(f)}>{f === "plan.md" ? t("Plan text") : t("Tracker text")}</button>)}</div>;
  return (
    <div className="scroll"><div className="main">
      <header className="header"><div className="titles"><h1>{t("Plan")}</h1><p className="sub">{t("Phases and their items. Start a phase to give it to a new session.")}</p></div><div className="actions">{raw}</div></header>
      {m > 0 && <section className="card card--pad" style={{ padding: 16 }}><Progress n={n} m={m} /></section>}
      {info.notes.phases.length === 0 && <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("No phases yet")}</h2><p>{t("Write them in the tracker: a line like “## Phase 1: Read the code”, then one “- [ ] item” per step. Or ask a session to write it.")}</p><div className="row"><button className="btn btn--primary btn--sm" onClick={() => setNote("tracker.md")}>{t("Open the tracker")}</button><button className="btn btn--ghost btn--sm" onClick={() => onNewSession({ prompt: `Write a plan for this project in ${info.notes.dir}/plan.md, then ${info.notes.dir}/tracker.md with phases as "## Phase N: title" and "- [ ]" items. Ask me what I want first.` })}>{t("Ask a session")}</button></div></section>}
      {info.notes.phases.map((p) => {
        const done = p.items.filter((i) => i.done).length;
        const mine = ws.sessions.filter((s) => p.title && info.state.links[s.name] === p.title && s.status !== "discarded");
        return (
          <section key={`${p.line} ${p.title}`} className="card card--pad" style={{ padding: 16, gap: 12 }}>
            <div className="row" style={{ flexWrap: "wrap" }}><h2 className="in-grow" style={{ overflowWrap: "anywhere" }}>{p.title || t("Before the first phase")}</h2>
              {p.items.length > 0 && done === p.items.length ? <span className="chip chip--ok">{t("Done")}</span> : null}
              {p.title && <button className="btn btn--secondary btn--sm" onClick={() => start(p)}>{t("Start")}</button>}</div>
            {p.items.length > 0 && <Progress n={done} m={p.items.length} />}
            {mine.map((s) => <button key={s.name} className="pj-node" onClick={() => onOpenSession(s.terminal)}><span className="in-grow in-trunc">{t("Session {name}", { name: s.name })}</span>{stateChip(s, !!asks?.(s))}</button>)}
            <Checklist items={p.items} label={p.title ? t("Add to {title}", { title: p.title }) : t("Add an item")} onTick={(c: Check) => list("tick", c.line, c.text)} onEdit={(c, v) => list("edit", c.line, c.text, v)} onRemove={(c) => list("remove", c.line, c.text)} onAdd={(v) => (p.title ? list("add", p.line, p.title, v) : list("add", null, "", v))} />
          </section>
        );
      })}
      {note && <NoteDialog slug={slug} file={note} have={have.includes(note)} onError={onError} onClose={() => { setNote(null); refresh(); }} />}
    </div></div>
  );
}
