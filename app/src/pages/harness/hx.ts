// The Harness screens' side of the contract with the backend (spec4: names and shapes fixed). Plain helpers below it.
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import type { FinalCheck } from "./words";

export type AnswerKind = "labels" | "choice" | "fields" | "text" | "yesno";
export type Answer = string | string[] | Record<string, string> | null;
export type Example = { id: string; input: string; answer: Answer; aside: boolean };
export type CheckKind = "exact" | "labels" | "contains" | "number" | "fields" | "claude" | "python";
export type Check = { kind: CheckKind; ignore_case?: boolean; allowed?: string[]; words?: string[]; must_not?: string[]; tolerance?: number; fields?: string[]; rubric?: string; code?: string };
export type Preset = "quick" | "normal" | "thorough";
export type Practice = { preset: Preset; ask_each: boolean; model?: string; coach_model?: string };
export type Draft = { name: string; job: string; template: string; instructions: string; answer_kind: AnswerKind; choices?: string[]; examples: Example[]; check: Check; practice: Practice; from_session?: { slug: string; name: string }; from_chat?: FromChatInfo; step?: number };

// ---- A job made from a chat (docs/superpowers/plans/2026-12-07-harness-job-from-chat.md, "Contract") ----

/** Where the job is read from: a bot's chat (`chat` = its id; none = the running chat) or a project's session. */
export type ChatSource = { kind: "bot"; slug: string; chat?: string } | { kind: "session"; slug: string; name: string };
/** One line of the chat as pick mode shows it. `call`: sessions only, your Inbox decision on that step. */
export type PickItem = {
  id: string;
  who: "you" | "bot" | "step";
  text: string;
  at: string;
  reactions?: string[];
  call?: { result: "allowed" | "denied" | "edited"; line: string; edited?: string; note?: string };
};
/** What Rinne sees in an exchange before any model call, from evidence only: the mark under it in pick mode. */
export type PickMark = "okayed" | "fixed" | "turned_down" | "unsure" | "task" | "rule" | "chatter";
/** One ask and everything up to the next new ask (your corrections stay inside). `id` = its first item's id.
 *  `fix`: the id of your message that corrected it; `picked`: ticked when pick mode opens (not chatter). */
export type PickExchange = { id: string; items: PickItem[]; mark: PickMark; picked: boolean; fix?: string };
/** `name`: the bot or the session; `where`: the repo / project. */
export type ChatPick = { name: string; where: string; exchanges: PickExchange[] };
/** How Rinne knows an example's answer. Only okayed / fixed / retold count as yours; the rest are blanks to fill. */
export type ExampleStatus = "okayed" | "fixed" | "retold" | "unsure" | "suggested" | "needs_answer";
/** `evidence`: the item id or reaction that proves the status; `first_answer`: what the bot said before your fix. */
export type FromChatMark = { status: ExampleStatus; first_answer?: Answer; ask_id?: string; answer_id?: string; evidence?: string; at?: string };
export type FromChatInfo = {
  source: ChatSource;
  /** "your chat with Triage bot" / "session issue-triage-1 in lantern" */
  title: string;
  picked: number;
  /** By example id. */
  marks: Record<string, FromChatMark>;
  /** Your words that became part of the instructions (they are also in `instructions`). */
  rules: { text: string; from: string; at?: string }[];
  doubts: { about: string; question: string; answer?: string }[];
  /** A GitHub repo ("owner/name") to pull more examples from. */
  more_from?: { repo: string };
};
/** `fits: false`: the picked part is not a repeatable job; `why_not` says why, in plain words. */
export type FromChat = { draft: Draft; fits: boolean; why_not: string };
export type Template = { id: string; title: string; blurb: string; instructions: string; answer_kind: AnswerKind; choices?: string[]; check: Check; sample?: Example[] };
/** pct is 0–100. */
export type Tally = { right: number; of: number; pct: number };
export type Verdict = "kept" | "undone" | "blocked";
/** now.of 0 = it has not tried the examples yet. A result's `of` is what it was measured on. `binary` comes from the
 * check's kind (right/wrong only), never from the scores seen. */
export type Overview = {
  /** The name as typed ("Tag issues"); the route and commands use the job's slug. */
  name: string;
  job: string; answer_kind: AnswerKind; choices?: string[] | null; binary: boolean; now: Tally; before: Tally | null;
  history: { round: number; pct: number; verdict: string; of: number }[];
  /** skipped: you skipped the idea (Ask me), so it was never tried; its verdict stays "undone". */
  learned: { round: number; verdict: Verdict; reason: string; predicted: string; diff: string; skipped?: boolean }[];
  misses: { id: string; input: string; said: string; expected: Answer }[];
  examples: Example[]; aside_count: number; check: Check; final: FinalCheck | null; running: boolean;
  /** Not in the contract yet: when it last practised. Shown when the backend sends it. */
  last_ms?: number;
  /** The practice chosen at setup or for the last practice: Start practising / Practise more use it again. */
  practice?: Practice | null;
};
export type StoryKind = "trying" | "result" | "idea" | "ask" | "kept" | "undone" | "blocked" | "final" | "stopped" | "error";
export type StoryLine = { at_ms: number; kind: StoryKind; text_key: string; vars: Record<string, string | number>; diff?: string };
export type Estimate = { runs: number; coach_calls: number; judge_calls: number; minutes: number };
export type Tried = { score: number; right: boolean; reason: string };

export const hx = {
  templates: () => invoke<Template[]>("harness_templates"),
  draftGet: (name: string) => invoke<Draft | null>("harness_draft_get", { name }),
  /** `was`: the name it was last saved under; a rename replaces that draft. */
  draftSave: (draft: Draft, was?: string) => invoke<void>("harness_draft_save", { draft, was: was ?? null }),
  draftDelete: (name: string) => invoke<void>("harness_draft_delete", { name }),
  importFile: () => invoke<Example[]>("harness_import_file"),
  importGithub: (a: GithubPick) => invoke<Example[]>("harness_import_github", a),
  checkTry: (check: Check, input: string, expected: Answer, answer: string) => invoke<Tried>("harness_check_try", { check, input, expected, answer }),
  estimate: (draft: Draft) => invoke<Estimate>("harness_estimate", { draft }),
  create: (draft: Draft, start: boolean) => invoke<string>("harness_create", { draft, start }),
  /** Pick mode: the chat as exchanges with what the evidence says about each. No model call. */
  chatRead: (source: ChatSource) => invoke<ChatPick>("harness_chat_read", { source }),
  /** Build the job from the picked exchanges (ids): one `claude -p` with no tools, then checked against the chat. */
  fromChat: (source: ChatSource, picked: string[]) => invoke<FromChat>("harness_from_chat", { source, picked }),
  /** Claude's answers for new inputs, from the draft's instructions; they stay "suggested" until you say yes. */
  suggest: (draft: Draft, inputs: string[]) => invoke<Answer[]>("harness_suggest", { draft, inputs }),
  overview: (name: string) => invoke<Overview>("harness_overview", { name }),
  /** Oldest first, like the live `harness-story` events (the page appends those). */
  story: (name: string) => invoke<StoryLine[]>("harness_story", { name }),
  answerIdea: (name: string, keep: boolean) => invoke<void>("harness_answer_idea", { name, keep }),
  practise: (name: string, practice: Practice) => invoke<void>("harness_practise", { name, practice }),
  undo: (name: string, round: number) => invoke<void>("harness_undo", { name, round }),
  fixAnswer: (name: string, id: string, answer: Answer) => invoke<void>("harness_fix_answer", { name, id, answer }),
  lesson: (name: string, id: string, why: string) => invoke<void>("harness_lesson", { name, id, why }),
  use: (name: string, input: string) => invoke<{ answer: string; run_id: string }>("harness_use", { name, input }),
  feedback: (name: string, runId: string, good: boolean, rightAnswer?: Answer) => invoke<void>("harness_feedback", { name, runId, good, rightAnswer }),
  examples: (name: string, op: ExamplesOp) => invoke<unknown>("harness_examples", { name, op }),
  checkSet: (name: string, check: Check) => invoke<void>("harness_check_set", { name, check }),
  drafts: () => invoke<DraftInfo[]>("harness_drafts"),
};

// ponytail: one slot, so "Discard setup" on the setup page can offer Undo on the Harness home it returns to.
export const discarded: { draft: Draft | null } = { draft: null };
export type GithubPick = { repo: string; kind: "issues" | "prs"; state: "open" | "closed" | "all"; limit: number; takeLabels: boolean };
export type ExamplesOp = { add: Example[] } | { delete: string[] } | { aside: { id: string; aside: boolean }[] } | { import_file: true } | { import_github: GithubPick };
export type DraftInfo = { name: string; job: string; step?: number; updated_ms: number };

export * from "./rows";

/** The job's own practice settings, else Normal with Ask me on. */
export const practiceOf = (o: Overview): Practice => o.practice ?? { preset: "normal", ask_each: true };

/** "14 of 16 right" when the check is right/wrong, else "88 %" (never 0.88). */
export const tallyText = (x: Tally, binary: boolean) =>
  binary ? t("{right} of {of} right", { right: x.right, of: x.of }) : t("{pct} %", { pct: Math.round(x.pct) });
