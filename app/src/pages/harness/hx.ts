// The Harness screens' side of the contract with the backend (spec4: names and shapes fixed). Plain helpers below it.
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";

export type AnswerKind = "labels" | "choice" | "fields" | "text" | "yesno";
export type Answer = string | string[] | Record<string, string> | null;
export type Example = { id: string; input: string; answer: Answer; aside: boolean };
export type CheckKind = "exact" | "labels" | "contains" | "number" | "fields" | "claude" | "python";
export type Check = { kind: CheckKind; ignore_case?: boolean; allowed?: string[]; words?: string[]; must_not?: string[]; tolerance?: number; fields?: string[]; rubric?: string; code?: string };
export type Preset = "quick" | "normal" | "thorough";
export type Practice = { preset: Preset; ask_each: boolean; model?: string; coach_model?: string };
export type Draft = { name: string; job: string; template: string; instructions: string; answer_kind: AnswerKind; choices?: string[]; examples: Example[]; check: Check; practice: Practice; from_session?: { slug: string; name: string } };
export type Template = { id: string; title: string; blurb: string; instructions: string; answer_kind: AnswerKind; choices?: string[]; check: Check; sample?: Example[] };
export type Tally = { right: number; of: number; pct: number };
export type Verdict = "kept" | "undone" | "blocked";
export type Overview = {
  job: string; answer_kind: AnswerKind; binary: boolean; now: Tally; before: Tally | null;
  history: { round: number; pct: number; verdict: string }[];
  learned: { round: number; verdict: Verdict; reason: string; predicted: string; diff: string }[];
  misses: { id: string; input: string; said: string; expected: Answer }[];
  examples: Example[]; aside_count: number; check: Check; final: { right: number; of: number; before_right: number } | null; running: boolean;
  /** Not in the contract yet: when it last practised. Shown when the backend sends it. */
  last_ms?: number;
};
export type StoryKind = "trying" | "result" | "idea" | "ask" | "kept" | "undone" | "blocked" | "final" | "stopped" | "error";
export type StoryLine = { at_ms: number; kind: StoryKind; text_key: string; vars: Record<string, string | number>; diff?: string };
export type Estimate = { runs: number; coach_calls: number; judge_calls: number; minutes: number };
export type Tried = { score: number; right: boolean; reason: string };

export const hx = {
  templates: () => invoke<Template[]>("harness_templates"),
  draftGet: (name: string) => invoke<Draft | null>("harness_draft_get", { name }),
  draftSave: (draft: Draft) => invoke<void>("harness_draft_save", { draft }),
  importFile: () => invoke<Example[]>("harness_import_file"),
  importGithub: (a: { repo: string; kind: "issues" | "prs"; state: "open" | "closed" | "all"; limit: number; takeLabels: boolean }) => invoke<Example[]>("harness_import_github", a),
  checkTry: (check: Check, input: string, expected: Answer, answer: string) => invoke<Tried>("harness_check_try", { check, input, expected, answer }),
  estimate: (draft: Draft) => invoke<Estimate>("harness_estimate", { draft }),
  create: (draft: Draft, start: boolean) => invoke<string>("harness_create", { draft, start }),
  overview: (name: string) => invoke<Overview>("harness_overview", { name }),
  story: (name: string) => invoke<StoryLine[]>("harness_story", { name }),
  answerIdea: (name: string, keep: boolean) => invoke<void>("harness_answer_idea", { name, keep }),
  undo: (name: string, round: number) => invoke<void>("harness_undo", { name, round }),
  fixAnswer: (name: string, id: string, answer: Answer) => invoke<void>("harness_fix_answer", { name, id, answer }),
  lesson: (name: string, id: string, why: string) => invoke<void>("harness_lesson", { name, id, why }),
  use: (name: string, input: string) => invoke<{ answer: string; run_id: string }>("harness_use", { name, input }),
  feedback: (name: string, runId: string, good: boolean, rightAnswer?: Answer) => invoke<void>("harness_feedback", { name, runId, good, rightAnswer }),
};

/** Rounds per preset, for "Practise more" (the existing loop_start). */
export const ROUNDS: Record<Preset, number> = { quick: 1, normal: 3, thorough: 5 };
export const MIN_EXAMPLES = 8;

/** How many examples are set aside: the ones marked by hand, else the newest ~20 % (rounded up). */
export const asideCount = (ex: Example[]) => { const marked = ex.filter((e) => e.aside).length; return marked || (ex.length ? Math.ceil(ex.length * 0.2) : 0); };
/** The examples as they are sent: when none is marked, the last ~20 % rows (the newest) are marked. */
export const withAside = (ex: Example[]) => (ex.some((e) => e.aside) ? ex : ex.map((e, i) => ({ ...e, aside: i >= ex.length - asideCount(ex) })));

/** An answer as one line of text, for cells and side-by-side views. */
export const answerText = (a: Answer): string =>
  a == null ? "" : typeof a === "string" ? a : Array.isArray(a) ? a.join(", ") : Object.entries(a).map(([k, v]) => `${k}: ${v}`).join(" · ");

/** Text typed or pasted for one answer, read for the kind of answer. Tags: comma or semicolon separated. */
export function parseAnswer(text: string, kind: AnswerKind, fields: string[] = []): Answer {
  const s = text.trim();
  if (kind === "labels") return s ? s.split(/[,;]/).map((x) => x.trim()).filter(Boolean) : [];
  if (kind === "fields") {
    const out: Record<string, string> = {};
    for (const part of s.split(/[·|]/)) { const i = part.indexOf(":"); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
    for (const f of fields) out[f] ??= "";
    return out;
  }
  return s;
}

let seq = 0;
export const newId = () => `x${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Rows pasted from a spreadsheet: tab separated (or, without tabs, the first comma splits input from answer). For
 * fields, each column after the input fills the next field. A first row naming the columns ("input", "answer") is
 * skipped. */
export function parseRows(text: string, kind: AnswerKind, fields: string[] = []): Example[] {
  const out: Example[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.includes("\t") ? line.split("\t") : (() => { const i = line.indexOf(","); return i < 0 ? [line] : [line.slice(0, i), line.slice(i + 1)]; })();
    if (!out.length && /^\s*(input|what claude gets)\s*$/i.test(cols[0])) continue;
    const input = cols[0].trim();
    let answer: Answer;
    if (kind === "fields") { answer = {}; fields.forEach((f, i) => { (answer as Record<string, string>)[f] = (cols[i + 1] ?? "").trim(); }); }
    else answer = parseAnswer(cols.slice(1).join(kind === "labels" ? "," : "\t"), kind, fields);
    out.push({ id: newId(), input, answer, aside: false });
  }
  return out;
}

/** "14 of 16 right" when the check is right/wrong, else "88 %" (never 0.88). */
export const tallyText = (x: Tally, binary: boolean) =>
  binary ? t("{right} of {of} right", { right: x.right, of: x.of }) : t("{pct} %", { pct: Math.round(x.pct * 100) });
