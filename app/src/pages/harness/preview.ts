// Browser preview only (preview.tsx): sample data for every Harness command. ?harness shows a finished job with misses,
// a job practising now that waits on an idea (Ask me), a job saved from a session with no examples, and a half-done
// draft. ?harness&empty: a fresh user with no jobs.
import type { Check, Draft, Example, Overview, StoryLine, Template } from "./hx";

const now = Date.now();
const ISSUES: [string, string[]][] = [
  ["Search returns nothing for words with accents (café). Steps: type café, press Enter. Version 2.3.1.", ["bug"]],
  ["The README still says Node 16; we need 18 now.", ["docs"]],
  ["Add dark mode to the settings page", ["feature"]],
  ["App crashes sometimes. No idea when.", ["bug", "needs-repro"]],
  ["Export to CSV loses the header row. Log attached: export.log, line 88 shows the header skipped.", ["bug"]],
  ["Typo in the install guide: 'pakage'", ["docs"]],
  ["Please support SSO with Okta", ["feature"]],
  ["Upload hangs at 99 % on large files", ["bug", "needs-repro"]],
  ["Keyboard shortcut list is out of date in the help page", ["docs"]],
  ["Allow choosing the week start day (Monday or Sunday)", ["feature"]],
  ["Login fails after password reset. Steps: reset, log in, see 'invalid token'. Stack trace attached.", ["bug"]],
  ["Something is slow", ["needs-repro"]],
  ["Document the rate limits of the public API", ["docs"]],
  ["Drag and drop to reorder lists", ["feature"]],
  ["Dates show in UTC instead of my time zone. Version 2.4.0, macOS 15, logs attached.", ["bug"]],
  ["Notifications stopped for some users", ["bug", "needs-repro"]],
  ["Explain how to self-host with Docker", ["docs"]],
  ["Bulk delete for archived projects", ["feature"]],
  ["The chart legend overlaps the axis at small sizes. Screenshot and steps included.", ["bug"]],
  ["Search results jump around while typing", ["bug", "needs-repro"]],
];
const sample: Example[] = ISSUES.map(([input, answer], i) => ({ id: `s${i + 1}`, input, answer, aside: false }));
const CHECKS: Record<string, Check> = { labels: { kind: "labels", allowed: ["bug", "docs", "feature", "needs-repro"] }, exact: { kind: "exact", ignore_case: true }, fields: { kind: "fields", fields: ["amount", "date", "vendor"] }, claude: { kind: "claude", rubric: "Answers the question, is polite, and is under 5 sentences." } };
const templates: Template[] = [
  { id: "issues", title: "Label issues", blurb: "", instructions: "Pick labels for this issue. Use only: bug, docs, feature, needs-repro. Answer with the labels, comma separated.", answer_kind: "labels", choices: ["bug", "docs", "feature", "needs-repro"], check: CHECKS.labels, sample },
  { id: "support", title: "", blurb: "", instructions: "Put this customer message into one category: billing, bug, account, other. Answer with the category only.", answer_kind: "choice", choices: ["billing", "bug", "account", "other"], check: CHECKS.exact },
  { id: "extract", title: "", blurb: "", instructions: "Read the invoice and give amount, date and vendor.", answer_kind: "fields", check: CHECKS.fields },
  { id: "summary", title: "", blurb: "", instructions: "Summarise the text in 2 sentences.", answer_kind: "text", check: CHECKS.claude },
  { id: "yesno", title: "", blurb: "", instructions: "Does this message ask for a refund? Answer yes or no.", answer_kind: "yesno", check: CHECKS.exact },
  { id: "reply", title: "", blurb: "", instructions: "Write a short, friendly reply to this message.", answer_kind: "text", check: CHECKS.claude },
  { id: "session", title: "", blurb: "", instructions: "", answer_kind: "text", check: CHECKS.exact },
  { id: "blank", title: "", blurb: "", instructions: "", answer_kind: "text", check: CHECKS.exact },
];

const diff1 = "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n@@ -2,0 +3 @@\n+Add needs-repro only when there are no steps or logs.";
const line = (ago: number, kind: StoryLine["kind"], text_key: string, vars: StoryLine["vars"] = {}, diff?: string): StoryLine => ({ at_ms: now - ago * 60e3, kind, text_key, vars, ...(diff ? { diff } : {}) });
const doneStory: StoryLine[] = [
  line(1500, "trying", "Started practising."),
  line(1490, "trying", "Trying the current instructions on your {n} examples, {times} times each… {done} of {total} done", { n: 16, times: 3, done: 48, total: 48 }),
  line(1488, "result", "{right} of {of} right on average.", { right: 12, of: 16 }),
  line(1487, "idea", "The coach looked at the {misses} misses and suggests: {idea} It expects {expect}", { misses: 4, idea: "Add needs-repro only when there are no steps or logs.", expect: "fewer wrong needs-repro." }, diff1),
  line(1475, "kept", "Testing the idea… {right} of {of} right. Better, and not by luck (at least +{gain} in a fair test). Kept.", { right: 14, of: 16, gain: 1 }),
  line(1474, "idea", "The coach looked at the {misses} misses and suggests: {idea} It expects {expect}", { misses: 2, idea: "Prefer one tag per issue.", expect: "fewer extra tags." }, "+Prefer one tag per issue."),
  line(1462, "undone", "Not clearly better. Undone."),
  line(1461, "blocked", "The coach broke a safety rule ({why}). Undone.", { why: "it tried to remove a lesson from your corrections" }),
  line(1450, "final", "Checked on the {of} set-aside examples: {right} of {of} right (it was {before} of {of} before).", { of: 4, right: 3, before: 2 }),
];
const jobs: Record<string, Overview & { story: StoryLine[]; started?: number; answered?: boolean }> = {
  "tag-issues": {
    job: "Picks tags for each new GitHub issue.", answer_kind: "labels", binary: true, now: { right: 14, of: 16, pct: 0.875 }, before: { right: 12, of: 16, pct: 0.75 },
    history: [{ round: 0, pct: 0.75, verdict: "start" }, { round: 1, pct: 0.875, verdict: "kept" }, { round: 2, pct: 0.875, verdict: "undone" }, { round: 3, pct: 0.875, verdict: "blocked" }],
    learned: [
      { round: 1, verdict: "kept", reason: "Add needs-repro only when there are no steps or logs.", predicted: "Fewer wrong needs-repro.", diff: diff1 },
      { round: 2, verdict: "undone", reason: "Prefer one tag per issue.", predicted: "Fewer extra tags.", diff: "+Prefer one tag per issue." },
      { round: 3, verdict: "blocked", reason: "Simplify the rules.", predicted: "", diff: "-Use needs-repro only when the issue gives no steps, version or log. (F1)" },
    ],
    misses: [
      { id: "s8", input: ISSUES[7][0], said: "bug", expected: ["bug", "needs-repro"] },
      { id: "s20", input: ISSUES[19][0], said: "bug, feature", expected: ["bug", "needs-repro"] },
    ],
    examples: sample.map((e, i) => (i >= 16 ? { ...e, answer: null, aside: true } : e)), aside_count: 4, check: CHECKS.labels, final: { right: 3, of: 4, before_right: 2 }, running: false, last_ms: now - 26 * 3600e3, story: doneStory,
  },
  "support-sort": {
    job: "Puts each customer message into one category.", answer_kind: "choice", binary: true, now: { right: 9, of: 12, pct: 0.75 }, before: null,
    history: [{ round: 0, pct: 0.75, verdict: "start" }], learned: [], misses: [{ id: "m3", input: "I was charged twice this month and cannot log in to check.", said: "account", expected: "billing" }],
    examples: Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, input: ["Refund please, charged twice", "The app crashes on start", "How do I change my email?", "Love the product!"][i % 4], answer: i >= 12 ? null : ["billing", "bug", "account", "other"][i % 4], aside: i >= 12 })),
    aside_count: 3, check: CHECKS.exact, final: null, running: true, story: [], started: Date.now(),
  },
  "release-notes": { job: "", answer_kind: "text", binary: false, now: { right: 0, of: 0, pct: 0 }, before: null, history: [], learned: [], misses: [], examples: [], aside_count: 0, check: CHECKS.exact, final: null, running: false, story: [] },
};
/** The running job's story moves with the clock: tries, scores, and stops at the coach's idea until you answer. */
function liveStory(j: (typeof jobs)[string]): StoryLine[] {
  const s = (Date.now() - (j.started ?? now)) / 1000, at = (sec: number) => (j.started ?? now) + sec * 1000;
  const out: StoryLine[] = [{ at_ms: at(0), kind: "trying", text_key: "Started practising.", vars: {} }];
  const done = Math.min(36, Math.floor(s * 6));
  out.push({ at_ms: at(Math.min(s, 6)), kind: "trying", text_key: "Trying the current instructions on your {n} examples, {times} times each… {done} of {total} done", vars: { n: 12, times: 3, done, total: 36 } });
  if (done < 36) return out;
  out.push({ at_ms: at(6), kind: "result", text_key: "{right} of {of} right on average.", vars: { right: 9, of: 12 } });
  out.push({ at_ms: at(7), kind: "idea", text_key: "The coach looked at the {misses} misses and suggests: {idea} It expects {expect}", vars: { misses: 3, idea: "When a message mentions a charge or refund, choose billing even if it also mentions logging in.", expect: "fewer billing messages sorted as account." }, diff: "+When a message mentions a charge or refund, choose billing even if it also mentions logging in." });
  out.push({ at_ms: at(7), kind: "ask", text_key: "Do you want to try this idea? Keep trying it, or skip it.", vars: {}, diff: "+When a message mentions a charge or refund, choose billing even if it also mentions logging in." });
  return [...out, ...j.story];
}

const drafts: Record<string, Draft> = {
  "Invoice fields": { name: "Invoice fields", job: "Reads an invoice and fills in amount, date and vendor.", template: "extract", instructions: templates[2].instructions, answer_kind: "fields", examples: [
    { id: "i1", input: "INVOICE 2231 — Northwind Ltd — Total due: €1,240.00 — Date: 3 Nov 2026", answer: { amount: "1240.00", date: "2026-11-03", vendor: "Northwind Ltd" }, aside: false },
    { id: "i2", input: "Acme Corp bill #88, 12/10/2026, amount $310", answer: { amount: "310", date: "2026-10-12", vendor: "Acme Corp" }, aside: false },
    { id: "i3", input: "Receipt from Blue Bottle, 2026-11-20, 14.50 USD", answer: { amount: "14.50", date: "2026-11-20", vendor: "Blue Bottle" }, aside: false },
  ], check: CHECKS.fields, practice: { preset: "normal", ask_each: true } },
};

const score = (check: Check, expected: unknown, answer: string) => {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  if (check.kind === "labels") {
    const want = new Set((Array.isArray(expected) ? expected : [String(expected)]).map(norm)), got = answer.split(/[,;]/).map(norm).filter(Boolean);
    const right = got.filter((g) => want.has(g)).length, wrong = got.length - right, sc = Math.max(0, (right - wrong) / Math.max(1, want.size));
    return { score: sc, right: sc === 1, reason: `${right} right, ${wrong} wrong, of ${want.size}.` };
  }
  if (check.kind === "claude") return { score: 0.6, right: false, reason: "Claude says: it answers the question but is 7 sentences long." };
  const ok = (check.ignore_case ? norm(answer) === norm(String(expected)) : answer.trim() === String(expected).trim());
  return { score: ok ? 1 : 0, right: ok, reason: ok ? "Same as the right answer." : `Expected “${String(expected)}”.` };
};

const INSTR: Record<string, string> = {
  "tag-issues": "Pick labels for this issue. Use only: bug, docs, feature, needs-repro. Answer with the labels, comma separated.\nAdd needs-repro only when there are no steps or logs.",
  "support-sort": templates[1].instructions,
};
export function harnessHandlers(withDraft: boolean, base: Record<string, (a: any) => unknown>): Record<string, (a: any) => unknown> {
  const read = base.workflow_read;
  try { if (withDraft) localStorage.setItem("rinne-harness-draft", "Invoice fields"); else localStorage.removeItem("rinne-harness-draft"); } catch { /* preview */ }
  const list = () => (Object.entries(jobs).map(([name, j]) => ({ name, cases: j.examples.length, has_cases: j.examples.length > 0, running: j.running, summary: null })));
  return {
    workflow_list: list,
    workflow_read: (a: any) => ({ ...(read(a) as object), instructions: INSTR[a.name] ?? jobs[a.name]?.job ?? "" }),
    harness_templates: () => templates,
    harness_draft_get: ({ name }: any) => drafts[name] ?? null,
    harness_draft_save: ({ draft }: any) => { drafts[draft.name] = draft; return null; },
    harness_import_file: () => sample.slice(0, 6).map((e, i) => ({ ...e, id: `f${i}` })),
    harness_import_github: ({ limit }: any) => sample.slice(0, Math.min(limit, 20)).map((e, i) => ({ ...e, id: `gh${i}` })),
    harness_check_try: ({ check, expected, answer }: any) => score(check, expected, answer),
    harness_estimate: ({ draft }: any) => { const n = draft.examples.filter((e: Example) => !e.aside).length, r = { quick: 1, normal: 3, thorough: 5 }[draft.practice.preset as "quick"] ?? 3, runs = n * 3 * (r + 1); return { runs, coach_calls: r, judge_calls: draft.check.kind === "claude" ? runs : 0, minutes: runs / 4 }; },
    harness_create: ({ draft }: any) => {
      const name = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      delete drafts[draft.name];
      jobs[name] = { job: draft.job, answer_kind: draft.answer_kind, binary: draft.check.kind !== "claude", now: { right: 0, of: 0, pct: 0 }, before: null, history: [], learned: [], misses: [], examples: draft.examples.map((e: Example) => (e.aside ? { ...e, answer: null } : e)), aside_count: draft.examples.filter((e: Example) => e.aside).length, check: draft.check, final: null, running: true, story: [], started: Date.now() };
      return name;
    },
    harness_overview: ({ name }: any) => { const j = jobs[name]; if (!j) throw `There is no job called ${name}.`; const { story: _, started: __, ...o } = j; return o; },
    harness_story: ({ name }: any) => { const j = jobs[name]; return !j ? [] : j.running ? liveStory(j) : j.story; },
    harness_answer_idea: ({ name, keep }: any) => {
      const j = jobs[name];
      j.story.push(keep ? line(0, "kept", "Testing the idea… {right} of {of} right. Better, and not by luck (at least +{gain} in a fair test). Kept.", { right: 11, of: 12, gain: 1 }) : line(0, "undone", "You skipped this idea. Undone."));
      if (keep) { j.now = { right: 11, of: 12, pct: 11 / 12 }; j.before = { right: 9, of: 12, pct: 0.75 }; j.history.push({ round: 1, pct: 11 / 12, verdict: "kept" }); j.learned.push({ round: 1, verdict: "kept", reason: "Choose billing when a message mentions a charge or refund.", predicted: "Fewer billing messages sorted as account.", diff: "+When a message mentions a charge or refund, choose billing even if it also mentions logging in." }); }
      j.story.push(line(0, "final", "Checked on the {of} set-aside examples: {right} of {of} right (it was {before} of {of} before).", { of: 3, right: 3, before: 2 }));
      j.final = { right: 3, of: 3, before_right: 2 }; j.running = false; j.story = liveStory({ ...j, running: true });
      return null;
    },
    loop_stop: ({ name }: any) => { const j = jobs[name]; if (j) { j.story = [...liveStory(j), line(0, "stopped", "Stopped. The instructions stay as the last kept change left them.")]; j.running = false; } return null; },
    harness_undo: ({ name, round }: any) => { const j = jobs[name]; j.learned = j.learned.map((l) => (l.round === round ? { ...l, verdict: "undone" } : l)); j.now = j.before ?? j.now; return null; },
    harness_fix_answer: ({ name, id }: any) => { const j = jobs[name]; j.misses = j.misses.filter((m) => m.id !== id); return null; },
    harness_lesson: () => null,
    harness_use: ({ input }: any) => ({ answer: /crash|error|fails/i.test(input) ? "bug" : /docs?|readme|guide/i.test(input) ? "docs" : "feature", run_id: `use-${Date.now()}` }),
    harness_feedback: () => null,
  };
}
