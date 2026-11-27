import { invoke, Channel } from "@tauri-apps/api/core";

export type Paired = { gain: number; lo: number; hi: number; n: number };
export type RoundResult = { round: number; verdict: string; reason: string; predict: string; old: number | null; new: number | null; paired: Paired | null };
export type LoopSummary = { baseline: number; threshold: number; final_score: number; rounds: RoundResult[]; holdout: Paired | null; holdout_start: number | null; holdout_tuned: number | null; unscored: number };
export type LoopEvent =
  | { type: "Phase"; round: number; phase: string }
  | { type: "RunDone"; done: number; total: number }
  | ({ type: "RoundDone" } & RoundResult)
  | ({ type: "Done" } & LoopSummary);
export type RunScore = { n: number; score: number; failed: string[]; output: string };
export type Batch = Record<string, RunScore[]>;
export type WorkflowInfo = { name: string; cases: number; has_cases: boolean; running: boolean; summary: LoopSummary | null };
export type WorkflowFiles = {
  has_cases: boolean; workflow: string; instructions: string; failures: string; journal: string; proposals: string;
  summary: LoopSummary | null; baseline: Batch | null; rounds: { round: number; scores: { old: Batch; new: Batch } | null }[];
};
export type LoopSettings = { rounds: number; repeats: number; parallel: number; model: string; tuner_model: string };

export const api = {
  workflowList: () => invoke<WorkflowInfo[]>("workflow_list"),
  workflowCreate: (a: { name: string; instructions: string; scorePy: string; casesPath: string; holdout: number }) => invoke<void>("workflow_create", a),
  workflowRead: (name: string) => invoke<WorkflowFiles>("workflow_read", { name }),
  workflowSave: (name: string, file: "workflow" | "instructions" | "failures", text: string) => invoke<void>("workflow_save", { name, file, text }),
  loopStart: (name: string, settings: LoopSettings, onEvent: (e: LoopEvent) => void) => {
    const ch = new Channel<LoopEvent>();
    ch.onmessage = onEvent;
    return invoke<void>("loop_start", { name, settings, onEvent: ch });
  },
  loopStop: (name: string) => invoke<void>("loop_stop", { name }),
  workflowAddCases: (a: { name: string; scorePy: string; casesPath: string; holdout: number }) => invoke<void>("workflow_add_cases", a),
  workflowInputs: (name: string) => invoke<string[]>("workflow_inputs", { name }),
  workflowRun: (name: string, slug: string, values: [string, string][]) => invoke<string>("workflow_run", { name, slug, values }),
};

/** Scores: two decimals. Changes: always signed with a true minus (canvas rule C2). */
export const fmt = (x: number | null | undefined) => (x == null ? "—" : x.toFixed(2));
export const fmtSigned = (x: number) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(2);
export const range = (p: Paired) => `likely range ${fmtSigned(p.lo)} to ${fmtSigned(p.hi)}`;
export const err = (e: unknown) => String(e);
