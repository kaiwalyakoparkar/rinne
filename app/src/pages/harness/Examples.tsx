// Setup, question 2: the examples table ("What Claude gets" | "The right answer"), with paste, file and GitHub import.
import { useState } from "react";
import { t } from "../../i18n";
import { failed } from "../../api";
import { Answer, answerText, asideCount, Draft, Example, GithubPick, hx, MIN_EXAMPLES, newId, parseAnswer, parseRows } from "./hx";
import { EXAMPLE_HINTS } from "./words";

const SHOWN = 200; // ponytail: the table shows the first 200 rows; import keeps all (up to 5000). Virtualise if people edit thousands.

/** The right-answer cell, shaped by the kind of answer. */
export function AnswerCell({ d, value, onChange, label }: { d: Pick<Draft, "answer_kind" | "choices" | "check">; value: Answer; onChange: (a: Answer) => void; label: string }) {
  const choices = d.choices ?? [];
  if (d.answer_kind === "labels" && choices.length) {
    const on = Array.isArray(value) ? value : [];
    return (
      <div className="hx-tags" role="group" aria-label={label}>
        {choices.map((c) => (
          <button key={c} type="button" className="hx-tag" aria-pressed={on.includes(c)} onClick={() => onChange(on.includes(c) ? on.filter((x) => x !== c) : [...on, c])}>{c}</button>
        ))}
      </div>
    );
  }
  if ((d.answer_kind === "choice" && choices.length) || d.answer_kind === "yesno") {
    const opts = d.answer_kind === "yesno" ? [["yes", t("Yes")], ["no", t("No")]] : choices.map((c) => [c, c]);
    return (
      <select className="input" aria-label={label} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("Choose…")}</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  }
  if (d.answer_kind === "fields") {
    const rec = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return (
      <div className="hx-fields" role="group" aria-label={label}>
        {(d.check.fields ?? []).map((f) => (
          <label key={f} className="hx-field"><span>{f}</span><input className="input" value={rec[f] ?? ""} onChange={(e) => onChange({ ...rec, [f]: e.target.value })} /></label>
        ))}
        {!(d.check.fields ?? []).length && <span className="small">{t("Name the fields above first.")}</span>}
      </div>
    );
  }
  return <textarea className="textarea" rows={1} aria-label={label} value={answerText(value)} onChange={(e) => onChange(d.answer_kind === "labels" ? parseAnswer(e.target.value, "labels") : e.target.value)} placeholder={d.answer_kind === "labels" ? t("bug, docs") : ""} />;
}

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function ExamplesStep({ d, set, onError }: { d: Draft; set: (p: Partial<Draft>) => void; onError: (m: string) => void }) {
  const [panel, setPanel] = useState<"" | "paste" | "github">("");
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [choicesText, setChoicesText] = useState((d.choices ?? []).join(", "));
  const [fieldsText, setFieldsText] = useState((d.check.fields ?? []).join(", "));
  const ex = d.examples;
  const add = (rows: Example[]) => set({ examples: [...ex, ...rows] });
  const edit = (id: string, p: Partial<Example>) => set({ examples: ex.map((e) => (e.id === id ? { ...e, ...p } : e)) });
  const pasted = paste.trim() ? parseRows(paste, d.answer_kind, d.check.fields) : [];
  const aside = asideCount(ex);
  const hint = EXAMPLE_HINTS[d.template] ?? EXAMPLE_HINTS.blank;
  const answered = ex.filter((e) => e.input.trim() && answerText(e.answer).trim()).length;
  async function fromFile() {
    setBusy(true);
    try { const rows = await hx.importFile(); if (rows.length) add(rows.map((r) => ({ ...r, id: r.id || newId() }))); } catch (e) { onError(failed(t("read the file"), e)); } finally { setBusy(false); }
  }
  async function fromGithub(gh: GithubPick) {
    setBusy(true);
    try { const rows = await hx.importGithub(gh); add(rows); setPanel(""); } catch (e) { onError(failed(t("bring in the GitHub items"), e)); } finally { setBusy(false); }
  }
  return (
    <div className="stack" style={{ gap: 20 }}>
      {(d.answer_kind === "labels" || d.answer_kind === "choice") && (
        <label className="field">{d.answer_kind === "labels" ? t("The tags it may use") : t("The choices it may pick from")}
          <input className="input" value={choicesText} placeholder={t("bug, docs, feature")}
            onChange={(e) => { setChoicesText(e.target.value); const c = list(e.target.value); set({ choices: c, check: { ...d.check, allowed: c } }); }} />
          <span className="small hx-plain">{t("Separate them with commas.")}</span>
        </label>
      )}
      {d.answer_kind === "fields" && (
        <label className="field">{t("The fields to fill in")}
          <input className="input" value={fieldsText} placeholder={t("amount, date, vendor")} onChange={(e) => { setFieldsText(e.target.value); set({ check: { ...d.check, fields: list(e.target.value) } }); }} />
          <span className="small hx-plain">{t("Separate them with commas.")}</span>
        </label>
      )}
      <div className="row hx-tools" role="toolbar" aria-label={t("Add examples")}>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => add([{ id: newId(), input: "", answer: d.answer_kind === "labels" ? [] : null, aside: false }])}>{t("Add a row")}</button>
        <button type="button" className="btn btn--secondary btn--sm" aria-expanded={panel === "paste"} onClick={() => setPanel(panel === "paste" ? "" : "paste")}>{t("Paste rows")}</button>
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={fromFile}>{t("Import a file")}</button>
        <button type="button" className="btn btn--secondary btn--sm" aria-expanded={panel === "github"} onClick={() => setPanel(panel === "github" ? "" : "github")}>{t("Bring in from GitHub")}</button>
      </div>
      {panel === "paste" && (
        <div className="hx-panel">
          <label className="field">{t("Paste rows from a spreadsheet")}
            <textarea className="textarea mono" rows={5} autoFocus value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={t("What Claude gets [tab] The right answer")} />
            <span className="small hx-plain">{t("One example per line. Columns split by a tab, or by the first comma.")}</span>
          </label>
          <div className="row"><button type="button" className="btn btn--primary btn--sm" disabled={!pasted.length} onClick={() => { add(pasted); setPaste(""); setPanel(""); }}>{t("Add {n} examples", { n: pasted.length })}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPanel("")}>{t("Cancel")}</button></div>
        </div>
      )}
      {panel === "github" && <GithubPanel labels={d.answer_kind === "labels"} busy={busy} onPick={fromGithub} onCancel={() => setPanel("")} />}
      <p className="hx-count" role="status">
        <b>{t("{n} examples · {k} will be set aside", { n: ex.length, k: aside })}</b>
        <span className="small">{t("Set-aside examples are checked only at the end, to make sure it really improved and did not just learn your examples by heart. Mark some yourself, or the newest ones are used.")}</span>
        {answered < MIN_EXAMPLES && <span className="small hx-need">{t("It needs at least {min} examples with a right answer to start: fewer, and a lucky guess looks like progress. {n} so far.", { min: MIN_EXAMPLES, n: answered })}</span>}
      </p>
      {ex.length === 0 && (
        <div className="hx-hint" role="note">
          <span className="small">{t("For example, one row could be:")}</span>
          <div className="hx-hintrow"><span>{hint.input}</span><span aria-hidden>→</span><b>{hint.answer}</b></div>
        </div>
      )}
      {ex.length > 0 && (
        <div className="hx-table" role="table" aria-label={t("Your examples")}>
          <div className="hx-tr hx-th" role="row"><span role="columnheader">#</span><span role="columnheader">{t("What Claude gets")}</span><span role="columnheader">{t("The right answer")}</span><span role="columnheader">{t("Set aside")}</span><span role="columnheader"><span className="hx-sr">{t("Remove")}</span></span></div>
          {ex.slice(0, SHOWN).map((e, i) => (
            <div key={e.id} className="hx-tr" role="row">
              <span role="cell" className="small">{i + 1}</span>
              <span role="cell"><textarea className="textarea" rows={2} aria-label={t("What Claude gets, example {n}", { n: i + 1 })} placeholder={i === 0 ? t("e.g. {x}", { x: hint.input }) : undefined} value={e.input} onChange={(v) => edit(e.id, { input: v.target.value })} /></span>
              <span role="cell"><AnswerCell d={d} value={e.answer} label={t("The right answer, example {n}", { n: i + 1 })} onChange={(a) => edit(e.id, { answer: a })} /></span>
              <span role="cell"><input type="checkbox" aria-label={t("Set example {n} aside", { n: i + 1 })} checked={e.aside} onChange={(v) => edit(e.id, { aside: v.target.checked })} /></span>
              <span role="cell"><button type="button" className="btn btn--ghost btn--sm" aria-label={t("Remove example {n}", { n: i + 1 })} onClick={() => set({ examples: ex.filter((x) => x.id !== e.id) })}>✕</button></span>
            </div>
          ))}
          {ex.length > SHOWN && <p className="small" style={{ padding: "8px 12px" }}>{t("and {n} more, kept as they are", { n: ex.length - SHOWN })}</p>}
        </div>
      )}
    </div>
  );
}

/** "Bring in from GitHub": which repository, issues or pull requests, which ones, how many. */
export function GithubPanel({ labels, busy, onPick, onCancel }: { labels: boolean; busy: boolean; onPick: (g: GithubPick) => void; onCancel: () => void }) {
  const [gh, setGh] = useState<GithubPick>({ repo: "", kind: "issues", state: "closed", limit: 30, takeLabels: true });
  return (
    <div className="hx-panel">
      <div className="hx-ghgrid">
        <label className="field">{t("Repository")}<input className="input" autoFocus value={gh.repo} onChange={(e) => setGh({ ...gh, repo: e.target.value })} placeholder="owner/name" /></label>
        <label className="field">{t("Bring in")}<select className="input" value={gh.kind} onChange={(e) => setGh({ ...gh, kind: e.target.value as "issues" | "prs" })}><option value="issues">{t("Issues")}</option><option value="prs">{t("Pull requests")}</option></select></label>
        <label className="field">{t("Which")}<select className="input" value={gh.state} onChange={(e) => setGh({ ...gh, state: e.target.value as "open" | "closed" | "all" })}><option value="closed">{t("Closed")}</option><option value="open">{t("Open")}</option><option value="all">{t("All")}</option></select></label>
        <label className="field">{t("How many")}<input className="input" type="number" min={1} max={500} value={gh.limit} onChange={(e) => setGh({ ...gh, limit: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} /></label>
      </div>
      {labels && <label className="row small"><input type="checkbox" checked={gh.takeLabels} onChange={(e) => setGh({ ...gh, takeLabels: e.target.checked })} />{t("Use the tags they already have on GitHub as the right answer")}</label>}
      <span className="small hx-plain">{t("Rinne reads them with your GitHub command line tool (gh) and changes nothing on GitHub.")}</span>
      <div className="row"><button type="button" className="btn btn--primary btn--sm" disabled={busy || !/^[\w.-]+\/[\w.-]+$/.test(gh.repo.trim())} onClick={() => onPick({ ...gh, repo: gh.repo.trim(), takeLabels: gh.takeLabels && labels })}>{busy ? t("Bringing them in…") : t("Bring them in")}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{t("Cancel")}</button></div>
    </div>
  );
}
