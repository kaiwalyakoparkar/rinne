// How an answer is judged: the picker used by the setup (question 3) and by a job's page.
import { t } from "../../i18n";
import type { AnswerKind, Check, CheckKind, Example } from "./hx";
import { CHECK_WORDS, JUDGE_WARNING } from "./words";
import { TryCheck } from "./parts";

export const CHECKS: CheckKind[] = ["exact", "labels", "contains", "number", "fields", "claude", "python"];
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const PY = `def score(output, label):
    """output: Claude's answer (text). label: the right answer for this example.
    Return {"score": 0..1, "failed": [short names of what was wrong]}."""
    ok = output.strip().lower() == str(label).strip().lower()
    return {"score": 1.0 if ok else 0.0, "failed": [] if ok else ["exact match"]}
`;

/** The check that fits a kind of answer, marked "Recommended" in the picker. */
export const RECOMMENDED: Record<AnswerKind, CheckKind> = { labels: "labels", choice: "exact", yesno: "exact", fields: "fields", text: "claude" };

/** Why this check cannot be saved yet, in plain words; null when it can. */
export function checkBlocker(c: Check): string | null {
  if (c.kind === "claude" && !c.rubric?.trim()) return t("Describe what a good answer looks like.");
  if (c.kind === "python" && !c.code?.trim()) return t("Write the Python check.");
  if (c.kind === "contains" && !(c.words?.length || c.must_not?.length)) return t("Add at least one word.");
  if (c.kind === "fields" && !c.fields?.length) return t("Name the fields to check.");
  return null;
}

export function CheckPicker({ check: c, setCheck, choices, examples, kind, recommended, onError }: { check: Check; setCheck: (c: Check) => void; choices?: string[]; examples: Example[]; kind: AnswerKind; recommended?: CheckKind; onError: (m: string) => void }) {
  const setC = (p: Partial<Check>) => setCheck({ ...c, ...p });
  return (
    <div className="stack" style={{ gap: 24 }}>
      <fieldset className="hx-fieldset">
        <legend className="hx-sr">{t("How should an answer be judged?")}</legend>
        <div className="hx-checks">
          {CHECKS.map((k) => (
            <label key={k} className="hx-pick hx-pick--wide">
              <input type="radio" name="hx-check" checked={c.kind === k} onChange={() => setC({ kind: k, code: k === "python" ? c.code || PY : c.code, allowed: k === "labels" ? choices : c.allowed })} />
              <span><b>{CHECK_WORDS[k].title}{k === recommended && <span className="chip chip--ok hx-rec">{t("Recommended for this job")}</span>}</b><span className="small">{CHECK_WORDS[k].example}</span></span>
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
      <TryCheck key={c.kind} check={c} examples={examples} kind={kind} onError={onError} />
    </div>
  );
}

