// Small pieces shared by the setup and a job's page.
import { Fragment, useState } from "react";
import { t } from "../../i18n";
import { failed } from "../../api";
import { Answer, answerText, Check, Example, hx, parseAnswer, AnswerKind, Tried } from "./hx";
import { CHECK_WORDS, JUDGE_WARNING } from "./words";

/** An answer as the user would write it: tags as chips, fields as a small list, text as text. With `raw` (what
 * Claude wrote, e.g. "LABELS: bug"), that text is on hover and under "Exactly what it wrote" when it differs. */
export function AnswerView({ a, raw }: { a: Answer; raw?: string }) {
  const body = Array.isArray(a) ? (a.length ? <span className="hx-tags">{a.map((x) => <span key={x} className="chip chip--neutral">{x}</span>)}</span> : <span className="small">{t("No tags")}</span>)
    : a && typeof a === "object" ? <dl className="hx-kv">{Object.entries(a).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v || "—"}</dd></Fragment>)}</dl>
    : <span>{a || "—"}</span>;
  const differs = raw != null && raw.trim() !== answerText(a).trim();
  return (
    <span className="hx-answerview" title={differs ? raw : undefined}>
      {body}
      {differs && <details className="hx-raw"><summary>{t("Exactly what it wrote")}</summary><pre>{raw}</pre></details>}
    </span>
  );
}

/** A change to the instructions, read as added / removed lines (file headers and hunk marks left out). */
export function Diff({ diff }: { diff: string }) {
  const lines = diff.split("\n").filter((l) => !/^(---|\+\+\+|@@|diff |index )/.test(l) && l.trim());
  if (!lines.length) return null;
  return (
    <div className="hx-diff" role="group" aria-label={t("The change")}>
      {lines.map((l, i) => l[0] === "+" ? <ins key={i}><span aria-hidden>+ </span>{l.slice(1)}</ins>
        : l[0] === "-" ? <del key={i}><span aria-hidden>− </span>{l.slice(1)}</del>
        : <span key={i}>{"  "}{l.slice(1)}</span>)}
    </div>
  );
}

/** The chosen check in words: its name, its example, and what it was given. */
export function CheckSummary({ check }: { check: Check }) {
  const w = CHECK_WORDS[check.kind];
  return (
    <div className="stack" style={{ gap: 6 }}>
      <b>{w.title}</b>
      <span className="small">{w.example}</span>
      {check.kind === "exact" && check.ignore_case && <span className="small">{t("Capital letters and extra spaces do not matter.")}</span>}
      {check.kind === "contains" && <span className="small">{t("Must say: {w}. Must not say: {n}.", { w: (check.words ?? []).join(", ") || "—", n: (check.must_not ?? []).join(", ") || "—" })}</span>}
      {check.kind === "number" && <span className="small">{t("Within ± {n}.", { n: check.tolerance ?? 0 })}</span>}
      {check.kind === "fields" && <span className="small">{t("Fields: {f}.", { f: (check.fields ?? []).join(", ") || "—" })}</span>}
      {check.kind === "claude" && <><blockquote className="hx-quote">{check.rubric}</blockquote><p className="hx-note hx-note--warn">{JUDGE_WARNING}</p></>}
      {check.kind === "python" && check.code && <pre className="trace" style={{ maxHeight: 200 }}>{check.code}</pre>}
    </div>
  );
}

/** "Try the check": an example's input and right answer (picked or typed) and an answer to judge. */
export function TryCheck({ check, examples, kind, fields, onError }: { check: Check; examples: Example[]; kind: AnswerKind; fields?: string[]; onError: (m: string) => void }) {
  const usable = examples.filter((e) => !e.aside && e.answer != null);
  const [pick, setPick] = useState(usable[0]?.id ?? "");
  const ex = usable.find((e) => e.id === pick);
  const [input, setInput] = useState(ex?.input ?? "");
  const [expected, setExpected] = useState(answerText(ex?.answer ?? null));
  const [answer, setAnswer] = useState("");
  const [out, setOut] = useState<Tried | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = (id: string) => { setPick(id); const e = usable.find((x) => x.id === id); setInput(e?.input ?? ""); setExpected(answerText(e?.answer ?? null)); setOut(null); };
  async function run() {
    setBusy(true);
    try { setOut(await hx.checkTry(check, input, parseAnswer(expected, kind, fields ?? check.fields) as Answer, answer)); }
    catch (e) { onError(failed(t("try the check"), e)); } finally { setBusy(false); }
  }
  return (
    <section className="hx-try" aria-labelledby="hx-try-h">
      <h3 id="hx-try-h">{t("Try the check")}</h3>
      <p className="small">{t("Type an answer Claude might give and see how it is judged.")}</p>
      {usable.length > 0 && (
        <label className="field">{t("Start from one of your examples")}
          <select className="input" value={pick} onChange={(e) => choose(e.target.value)}>
            <option value="">{t("None: type your own")}</option>
            {usable.slice(0, 200).map((e, i) => <option key={e.id} value={e.id}>{`${i + 1}. ${e.input.slice(0, 70)}`}</option>)}
          </select>
        </label>
      )}
      <div className="grid2 hx-grid2">
        <label className="field">{t("What Claude gets")}<textarea className="textarea" rows={2} value={input} onChange={(e) => setInput(e.target.value)} /></label>
        <label className="field">{t("The right answer")}<input className="input" value={expected} onChange={(e) => setExpected(e.target.value)} /></label>
      </div>
      <label className="field">{t("An answer to judge")}<input className="input" value={answer} onChange={(e) => { setAnswer(e.target.value); setOut(null); }} placeholder={t("Type an answer here")} /></label>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !answer.trim()} onClick={run}>{busy ? t("Judging…") : t("Judge this answer")}</button>
        {out && <span role="status" className={`chip ${out.right ? "chip--ok" : out.score > 0 ? "chip--warn" : "chip--danger"}`}>
          {out.right ? t("Right") : out.score > 0 ? t("{pct} % right", { pct: Math.round(out.score * 100) }) : t("Wrong")}</span>}
        {out?.reason && <span className="small">{out.reason}</span>}
      </div>
    </section>
  );
}

/** A switch (role=switch) in Rinne's look. */
export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className="hx-switch" onClick={() => onChange(!on)}><span /></button>
  );
}
