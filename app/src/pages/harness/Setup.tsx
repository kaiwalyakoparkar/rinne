// A new Harness job: four questions, one per page, saved as a draft as you go.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { api, failed } from "../../api";
import { useNav } from "../../shell/nav";
import { listWorkspaces, WsInfo } from "../Sessions";
import { answerText, AnswerKind, ChatSource, discarded, Draft, Estimate, hx, MIN_EXAMPLES, Overview, practiceOf, Preset, Template, uniqueName, withAside } from "./hx";
import { ANSWER_WORDS, PRESET_WORDS, TEMPLATE_WORDS } from "./words";
import { ExamplesStep } from "./Examples";
import { CheckPicker, checkBlocker, RECOMMENDED } from "./Check";
import { FromChat } from "./FromChat";

/** localStorage: whether a job was ever started (Ask me before each change is on by default the first time). */
export const MADE_KEY = "rinne-harness-made";
export const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private window */ } } };

const empty = (): Draft => ({ name: "", job: "", template: "blank", instructions: "", answer_kind: "text", examples: [], check: { kind: "exact", ignore_case: true }, practice: { preset: "normal", ask_each: !store.get(MADE_KEY) } });
const QUESTIONS = [t("What job should it get better at?"), t("Show it some examples."), t("How should an answer be judged?"), t("How much should it practise?")];
/** Why the Next button is off on this question, in plain words; null when it may go on. */
export function blocker(d: Draft, step: number): string | null {
  if (step === 0) return !d.name.trim() ? t("Give the job a name.") : !d.instructions.trim() ? t("Write the instructions Claude starts with.") : null;
  if (step === 1) { const n = d.examples.filter((e) => e.input.trim() && answerText(e.answer).trim()).length; return n < MIN_EXAMPLES ? t("Add at least {min} examples with a right answer ({n} so far).", { min: MIN_EXAMPLES, n }) : null; }
  return step === 2 ? checkBlocker(d.check) : null;
}

type NewJobProps = { draft?: string; template?: string; from?: { slug: string; name: string }; step?: number; fromChat?: { source: ChatSource; picked: string[] }; onError: (m: string) => void };
/** A job built from a chat opens as the job sheet (FromChat), and so does its saved draft; anything else is the wizard. */
export function NewJob(p: NewJobProps) {
  const [sheet, setSheet] = useState<Draft | null | undefined>(p.draft && !p.fromChat ? undefined : null);
  useEffect(() => { if (sheet === undefined) hx.draftGet(p.draft!).then((x) => setSheet(x?.from_chat ? x : null), () => setSheet(null)); }, []);
  if (p.fromChat) return <FromChat build={p.fromChat} onError={p.onError} />;
  if (sheet === undefined) return null;
  return sheet ? <FromChat draft={sheet} savedAs={p.draft} onError={p.onError} /> : <Wizard {...p} />;
}

function Wizard({ draft: draftName, template, from, step: at, onError }: NewJobProps) {
  const go = useNav();
  const [d, setD] = useState<Draft>(empty);
  const [step, setStep] = useState(Math.min(3, Math.max(0, at ?? 0)));
  const [seen, setSeen] = useState(step);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [saved, setSaved] = useState<"" | "saving" | "saved">("");
  const [busy, setBusy] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const loaded = useRef(false);
  /** The name the draft was last saved under ("" = not saved yet); after Discard nothing saves again. */
  const savedAs = useRef(draftName ?? "");
  const gone = useRef(false);

  // Names already taken by a job or a draft: a starting point's name ("Tag issues") becomes "Tag issues 2" then.
  const [taken, setTaken] = useState<string[]>([]);
  const autoName = (tp: Template, names: string[]) => (tp.id === "blank" || tp.id === "session" ? "" : uniqueName(TEMPLATE_WORDS[tp.id]?.title ?? tp.title, names));
  /** A starting point fills in everything after it, and its name unless you typed one. */
  const pickTp = (x: Draft, tp: Template, names = taken) => {
    const was = templates.find((p) => p.id === x.template);
    const typed = !!x.name.trim() && !(was && x.name === autoName(was, names));
    return { ...apply(x, tp, was), name: typed ? x.name : autoName(tp, names) };
  };
  useEffect(() => {
    const names = Promise.all([api.workflowList().catch(() => []), hx.drafts().catch(() => [])]).then(([ws, ds]) => [...ws.flatMap((w) => [w.name, w.title]), ...ds.map((x) => x.name)]);
    Promise.all([hx.templates(), names]).then(([ts, names]) => {
      setTemplates(ts);
      setTaken(names);
      if (draftName) hx.draftGet(draftName).then((x) => { if (x) { setD(x); if (x.step != null && at == null) { setStep(x.step); setSeen(x.step); } } loaded.current = true; }).catch((e) => { onError(failed(t("open the draft"), e)); loaded.current = true; });
      else {
        // Opened for one starting point ("Try it with 20 sample issues"): filled in, with a name.
        const tp = ts.find((x) => x.id === template);
        if (tp) setD(pickTp(empty(), tp, names));
        loaded.current = true;
      }
    }).catch((e) => onError(failed(t("load the starting points"), e)));
  }, []);
  // Saved as a draft as you go (once it has a name).
  useEffect(() => {
    if (!loaded.current || gone.current || !d.name.trim()) return;
    setSaved("saving");
    const h = setTimeout(() => { if (!gone.current) hx.draftSave({ ...d, step }, savedAs.current || undefined).then(() => { savedAs.current = d.name; setSaved("saved"); }).catch((e) => { setSaved(""); onError(failed(t("save the draft"), e)); }); }, 600);
    return () => clearTimeout(h);
  }, [d, step]);
  useEffect(() => { h1.current?.focus(); }, [step]);

  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const why = blocker(d, step);
  const to = (s: number) => { setStep(s); setSeen((v) => Math.max(v, s)); };
  /** Throws the draft away and goes back to the Harness, which offers Undo. */
  function discard() {
    gone.current = true;
    const name = savedAs.current;
    if (!name) return go({ page: "harness" });
    hx.draftDelete(name).then(() => { discarded.draft = { ...d, step }; go({ page: "harness" }); }, (e) => { gone.current = false; onError(failed(t("discard the draft"), e)); });
  }
  async function start() {
    setBusy(true);
    try {
      const name = await hx.create({ ...d, name: d.name.trim(), examples: withAside(d.examples) }, true);
      store.set(MADE_KEY, "1");
      go({ page: "workflow", name });
    } catch (e) { onError(failed(t("start practising"), e)); } finally { setBusy(false); }
  }

  return (
    <div className="main--centered hx-setup"><div>
      <nav aria-label={t("Setup progress")} className="hx-dots">
        <ol>
          {QUESTIONS.map((q, i) => (
            <li key={i}>
              <button type="button" aria-current={i === step ? "step" : undefined} disabled={i > seen && !!blocker(d, i - 1)} onClick={() => to(i)} title={q}
                aria-label={t("Question {n} of 4: {q}", { n: i + 1, q })} data-done={i < step || undefined}><span aria-hidden /></button>
            </li>
          ))}
        </ol>
        <span className="small" aria-live="polite">{saved === "saving" ? t("Saving draft…") : saved === "saved" ? t("Draft saved") : ""}</span>
        {savedAs.current && <button type="button" className="btn btn--ghost btn--sm" onClick={discard}>{t("Discard setup")}</button>}
      </nav>
      <header className="hx-q">
        <span className="small">{t("Question {n} of 4", { n: step + 1 })}</span>
        <h1 ref={h1} tabIndex={-1}>{QUESTIONS[step]}</h1>
      </header>
      {step === 0 && <JobStep d={d} set={set} pick={(tp) => setD((x) => pickTp(x, tp))} templates={templates} from={from} onError={onError} />}
      {step === 1 && <ExamplesStep d={d} set={set} onError={onError} />}
      {step === 2 && <CheckPicker check={d.check} setCheck={(check) => set({ check })} choices={d.choices} examples={d.examples} kind={d.answer_kind} recommended={RECOMMENDED[d.answer_kind]} onError={onError} />}
      {step === 3 && <PracticeStep d={d} set={set} onError={onError} />}
      <footer className="hx-foot">
        {step > 0 ? <button type="button" className="btn btn--secondary" onClick={() => to(step - 1)}>{t("Back")}</button> : <button type="button" className="btn btn--ghost" onClick={() => go({ page: "harness" })}>{t("Cancel")}</button>}
        <span className="small hx-why" id="hx-why">{why}</span>
        {step < 3 ? <button type="button" className="btn btn--primary" disabled={!!why} aria-describedby="hx-why" onClick={() => to(step + 1)}>{t("Next")}</button>
          : <button type="button" className="btn btn--primary" disabled={busy || !!why} onClick={start}>{busy ? t("Starting…") : t("Start practising")}</button>}
      </footer>
    </div></div>
  );
}

const blurb = (tp: Template) => TEMPLATE_WORDS[tp.id]?.blurb ?? tp.blurb;
/** Picking a starting point fills everything after it; the name and sentence you typed stay. `was`: the starting
 * point picked before, whose own sentence is replaced, not kept as if typed. */
function apply(d: Draft, tp: Template, was?: Template): Draft {
  const typed = !!d.job.trim() && !(was && d.job === blurb(was));
  return { ...d, template: tp.id, job: typed ? d.job : blurb(tp), instructions: tp.instructions, answer_kind: tp.answer_kind, choices: tp.choices, check: tp.check, examples: tp.sample?.length ? tp.sample : d.examples.length ? d.examples : [] };
}

function JobStep({ d, set, pick, templates, from, onError }: { d: Draft; set: (p: Partial<Draft>) => void; pick: (tp: Template) => void; templates: Template[]; from?: { slug: string; name: string }; onError: (m: string) => void }) {
  const go = useNav();
  const [wss, setWss] = useState<WsInfo[] | null>(null);
  useEffect(() => { if (d.template === "session" && !wss) listWorkspaces().then(setWss).catch((e) => onError(failed(t("list your sessions"), e))); }, [d.template]);
  // "Make a Harness job from this" on a session: that session is already chosen.
  useEffect(() => { if (from && d.template === "session" && !d.from_session) fromSession(`${from.slug}\n${from.name}`); }, [d.template]);
  async function fromSession(v: string) {
    const [slug, name] = v.split("\n");
    if (!slug) return set({ from_session: undefined });
    try {
      const x = await invoke<{ task: string; rules: string[] }>("session_draft", { slug, name });
      set({ from_session: { slug, name }, instructions: [x.task, ...x.rules.map((r) => `- ${r}`)].join("\n") });
    } catch (e) { onError(failed(t("read that session"), e)); }
  }
  return (
    <div className="stack" style={{ gap: 24 }}>
      <div className="grid2 hx-grid2">
        <label className="field">{t("Name")}<input className="input" autoComplete="off" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("Tag new issues")} /></label>
        <label className="field">{t("What it does, in one sentence")}<input className="input" value={d.job} onChange={(e) => set({ job: e.target.value })} placeholder={t("Picks tags for each new GitHub issue.")} /></label>
      </div>
      <fieldset className="hx-fieldset">
        <legend>{t("Pick a starting point")}</legend>
        <p className="small">{t("It fills in the next questions for you. You can change all of it.")}</p>
        <div className="hx-picks">
          {templates.map((tp) => {
            const w = TEMPLATE_WORDS[tp.id] ?? { title: tp.title, blurb: tp.blurb };
            return (
              <label key={tp.id} className="hx-pick">
                <input type="radio" name="hx-template" checked={d.template === tp.id} onChange={() => pick(tp)} />
                <span><b>{w.title}</b><span className="small">{w.blurb}</span>{tp.sample?.length ? <span className="small hx-has">{t("Comes with {n} sample examples", { n: tp.sample.length })}</span> : null}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {d.template === "session" && (
        <label className="field">{t("Which session")}
          <select className="input" value={d.from_session ? `${d.from_session.slug}\n${d.from_session.name}` : ""} onChange={(e) => { const [slug, name] = e.target.value.split("\n"); if (slug) go({ page: "sessions", session: `${slug}--${name}`, pick: true }); }}>
            <option value="">{wss ? t("Choose a session…") : t("Loading…")}</option>
            {wss?.map((w) => <optgroup key={w.slug} label={w.slug}>{w.sessions.map((s) => <option key={s.name} value={`${w.slug}\n${s.name}`}>{s.title || s.name}</option>)}</optgroup>)}
          </select>
        </label>
      )}
      <label className="field">{t("What kind of answer does it give?")}
        <select className="input" value={d.answer_kind} onChange={(e) => set({ answer_kind: e.target.value as AnswerKind })}>
          {(Object.keys(ANSWER_WORDS) as AnswerKind[]).map((k) => <option key={k} value={k}>{ANSWER_WORDS[k]}</option>)}
        </select>
      </label>
      <label className="field">{t("The instructions Claude starts with")}
        <textarea className="textarea" rows={6} value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} />
        <span className="small hx-plain">{t("You can leave this as it is; it will improve them.")}</span>
      </label>
    </div>
  );
}

/** Start practising / Practise more on a job's page: question 4 (how much, what it costs, Ask me, More options) with
 * the job's last choice picked, then it starts. Escape or Cancel closes it without starting. */
export function PracticeDialog({ name, o, onClose, onStarted, onError }: { name: string; o: Overview; onClose: () => void; onStarted: () => void; onError: (m: string) => void }) {
  // The estimate needs the job as a draft: its examples (set-aside ones marked) and its check.
  const [d, setD] = useState<Draft>(() => ({ name: o.name || name, job: o.job, template: "", instructions: "", answer_kind: o.answer_kind, examples: o.examples, check: o.check, practice: practiceOf(o) }));
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("input:checked")?.focus();
    return () => back?.focus();
  }, []);
  async function start() {
    setBusy(true);
    try { await hx.practise(name, d.practice); onStarted(); } catch (e) { onError(failed(t("start practising"), e)); setBusy(false); }
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="hx-pd-h" className="hx-overlay" onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if (e.key === "Tab" && box.current) { // keep Tab inside the dialog
        const f = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled),input,select,summary")];
        const edge = e.shiftKey ? f[0] : f[f.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      }
    }}>
      <div ref={box} className="card card--pad hx-dialog">
        <div className="row"><h2 id="hx-pd-h">{t("How much should it practise?")}</h2><button type="button" className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={onClose} aria-label={t("Close")}>✕</button></div>
        <PracticeStep d={d} set={(p) => setD((x) => ({ ...x, ...p }))} onError={onError} />
        <div className="row">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={start}>{busy ? t("Starting…") : t("Start practising")}</button>
          <button type="button" className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button>
        </div>
      </div>
    </div>
  );
}

export function PracticeStep({ d, set, onError }: { d: Draft; set: (p: Partial<Draft>) => void; onError: (m: string) => void }) {
  const [est, setEst] = useState<Estimate | null>(null);
  const p = d.practice;
  const setP = (x: Partial<typeof p>) => set({ practice: { ...p, ...x } });
  useEffect(() => { setEst(null); hx.estimate({ ...d, examples: withAside(d.examples) }).then(setEst).catch((e) => onError(failed(t("estimate the cost"), e))); }, [p.preset, d.check.kind]);
  return (
    <div className="stack" style={{ gap: 24 }}>
      <fieldset className="hx-fieldset">
        <legend className="hx-sr">{t("How much should it practise?")}</legend>
        <div className="hx-presets">
          {(["quick", "normal", "thorough"] as Preset[]).map((k) => (
            <label key={k} className="hx-pick">
              <input type="radio" name="hx-preset" checked={p.preset === k} onChange={() => setP({ preset: k })} />
              <span><b>{PRESET_WORDS[k].title}</b><span className="small">{PRESET_WORDS[k].blurb}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="hx-estimate" role="status">
        {est ? t("About {runs} Claude runs, on your Claude plan, about {minutes} minutes.", { runs: est.runs + est.coach_calls + est.judge_calls, minutes: Math.max(1, Math.round(est.minutes)) }) : t("Working out how long it takes…")}
        {est && est.judge_calls > 0 && <span className="small">{" "}{t("{n} of them are Claude judging answers.", { n: est.judge_calls })}</span>}
      </p>
      <label className="hx-pick hx-pick--wide">
        <input type="checkbox" checked={p.ask_each} onChange={(e) => setP({ ask_each: e.target.checked })} />
        <span><b>{t("Ask me before each change")}</b><span className="small">{t("Before trying an idea, it shows you the change and waits. Good for your first job.")}</span></span>
      </label>
      <details className="hx-more">
        <summary>{t("More options")}</summary>
        <div className="grid2 hx-grid2">
          <label className="field">{t("Model doing the job")}<select className="input" value={p.model ?? ""} onChange={(e) => setP({ model: e.target.value || undefined })}><option value="">{t("Default (Haiku)")}</option><option value="haiku">Haiku</option><option value="sonnet">Sonnet</option><option value="opus">Opus</option></select></label>
          <label className="field">{t("Model for the coach")}<select className="input" value={p.coach_model ?? ""} onChange={(e) => setP({ coach_model: e.target.value || undefined })}><option value="">{t("Default (Sonnet)")}</option><option value="haiku">Haiku</option><option value="sonnet">Sonnet</option><option value="opus">Opus</option></select></label>
        </div>
        <p className="small">{t("The coach suggests one change to the instructions at a time. It never sees the right answers.")}</p>
      </details>
    </div>
  );
}
