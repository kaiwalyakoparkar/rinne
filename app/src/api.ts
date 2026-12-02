import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";

export type Paired = { gain: number; lo: number; hi: number; n: number };
export type RoundResult = { round: number; verdict: string; reason: string; predict: string; diff: string; old: number | null; new: number | null; paired: Paired | null };
export type LoopSummary = { baseline: number; threshold: number; final_score: number; rounds: RoundResult[]; holdout: Paired | null; holdout_start: number | null; holdout_tuned: number | null; unscored: number };
export type LoopEvent =
  | { type: "Phase"; round: number; phase: string }
  | { type: "RunDone"; done: number; total: number }
  | { type: "Review"; round: number; reason: string; predict: string; diff: string }
  | ({ type: "RoundDone" } & RoundResult)
  | ({ type: "Done" } & LoopSummary)
  /** Sent by loop_stop (not by the loop itself). */
  | { type: "Stopped" };
export type RunScore = { n: number; score: number; failed: string[]; output: string };
export type Batch = Record<string, RunScore[]>;
/** `name` is the job's folder (slug) every command takes; `title` the name as typed ("Tag issues"), for people. */
export type WorkflowInfo = { name: string; title: string; cases: number; has_cases: boolean; running: boolean; summary: LoopSummary | null };
export type WorkflowFiles = {
  has_cases: boolean; workflow: string; instructions: string; failures: string; journal: string; proposals: string;
  summary: LoopSummary | null; baseline: Batch | null; rounds: { round: number; scores: { old: Batch; new: Batch } | null }[];
  /** The job's own loop settings (its Harness practice); null for a job made without one. */
  settings: LoopSettings | null;
};
export type LoopSettings = { rounds: number; repeats: number; parallel: number; model: string; tuner_model: string; review: boolean };
export type Proposal = { round: number; reason: string; predict: string; diff: string };
export type Labels = { training: { id: string; input: string; label: unknown }[]; holdout_count: number; holdout_used: boolean };
export type Version = { name: string; commit: string; when: string };

export const api = {
  workflowList: () => invoke<WorkflowInfo[]>("workflow_list"),
  workflowCreate: (a: { name: string; instructions: string; scorePy: string; casesPath: string; holdout: number }) => invoke<void>("workflow_create", a),
  workflowRead: (name: string) => invoke<WorkflowFiles>("workflow_read", { name }),
  workflowSave: (name: string, file: "workflow" | "instructions" | "failures", text: string) => invoke<void>("workflow_save", { name, file, text }),
  /** Its events come to every window as `loop-event` (pages/loopStore.ts), like every other loop's. */
  loopStart: (name: string, settings: LoopSettings) => invoke<void>("loop_start", { name, settings }),
  loopStop: (name: string) => invoke<void>("loop_stop", { name }),
  workflowAddCases: (a: { name: string; scorePy: string; casesPath: string; holdout: number }) => invoke<void>("workflow_add_cases", a),
  loopReview: (name: string, test: boolean) => invoke<void>("loop_review", { name, test }),
  labels: (name: string) => invoke<Labels>("workflow_labels", { name }),
  setLabel: (name: string, id: string, label: unknown) => invoke<void>("workflow_set_label", { name, id, label }),
  addTraining: (name: string, casesPath: string) => invoke<number>("workflow_add_training", { name, casesPath }),
  scoreCode: (name: string) => invoke<string>("workflow_score_code", { name }),
  setScoreCode: (name: string, code: string) => invoke<void>("workflow_set_score_code", { name, code }),
  versions: (name: string) => invoke<Version[]>("workflow_versions", { name }),
  useVersion: (name: string, version: string) => invoke<void>("workflow_use_version", { name, version }),
  progress: (name: string, slug: string, session: string) => invoke<{ steps: string[]; step: number; last: string; state: string | null; activity: string | null }>("workflow_progress", { name, slug, session }),
  feedback: (name: string, good: boolean, note: string, run: string) => invoke<string>("workflow_feedback", { name, good, note, run }),
  workflowInputs: (name: string) => invoke<string[]>("workflow_inputs", { name }),
  workflowRun: (name: string, slug: string, values: [string, string][]) => invoke<string>("workflow_run", { name, slug, values }),
};

/** Scores: two decimals. Changes: always signed with a true minus (canvas rule C2). */
export const fmt = (x: number | null | undefined) => (x == null ? "—" : x.toFixed(2));
export const fmtSigned = (x: number) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(2);
export const range = (p: Paired) => t("likely range {lo} to {hi}", { lo: fmtSigned(p.lo), hi: fmtSigned(p.hi) });
export const err = (e: unknown) => String(e);
/** Error banner text for a failed action: "Could not start the bot. <reason>". `what` comes translated; the reason is
 * the backend's, in English. */
export const failed = (what: string, e: unknown) => `${t("Could not {what}.", { what })} ${String(e).replace(/^Error:\s*/, "")}`;
/** "1 round", "3 rounds": the keys are "1 round" and "{n} rounds" (scripts/i18n-check.mjs finds them). */
export const count = (k: number, word: string) => (k === 1 ? t(`1 ${word}`) : t(`{n} ${word}s`, { n: k }));
/** Gate items are keyed workspace--session; people read "session · workspace". */
export const who = (key: string) => { const i = key.indexOf("--"); return i < 0 ? key : `${key.slice(i + 2)} · ${key.slice(0, i)}`; };

export type UseRow = { day: number; project: string; kind: "session" | "bot"; name: string; title: string; terminal: string; bot: string | null; status: string; model: string; input: number; output: number; cache_read: number; cache_write: number; replies: number; cost: number | null };
export type LibFile = { path: string; name: string; rel: string; kind: "image" | "document" | "code" | "sheet" | "media" | "other"; size: number; at_ms: number; origin: "changed" | "attachment" | "scratch"; project: string; owner: string; owner_kind: string; terminal: string; bot: string | null; favourite: boolean; folder: string };
export type Preview = { kind: "image" | "pdf" | "text" | "none"; mime: string; data: string; note: string };
export type Doc = { path: string; name: string; group: "plan" | "project" | "memory" | "you"; owner: string; size: number; at_ms: number; editable: boolean };
export type Hit = { kind: "project" | "session" | "bot" | "channel" | "message" | "file" | "plan" | "schedule" | "workflow"; title: string; sub: string; snippet: string; at_ms: number; project: string; terminal: string; bot: string | null; channel?: string | null; path: string; entry: number | null; archived: boolean; discarded: boolean; more: number };
export type Entry = { role: "user" | "assistant" | "thinking" | "tool" | "note"; text: string; tool: { id: string; name: string; input: unknown; result: string | null; failed: boolean } | null; time: string; at_ms: number; usage: { input: number; output: number; cache_read: number; write_5m: number; write_1h: number } | null; model: string };
export const insight = {
  usage: (starts: number[]) => invoke<{ rows: UseRow[]; prices_read: string }>("usage_read", { starts }),
  library: () => invoke<{ files: LibFile[]; folders: string[] }>("library_list"),
  mark: (path: string, favourite: boolean, folder: string) => invoke<void>("library_mark", { path, favourite, folder }),
  folder: (from: string, to: string) => invoke<void>("library_folder", { from, to }),
  open: (path: string, reveal: boolean) => invoke<void>("library_open", { path, reveal }),
  preview: (path: string) => invoke<Preview>("library_preview", { path }),
  docs: () => invoke<Doc[]>("docs_list"),
  docRead: (path: string) => invoke<string>("doc_read", { path }),
  docSave: (path: string, base: string, text: string) => invoke<void>("doc_save", { path, base, text }),
  search: (q: string, titlesOnly: boolean) => invoke<Hit[]>("search_all", { q, titlesOnly }),
  transcript: (path: string) => invoke<Entry[]>("transcript_read", { path }),
};
