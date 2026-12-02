// A new Harness job: four questions, one per page, saved as a draft as you go.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { failed } from "../../api";
import { useNav } from "../../shell/nav";
import { listWorkspaces, WsInfo } from "../Sessions";
import { answerText, AnswerKind, Check, CheckKind, Draft, Estimate, hx, MIN_EXAMPLES, Preset, Template, withAside } from "./hx";
import { ANSWER_WORDS, CHECK_WORDS, JUDGE_WARNING, PRESET_WORDS, TEMPLATE_WORDS } from "./words";
import { ExamplesStep } from "./Examples";
import { TryCheck } from "./parts";

/** localStorage: the name of the draft being set up (so the Harness page can offer "Continue"), and whether a job was
 * ever started (Ask me before each change is on by default the first time). */
export const DRAFT_KEY = "rinne-harness-draft";
const MADE_KEY = "rinne-harness-made";
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private window */ } } };

const empty = (): Draft => ({ name: "", job: "", template: "blank", instructions: "", answer_kind: "text", examples: [], check: { kind: "exact", ignore_case: true }, practice: { preset: "normal", ask_each: !store.get(MADE_KEY) } });
const QUESTIONS = [t("What job should it get better at?"), t("Show it some examples."), t("How should an answer be judged?"), t("How much should it practise?")];
const CHECKS: CheckKind[] = ["exact", "labels", "contains", "number", "fields", "claude", "python"];
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const PY = `def score(output, label):
    """output: Claude's answer (text). label: the right answer for this example.
    Return {"score": 0..1, "failed": [short names of what was wrong]}."""
    ok = output.strip().lower() == str(label).strip().lower()
    return {"score": 1.0 if ok else 0.0, "failed": [] if ok else ["exact match"]}
`;

/** Why the Next button is off on this question, in plain words; null when it may go on. */
function blocker(d: Draft, step: number): string | null {
  if (step === 0) return !d.name.trim() ? t("Give the job a name.") : !d.instructions.trim() ? t("Write the instructions Claude starts with.") : null;
  if (step === 1) { const n = d.examples.filter((e) => e.input.trim() && answerText(e.answer).trim()).length; return n < MIN_EXAMPLES ? t("Add at least {min} examples with a right answer ({n} so far).", { min: MIN_EXAMPLES, n }) : null; }
  if (step === 2) {
    const c = d.check;
    if (c.kind === "claude" && !c.rubric?.trim()) return t("Describe what a good answer looks like.");
    if (c.kind === "python" && !c.code?.trim()) return t("Write the Python check.");
    if (c.kind === "contains" && !(c.words?.length || c.must_not?.length)) return t("Add at least one word.");
    if (c.kind === "fields" && !c.fields?.length) return t("Name the fields to check.");
  }
  return null;
}

export function NewJob({ draft: draftName, template, onError }: { draft?: string; template?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [d, setD] = useState<Draft>(empty);
  const [step, setStep] = useState(0);
  const [seen, setSeen] = useState(0);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [saved, setSaved] = useState<"" | "saving" | "saved">("");
  const [busy, setBusy] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const loaded = useRef(false);

  useEffect(() => {
    hx.templates().then((ts) => {
      setTemplates(ts);
      if (draftName) hx.draftGet(draftName).then((x) => { if (x) setD(x); loaded.current = true; }).catch((e) => { onError(failed(t("open the draft"), e)); loaded.current = true; });
      else { const tp = ts.find((x) => x.id === template); if (tp) setD(apply(empty(), tp)); loaded.current = true; }
    }).catch((e) => onError(failed(t("load the starting points"), e)));
  }, []);
  // Saved as a draft as you go (once it has a name).
  useEffect(() => {
    if (!loaded.current || !d.name.trim()) return;
    setSaved("saving");
    const h = setTimeout(() => hx.draftSave(d).then(() => { setSaved("saved"); store.set(DRAFT_KEY, d.name); }).catch((e) => { setSaved(""); onError(failed(t("save the draft"), e)); }), 600);
    return () => clearTimeout(h);
  }, [d]);
  useEffect(() => { h1.current?.focus(); }, [step]);

  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const why = blocker(d, step);
  const to = (s: number) => { setStep(s); setSeen((v) => Math.max(v, s)); };
  async function start() {
    setBusy(true);
    try {
      const name = await hx.create({ ...d, name: d.name.trim(), examples: withAside(d.examples) }, true);
      store.set(DRAFT_KEY, null); store.set(MADE_KEY, "1");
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
      </nav>
      <header className="hx-q">
        <span className="small">{t("Question {n} of 4", { n: step + 1 })}</span>
        <h1 ref={h1} tabIndex={-1}>{QUESTIONS[step]}</h1>
      </header>
      {step === 0 && <JobStep d={d} set={set} templates={templates} onError={onError} />}
      {step === 1 && <ExamplesStep d={d} set={set} onError={onError} />}
      {step === 2 && <CheckStep d={d} set={set} onError={onError} />}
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

/** Picking a starting point fills everything after it; the name and sentence you typed stay. */
function apply(d: Draft, tp: Template): Draft {
  return { ...d, template: tp.id, job: d.job || (TEMPLATE_WORDS[tp.id]?.blurb ?? tp.blurb), instructions: tp.instructions, answer_kind: tp.answer_kind, choices: tp.choices, check: tp.check, examples: tp.sample?.length ? tp.sample : d.examples.length ? d.examples : [] };
}

function JobStep({ d, set, templates, onError }: { d: Draft; set: (p: Partial<Draft>) => void; templates: Template[]; onError: (m: string) => void }) {
  const [wss, setWss] = useState<WsInfo[] | null>(null);
  useEffect(() => { if (d.template === "session" && !wss) listWorkspaces().then(setWss).catch((e) => onError(failed(t("list your sessions"), e))); }, [d.template]);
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
                <input type="radio" name="hx-template" checked={d.template === tp.id} onChange={() => set(apply(d, tp))} />
                <span><b>{w.title}</b><span className="small">{w.blurb}</span>{tp.sample?.length ? <span className="small hx-has">{t("Comes with {n} sample examples", { n: tp.sample.length })}</span> : null}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {d.template === "session" && (
        <label className="field">{t("Which session")}
          <select className="input" value={d.from_session ? `${d.from_session.slug}\n${d.from_session.name}` : ""} onChange={(e) => fromSession(e.target.value)}>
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

function CheckStep({ d, set, onError }: { d: Draft; set: (p: Partial<Draft>) => void; onError: (m: string) => void }) {
  const c = d.check;
  const setC = (p: Partial<Check>) => set({ check: { ...c, ...p } });
  return (
    <div className="stack" style={{ gap: 24 }}>
      <fieldset className="hx-fieldset">
        <legend className="hx-sr">{t("How should an answer be judged?")}</legend>
        <div className="hx-checks">
          {CHECKS.map((k) => (
            <label key={k} className="hx-pick hx-pick--wide">
              <input type="radio" name="hx-check" checked={c.kind === k} onChange={() => setC({ kind: k, code: k === "python" ? c.code || PY : c.code, allowed: k === "labels" ? d.choices : c.allowed })} />
              <span><b>{CHECK_WORDS[k].title}</b><span className="small">{CHECK_WORDS[k].example}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      {c.kind === "exact" && <label className="row small"><input type="checkbox" checked={!!c.ignore_case} onChange={(e) => setC({ ignore_case: e.target.checked })} />{t("Capital letters and extra spaces do not matter")}</label>}
      {c.kind === "contains" && (
        <div className="grid2 hx-grid2">
          <label className="field">{t("It must say these words")}<input className="input" defaultValue={(c.words ?? []).join(", ")} onChange={(e) => setC({ words: list(e.target.value) })} placeholder={t("refund, sorry")} /></label>
          <label className="field">{t("It must not say these")}<input className="input" defaultValue={(c.must_not ?? []).join(", ")} onChange={(e) => setC({ must_not: list(e.target.value) })} placeholder={t("guarantee")} /></label>
        </div>
      )}
      {c.kind === "number" && <label className="field" style={{ maxWidth: 240 }}>{t("How far off it may be (±)")}<input className="input" type="number" min={0} step="any" value={c.tolerance ?? 0} onChange={(e) => setC({ tolerance: Math.max(0, Number(e.target.value) || 0) })} /></label>}
      {c.kind === "fields" && <label className="field">{t("The fields to check")}<input className="input" defaultValue={(c.fields ?? []).join(", ")} onChange={(e) => setC({ fields: list(e.target.value) })} placeholder={t("amount, date, vendor")} /></label>}
      {c.kind === "claude" && (
        <>
          <label className="field">{t("Describe a good answer")}<textarea className="textarea" rows={3} value={c.rubric ?? ""} onChange={(e) => setC({ rubric: e.target.value })} placeholder={t("Mentions the root cause and is under 3 sentences.")} /></label>
          <p className="hx-note hx-note--warn" role="note">{JUDGE_WARNING}</p>
        </>
      )}
      {c.kind === "python" && (
        <label className="field">{t("Your Python check")}<textarea className="textarea mono" rows={8} spellCheck={false} value={c.code ?? ""} onChange={(e) => setC({ code: e.target.value })} />
          <span className="small hx-plain">{t("Plain Python 3.10+, no AI. Claude never sees it.")}</span></label>
      )}
      <TryCheck key={c.kind} check={c} examples={d.examples} kind={d.answer_kind} onError={onError} />
    </div>
  );
}

function PracticeStep({ d, set, onError }: { d: Draft; set: (p: Partial<Draft>) => void; onError: (m: string) => void }) {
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
