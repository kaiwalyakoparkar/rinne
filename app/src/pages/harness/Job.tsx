// A Harness job's page: the result, what it learned, where it still goes wrong, the examples, the check, Use it, and
// Details (the expert tabs, unchanged).
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { api, failed } from "../../api";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { useLive } from "../loopStore";
import { WorkflowDetails } from "../Harness";
import { Answer, answerText, hx, Overview, parseAnswer, tallyText } from "./hx";
import { CheckSummary, Diff, Switch, TryCheck } from "./parts";
import { Story } from "./Story";

/** A tiny line of how often it was right, practice by practice. */
export function Spark({ points, label }: { points: number[]; label: string }) /* points: 0–100 */ {
  if (points.length < 2) return null;
  // Scaled to its own low and high (at least 10 points apart), so a small gain still shows as a rise.
  const lo = Math.min(...points), span = Math.max(10, Math.max(...points) - lo);
  const w = 120, h = 32, x = (i: number) => (i * w) / (points.length - 1), y = (p: number) => h - 4 - ((p - lo) / span) * (h - 8);
  return (
    <svg className="hx-spark" width={w} height={h} viewBox={`-2 0 ${w + 4} ${h}`} role="img" aria-label={label}>
      <polyline points={points.map((p, i) => `${x(i)},${y(p)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={x(points.length - 1)} cy={y(points[points.length - 1])} r="3" fill="var(--accent)" />
    </svg>
  );
}

export function JobPage({ name, tab, onError }: { name: string; tab?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [o, setO] = useState<Overview | null>(null);
  const [instr, setInstr] = useState("");
  const [gone, setGone] = useState("");
  const live = useLive(name);
  const useRef_ = useRef<HTMLElement>(null);
  const exRef = useRef<HTMLElement>(null);
  const load = () => {
    hx.overview(name).then(setO).catch((e) => setGone(String(e)));
    api.workflowRead(name).then((f) => setInstr(f.instructions)).catch(() => {});
  };
  useEffect(() => { load(); }, [name]);
  useEffect(() => { if (tab === "use" && o) useRef_.current?.scrollIntoView({ block: "start" }); }, [tab, !!o]);
  const details = !!tab && tab !== "use";
  if (gone && !o) return <div className="main"><div className="empty"><h2 style={{ color: "var(--ink)" }}>{t("This job could not be opened")}</h2><p>{gone}</p><button className="btn btn--secondary" onClick={() => go({ page: "harness" })}>{t("Back to all jobs")}</button></div></div>;
  if (!o) return <div className="main"><p className="sub">{t("Loading…")}</p></div>;
  const running = o.running || (!!live && !live.summary && !live.error);
  const points = o.history.map((h) => h.pct);
  const practise = () => hx.practise(name, { preset: "normal", ask_each: true }).then(load).catch((e) => onError(failed(t("start practising"), e)));
  const go_ = (r: React.RefObject<HTMLElement | null>) => { r.current?.scrollIntoView({ block: "start" }); r.current?.querySelector<HTMLElement>("h2")?.focus(); };
  return (
    <div className="main hx-job">
      <a className="small hx-back" href="#" onClick={(e) => { e.preventDefault(); go({ page: "harness" }); }}>{icons.back}{t("All jobs")}</a>
      <header className="hx-hero">
        <div className="titles">
          <h1>{name}</h1>
          {o.job && <p className="sub">{o.job}</p>}
        </div>
        <div className="hx-result">
          <div className="hx-big">{o.now.of ? tallyText(o.now, o.binary) : t("Not tried yet")}</div>
          <div className="row" style={{ gap: 12 }}>
            {o.before && <span className="small">{t("was {x}", { x: tallyText(o.before, o.binary) })}</span>}
            <Spark points={points} label={t("How often it was right, from first to now")} />
          </div>
        </div>
        <div className="actions">
          <button type="button" className="btn btn--primary" onClick={() => go_(useRef_)}>{t("Use it")}</button>
          <button type="button" className="btn btn--secondary" disabled={running} title={running ? t("It is practising now") : undefined} onClick={practise}>{t("Practise more")}</button>
          <button type="button" className="btn btn--secondary" onClick={() => go_(exRef)}>{t("Add examples")}</button>
        </div>
      </header>
      {o.final && (
        <p className="hx-final">{icons.check}{o.binary
          ? t("Checked on the {of} set-aside examples: {right} of {of} right (it was {before} of {of} before).", { of: o.final.of, right: o.final.right, before: o.final.before_right })
          : t("Checked on the set-aside examples: {pct} % (it was {before} % before).", { pct: Math.round((100 * o.final.right) / Math.max(1, o.final.of)), before: Math.round((100 * o.final.before_right) / Math.max(1, o.final.of)) })}</p>
      )}
      <Story name={name} binary={o.binary} running={running} onChanged={load} onError={onError} />
      <Learned name={name} o={o} instructions={instr} onChanged={load} onError={onError} />
      <Misses name={name} o={o} onChanged={load} onError={onError} />
      <section ref={exRef} className="card card--pad" aria-labelledby="hx-ex-h"><Examples name={name} o={o} onChanged={load} onError={onError} /></section>
      <section className="card card--pad" aria-labelledby="hx-chk-h">
        <h2 id="hx-chk-h" tabIndex={-1}>{t("How answers are judged")}</h2>
        <CheckSummary check={o.check} />
        <TryCheck check={o.check} examples={o.examples} kind={o.answer_kind} onError={onError} />
      </section>
      <section ref={useRef_} className="card card--pad" aria-labelledby="hx-use-h"><UseIt name={name} o={o} onError={onError} /></section>
      <section className="hx-detailswrap" aria-labelledby="hx-det-h">
        <button type="button" id="hx-det-h" className="hx-detailsbtn" aria-expanded={details} onClick={() => go({ page: "workflow", name, tab: details ? undefined : "rounds" })}>
          <span aria-hidden className="hx-caret">{details ? "▾" : "▸"}</span>{t("Details")}<span className="small">{t("For experts: every practice step, every run, and the files behind this job.")}</span>
        </button>
        {details && <WorkflowDetails name={name} tab={tab} onError={onError} />}
      </section>
    </div>
  );
}

const VERDICT: Record<string, [string, string]> = { kept: ["chip--ok", t("Kept")], undone: ["chip--neutral", t("Tried, undone")], blocked: ["chip--danger", t("Stopped by a safety rule")] };

function Learned({ name, o, instructions, onChanged, onError }: { name: string; o: Overview; instructions: string; onChanged: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(-1);
  // Lines that a kept change added are highlighted in the instructions.
  const added = new Set(o.learned.filter((l) => l.verdict === "kept").flatMap((l) => l.diff.split("\n").filter((x) => x[0] === "+" && !x.startsWith("+++")).map((x) => x.slice(1).trim())));
  async function undo(round: number) {
    setBusy(round);
    try { await hx.undo(name, round); onChanged(); } catch (e) { onError(failed(t("undo this change"), e)); } finally { setBusy(-1); }
  }
  return (
    <section className="card card--pad" aria-labelledby="hx-l-h">
      <h2 id="hx-l-h">{t("What it learned")}</h2>
      <p className="small">{t("The instructions Claude follows now. Lines it added while practising are marked.")}</p>
      {instructions && <div className="hx-instr">{instructions.split("\n").map((l, i) => added.has(l.trim()) && l.trim() ? <mark key={i}>{l}</mark> : <span key={i}>{l || " "}</span>)}</div>}
      {o.learned.length === 0 ? <p className="small">{t("No changes yet. Practise to let it try some.")}</p> : (
        <ol className="hx-changes">
          {[...o.learned].reverse().map((l) => (
            <li key={l.round}>
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                <span className={`chip ${VERDICT[l.verdict]?.[0] ?? "chip--neutral"}`}>{VERDICT[l.verdict]?.[1] ?? l.verdict}</span>
                <b style={{ flex: 1, minWidth: 200 }}>{l.reason}</b>
                {l.verdict === "kept" && <button type="button" className="btn btn--ghost btn--sm" disabled={busy === l.round} onClick={() => undo(l.round)}>{busy === l.round ? t("Undoing and checking again…") : t("Undo this change")}</button>}
              </div>
              {l.predicted && <span className="small">{t("It expected: {x}", { x: l.predicted })}</span>}
              {l.diff && <Diff diff={l.diff} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Misses({ name, o, onChanged, onError }: { name: string; o: Overview; onChanged: () => void; onError: (m: string) => void }) {
  const [why, setWhy] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, string>>({});
  async function fine(id: string, said: string) {
    try { await hx.fixAnswer(name, id, parseAnswer(said.replace(/^[A-Z][A-Z _]*:\s*/, ""), o.answer_kind, o.check.fields)); setDone({ ...done, [id]: t("The right answer is now what it said.") }); onChanged(); } catch (e) { onError(failed(t("fix the right answer"), e)); }
  }
  async function lesson(id: string) {
    try { await hx.lesson(name, id, why[id].trim()); const { [id]: _, ...rest } = why; setWhy(rest); setDone({ ...done, [id]: t("Saved as a lesson. The coach must keep it.") }); } catch (e) { onError(failed(t("save the lesson"), e)); }
  }
  return (
    <section className="card card--pad" aria-labelledby="hx-m-h">
      <h2 id="hx-m-h">{t("Where it still goes wrong")}</h2>
      {o.misses.length === 0 ? <p className="small">{o.now.of ? t("No misses in the last try. Add harder examples to push it further.") : t("Nothing yet: it has not tried your examples.")}</p> : <>
        <p className="small">{t("The examples it got wrong in the last try. If its answer was actually fine, fix the right answer. If not, tell it why: that becomes a lesson it keeps.")}</p>
        <ul className="hx-misses">
          {o.misses.map((m) => (
            <li key={m.id}>
              <p className="hx-input">{m.input}</p>
              <div className="hx-vs">
                <div><span className="small">{t("It said")}</span><b className="hx-said">{m.said}</b></div>
                <div><span className="small">{t("The right answer")}</span><b>{answerText(m.expected)}</b></div>
              </div>
              {done[m.id] ? <p className="small" role="status">{icons.check} {done[m.id]}</p> : why[m.id] != null ? (
                <div className="row" style={{ flexWrap: "wrap" }}>
                  <label className="field" style={{ flex: 1, minWidth: 240 }}>{t("Why is it wrong?")}<input className="input" autoFocus value={why[m.id]} onChange={(e) => setWhy({ ...why, [m.id]: e.target.value })} placeholder={t("Logs count as steps to reproduce.")} onKeyDown={(e) => { if (e.key === "Enter" && why[m.id].trim()) lesson(m.id); if (e.key === "Escape") { const { [m.id]: _, ...rest } = why; setWhy(rest); } }} /></label>
                  <button type="button" className="btn btn--primary btn--sm" disabled={!why[m.id].trim()} onClick={() => lesson(m.id)}>{t("Save the lesson")}</button>
                </div>
              ) : (
                <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => fine(m.id, m.said)}>{t("This answer was actually fine")}</button>
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => setWhy({ ...why, [m.id]: "" })}>{t("Tell it why")}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </>}
    </section>
  );
}

function Examples({ name, o, onChanged, onError }: { name: string; o: Overview; onChanged: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [all, setAll] = useState(false);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const shown = o.examples.filter((e) => !e.aside);
  async function save() {
    if (!edit) return;
    try { await hx.fixAnswer(name, edit.id, parseAnswer(edit.text, o.answer_kind, o.check.fields) as Answer); setEdit(null); onChanged(); } catch (e) { onError(failed(t("change the right answer"), e)); }
  }
  return (
    <>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <h2 id="hx-ex-h" tabIndex={-1}>{t("Your examples")}</h2>
        <button type="button" className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "workflow", name, tab: "labels" })}>{t("Add examples from a file")}</button>
      </div>
      <p className="small">{t("{n} examples it practises on, and {k} set aside. The set-aside answers stay hidden until a final check has run, so they keep the check fair.", { n: shown.length, k: o.aside_count })}</p>
      <div className="hx-table hx-table--ro" role="table" aria-label={t("Your examples")}>
        <div className="hx-tr hx-th" role="row"><span role="columnheader">{t("What Claude gets")}</span><span role="columnheader">{t("The right answer")}</span><span role="columnheader"><span className="hx-sr">{t("Change")}</span></span></div>
        {(all ? shown : shown.slice(0, 8)).map((e) => (
          <div key={e.id} className="hx-tr" role="row">
            <span role="cell" className="hx-clip">{e.input}</span>
            <span role="cell">{edit?.id === e.id
              ? <input className="input" autoFocus aria-label={t("The right answer")} value={edit.text} onChange={(v) => setEdit({ id: e.id, text: v.target.value })} onKeyDown={(v) => { if (v.key === "Enter") save(); if (v.key === "Escape") setEdit(null); }} />
              : answerText(e.answer)}</span>
            <span role="cell">{edit?.id === e.id
              ? <button type="button" className="btn btn--primary btn--sm" onClick={save}>{t("Save")}</button>
              : <button type="button" className="btn btn--ghost btn--sm" aria-label={t("Change the right answer for: {x}", { x: e.input.slice(0, 40) })} onClick={() => setEdit({ id: e.id, text: answerText(e.answer) })}>{t("Change")}</button>}</span>
          </div>
        ))}
      </div>
      {shown.length > 8 && <button type="button" className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => setAll(!all)}>{all ? t("Show fewer") : t("Show all {n}", { n: shown.length })}</button>}
      <p className="small">{icons.lock} {t("{k} set-aside examples: answers hidden until the final check.", { k: o.aside_count })}</p>
    </>
  );
}

function UseIt({ name, o, onError }: { name: string; o: Overview; onError: (m: string) => void }) {
  const go = useNav();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ answer: string; run_id: string } | null>(null);
  const [fb, setFb] = useState<"" | "good" | "bad" | "sent">("");
  const [right, setRight] = useState("");
  const [agents, setAgents] = useState<string[] | null>(null);
  useEffect(() => { invoke<{ agent_workflows?: string[] }>("settings_get").then((s) => setAgents(s.agent_workflows ?? [])).catch(() => {}); }, []);
  async function run() {
    setBusy(true); setOut(null); setFb("");
    try { setOut(await hx.use(name, input)); } catch (e) { onError(failed(t("run it"), e)); } finally { setBusy(false); }
  }
  async function send(good: boolean) {
    if (!out) return;
    try { await hx.feedback(name, out.run_id, good, good ? undefined : parseAnswer(right, o.answer_kind, o.check.fields)); setFb("sent"); } catch (e) { onError(failed(t("save your feedback"), e)); }
  }
  const toggle = (v: boolean) => { const next = v ? [...(agents ?? []), name] : (agents ?? []).filter((x) => x !== name); setAgents(next); invoke("settings_set", { key: "agent_workflows", value: next }).catch((e) => onError(String(e))); };
  return (
    <>
      <h2 id="hx-use-h" tabIndex={-1}>{t("Use it")}</h2>
      <label className="field">{t("Try it on something new")}<textarea className="textarea" rows={3} value={input} onChange={(e) => setInput(e.target.value)} placeholder={t("Paste a new issue, message or text here.")} /></label>
      <div className="row"><button type="button" className="btn btn--primary btn--sm" disabled={busy || !input.trim()} onClick={run}>{busy ? t("Claude is on it…") : t("Run it now")}</button></div>
      {out && (
        <div className="hx-answer" role="status">
          <span className="small">{t("Its answer")}</span>
          <p>{out.answer}</p>
          {fb === "sent" ? <span className="small">{icons.check} {t("Thanks. This is now one of your examples.")}</span>
            : fb === "bad" ? (
              <div className="row" style={{ flexWrap: "wrap" }}>
                <label className="field" style={{ flex: 1, minWidth: 220 }}>{t("What is the right answer?")}<input className="input" autoFocus value={right} onChange={(e) => setRight(e.target.value)} /></label>
                <button type="button" className="btn btn--primary btn--sm" disabled={!right.trim()} onClick={() => send(false)}>{t("Add as an example")}</button>
              </div>
            ) : (
              <div className="row"><span className="small">{t("Was it right?")}</span>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => send(true)}>{t("Good")}</button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setFb("bad")}>{t("Not good")}</button></div>
            )}
        </div>
      )}
      <div className="hx-ways">
        <div><b>{t("On a schedule")}</b><span className="small">{t("Run it every day or every hour from Schedules.")}</span><button type="button" className="btn btn--ghost btn--sm" onClick={() => go({ page: "schedules" })}>{t("Open Schedules")}</button></div>
        <div><b>{t("As a flow step")}</b><span className="small">{t("Add it as one step of a flow.")}</span><button type="button" className="btn btn--ghost btn--sm" onClick={() => go({ page: "flows" })}>{t("Open Flows")}</button></div>
        <div><b>{t("In your sessions")}</b><span className="small">{t("New sessions are told about it and may run it when a task matches.")}</span>
          {agents && <Switch on={agents.includes(name)} label={t("New sessions may run {name}", { name })} onChange={toggle} />}</div>
      </div>
    </>
  );
}
