// Browser preview only (preview.tsx): sample data for every Harness command. ?harness shows a finished job with misses,
// a job practising now that waits on an idea (Ask me), a job saved from a session with no examples, and a half-done
// draft. ?harness&empty: a fresh user with no jobs. &fromchat(=session), &fits=no, &chaterror, &doubt: the job sheet built
// from a chat (see fromChatHandlers at the end).
import type { Check, Draft, Example, FromChat, Overview, StoryLine, Template } from "./hx";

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
  { id: "fields", title: "", blurb: "", instructions: "Read the invoice and give amount, date and vendor.", answer_kind: "fields", check: CHECKS.fields },
  { id: "summary", title: "", blurb: "", instructions: "Summarise the text in 2 sentences.", answer_kind: "text", check: CHECKS.claude },
  { id: "yesno", title: "", blurb: "", instructions: "Does this message ask for a refund? Answer yes or no.", answer_kind: "yesno", check: CHECKS.exact },
  { id: "reply", title: "", blurb: "", instructions: "Write a short, friendly reply to this message.", answer_kind: "text", check: CHECKS.claude },
  { id: "session", title: "", blurb: "", instructions: "", answer_kind: "text", check: CHECKS.exact },
  { id: "blank", title: "", blurb: "", instructions: "", answer_kind: "text", check: CHECKS.exact },
];

const diff1 = "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n@@ -2,0 +3 @@\n+Add needs-repro only when there are no steps or logs.";
const line = (ago: number, kind: StoryLine["kind"], text_key: string, vars: StoryLine["vars"] = {}, diff?: string): StoryLine => ({ at_ms: now - ago * 60e3, kind, text_key, vars, ...(diff ? { diff } : {}) });
const K = (k: string) => `harness.story.${k}`;
const doneStory: StoryLine[] = [
  line(1500, "trying", K("trying"), { examples: 16, repeats: 3 }),
  line(1488, "result", K("result"), { right: 12, of: 16, pct: 75 }),
  line(1488, "trying", K("thinking"), { round: 1 }),
  line(1487, "idea", K("idea"), { round: 1, reason: "Add needs-repro only when there are no steps or logs.", predicted: "fewer wrong needs-repro." }, diff1),
  line(1487, "trying", K("testing"), { round: 1 }),
  line(1475, "kept", K("kept"), { round: 1, right: 14, of: 16, pct: 87.5, before_right: 12, before_pct: 75 }),
  line(1474, "trying", K("thinking"), { round: 2 }),
  line(1474, "idea", K("idea"), { round: 2, reason: "Prefer one tag per issue.", predicted: "fewer extra tags." }, "+Prefer one tag per issue."),
  line(1462, "undone", K("not_better"), { round: 2, right: 14, of: 16, pct: 87.5 }),
  line(1461, "idea", K("idea"), { round: 3, reason: "Simplify the rules.", predicted: "" }),
  line(1461, "blocked", K("blocked"), { round: 3, why: "deleted tagged rule (F1)", why_key: "lesson" }),
  line(1455, "result", K("done"), { right: 14, of: 16, pct: 87.5, before_right: 12, before_pct: 75 }),
  line(1452, "trying", K("final_check"), { aside: 4 }),
  line(1450, "final", K("final"), { right: 3, of: 4, before_right: 2 }),
];
const jobs: Record<string, Overview & { story: StoryLine[]; started?: number; answered?: boolean }> = {
  "tag-issues": {
    name: "Tag issues", job: "Picks tags for each new GitHub issue.", answer_kind: "labels", choices: ["bug", "docs", "feature", "needs-repro"], binary: false, now: { right: 14, of: 16, pct: 87.5 }, before: { right: 12, of: 16, pct: 75 },
    history: [{ round: 0, pct: 75, verdict: "start", of: 16 }, { round: 1, pct: 87.5, verdict: "kept", of: 16 }, { round: 2, pct: 87.5, verdict: "undone", of: 16 }, { round: 3, pct: 87.5, verdict: "blocked", of: 16 }], practice: { preset: "normal", ask_each: true },
    learned: [
      { round: 1, verdict: "kept", reason: "Add needs-repro only when there are no steps or logs.", predicted: "Fewer wrong needs-repro.", diff: diff1 },
      { round: 2, verdict: "undone", reason: "Prefer one tag per issue.", predicted: "Fewer extra tags.", diff: "+Prefer one tag per issue." },
      { round: 3, verdict: "blocked", reason: "Simplify the rules.", predicted: "", diff: "-Use needs-repro only when the issue gives no steps, version or log. (F1)" },
    ],
    misses: [
      { id: "s8", input: ISSUES[7][0], said: "LABELS: bug", expected: ["bug", "needs-repro"] },
      { id: "s20", input: ISSUES[19][0], said: "LABELS: bug, feature", expected: ["bug", "needs-repro"] },
    ],
    examples: sample.map((e, i) => (i >= 16 ? { ...e, answer: null, aside: true } : e)), aside_count: 4, check: CHECKS.labels, final: { right: 3, of: 4, before_right: 2 }, running: false, last_ms: now - 26 * 3600e3, story: doneStory,
  },
  "support-sort": {
    name: "Sort support messages", job: "Puts each customer message into one category.", answer_kind: "choice", choices: ["billing", "bug", "account", "other"], binary: true, now: { right: 9, of: 12, pct: 75 }, before: null,
    history: [{ round: 0, pct: 75, verdict: "start", of: 12 }], learned: [], practice: { preset: "quick", ask_each: true }, misses: [{ id: "m3", input: "I was charged twice this month and cannot log in to check.", said: "ANSWER: account", expected: "billing" }],
    examples: Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, input: ["Refund please, charged twice", "The app crashes on start", "How do I change my email?", "Love the product!"][i % 4], answer: i >= 12 ? null : ["billing", "bug", "account", "other"][i % 4], aside: i >= 12 })),
    aside_count: 3, check: CHECKS.exact, final: null, running: true, story: [], started: Date.now(), last_ms: now - 2 * 3600e3,
  },
  "release-notes": { name: "Release notes", job: "", answer_kind: "text", binary: false, now: { right: 0, of: 0, pct: 0 }, before: null, history: [], learned: [], misses: [], examples: [], aside_count: 0, check: CHECKS.exact, final: null, running: false, story: [] },
};
/** The running job's story moves with the clock: tries, scores, and stops at the coach's idea until you answer. */
function liveStory(j: (typeof jobs)[string]): StoryLine[] {
  const s = (Date.now() - (j.started ?? now)) / 1000, at = (sec: number) => (j.started ?? now) + sec * 1000;
  const out: StoryLine[] = [{ at_ms: at(0), kind: "trying", text_key: K("trying"), vars: { examples: 12, repeats: 3 } }];
  const done = Math.min(36, Math.floor(s * 6));
  out.push({ at_ms: at(Math.min(s, 6)), kind: "trying", text_key: K("progress"), vars: { done, total: 36 } });
  if (done < 36) return out;
  const idea = "+When a message mentions a charge or refund, choose billing even if it also mentions logging in.";
  out.push({ at_ms: at(6), kind: "result", text_key: K("result"), vars: { right: 9, of: 12, pct: 75 } });
  out.push({ at_ms: at(6), kind: "trying", text_key: K("thinking"), vars: { round: 1 } });
  out.push({ at_ms: at(7), kind: "idea", text_key: K("idea"), vars: { round: 1, reason: "When a message mentions a charge or refund, choose billing.", predicted: "fewer billing messages sorted as account." }, diff: idea });
  out.push({ at_ms: at(7), kind: "ask", text_key: K("ask"), vars: { round: 1 }, diff: idea });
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
  if (!withDraft) delete drafts["Invoice fields"];
  const list = () => (Object.entries(jobs).map(([name, j]) => ({ name, title: j.name, cases: j.examples.length, has_cases: j.examples.length > 0, running: j.running, summary: null })));
  return {
    workflow_list: list,
    workflow_read: (a: any) => ({ ...(read(a) as object), instructions: INSTR[a.name] ?? jobs[a.name]?.job ?? "" }),
    harness_templates: () => templates,
    harness_draft_get: ({ name }: any) => drafts[name] ?? null,
    harness_drafts: () => Object.values(drafts).map((d) => ({ name: d.name, job: d.job, step: d.examples.length ? 1 : 0, updated_ms: now - 3 * 3600e3 })),
    harness_examples: ({ name, op }: any) => {
      const j = jobs[name];
      if (op.add) j.examples = [...j.examples, ...op.add];
      if (op.delete) j.examples = j.examples.filter((e) => !op.delete.includes(e.id));
      if (op.aside) for (const a of op.aside) j.examples = j.examples.map((e) => (e.id === a.id ? { ...e, aside: a.aside } : e));
      if (op.import_file) j.examples = [...j.examples, ...sample.slice(0, 3).map((e, i) => ({ ...e, id: `f${Date.now()}${i}` }))];
      if (op.import_github) j.examples = [...j.examples, ...sample.slice(0, Math.min(op.import_github.limit, 5)).map((e, i) => ({ ...e, id: `gh${Date.now()}${i}` }))];
      j.aside_count = j.examples.filter((e) => e.aside).length;
      return j.examples.length;
    },
    harness_check_set: ({ name, check }: any) => { jobs[name].check = check; return null; },
    harness_draft_save: ({ draft, was }: any) => { if (was && was !== draft.name) delete drafts[was]; drafts[draft.name] = draft; return null; },
    harness_draft_delete: ({ name }: any) => { delete drafts[name]; return null; },
    harness_import_file: () => sample.slice(0, 6).map((e, i) => ({ ...e, id: `f${i}` })),
    harness_import_github: ({ limit }: any) => sample.slice(0, Math.min(limit, 20)).map((e, i) => ({ ...e, id: `gh${i}` })),
    harness_check_try: ({ check, expected, answer }: any) => score(check, expected, answer),
    harness_estimate: ({ draft }: any) => { const n = draft.examples.filter((e: Example) => !e.aside).length, r = { quick: 1, normal: 3, thorough: 5 }[draft.practice.preset as "quick"] ?? 3, runs = n * 3 * (r + 1); return { runs, coach_calls: r, judge_calls: draft.check.kind === "claude" ? runs : 0, minutes: runs / 4 }; },
    harness_create: ({ draft }: any) => {
      const name = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      delete drafts[draft.name];
      // Same rules as the backend: right/wrong only for exact and number checks; of 0 until it has tried.
      jobs[name] = { name: draft.name.trim(), job: draft.job, answer_kind: draft.answer_kind, choices: draft.choices, practice: draft.practice, binary: ["exact", "number"].includes(draft.check.kind), now: { right: 0, of: 0, pct: 0 }, before: null, history: [], learned: [], misses: [], examples: draft.examples.map((e: Example) => (e.aside ? { ...e, answer: null } : e)), aside_count: draft.examples.filter((e: Example) => e.aside).length, check: draft.check, final: null, running: true, story: [], started: Date.now() };
      return name;
    },
    harness_overview: ({ name }: any) => { const j = jobs[name]; if (!j) throw `There is no job called ${name}.`; const { story: _, started: __, ...o } = j; return o; },
    harness_story: ({ name }: any) => { const j = jobs[name]; return !j ? [] : j.running ? liveStory(j) : j.story; },
    harness_answer_idea: ({ name, keep }: any) => {
      const j = jobs[name];
      j.story.push(keep ? line(0, "kept", K("kept"), { round: 1, right: 11, of: 12, pct: 91.7, before_right: 9, before_pct: 75 }) : line(0, "undone", K("skipped"), { round: 1 }));
      if (keep) { j.now = { right: 11, of: 12, pct: 91.7 }; j.before = { right: 9, of: 12, pct: 75 }; j.history.push({ round: 1, pct: 91.7, verdict: "kept", of: 12 }); j.learned.push({ round: 1, verdict: "kept", reason: "Choose billing when a message mentions a charge or refund.", predicted: "Fewer billing messages sorted as account.", diff: "+When a message mentions a charge or refund, choose billing even if it also mentions logging in." }); }
      j.story.push(line(0, "final", K("final"), { of: 3, right: 3, before_right: 2 }));
      j.final = { right: 3, of: 3, before_right: 2 }; j.running = false; j.story = liveStory({ ...j, running: true });
      return null;
    },
    loop_stop: ({ name }: any) => { const j = jobs[name]; if (j) { j.story = [...liveStory(j), line(0, "stopped", K("stopped"))]; j.running = false; } return null; },
    harness_practise: ({ name }: any) => { const j = jobs[name]; if (j) { j.running = true; j.started = Date.now(); j.story = []; } return null; },
    harness_undo: ({ name, round }: any) => { const j = jobs[name]; j.learned = j.learned.map((l) => (l.round === round ? { ...l, verdict: "undone" } : l)); j.now = j.before ?? j.now; return null; },
    harness_fix_answer: ({ name, id }: any) => { const j = jobs[name]; j.misses = j.misses.filter((m) => m.id !== id); return null; },
    harness_lesson: () => null,
    harness_use: ({ input }: any) => ({ answer: /crash|error|fails/i.test(input) ? "LABELS: bug" : /docs?|readme|guide/i.test(input) ? "LABELS: docs" : "LABELS: feature", run_id: `use-${Date.now()}` }),
    harness_feedback: () => null,
    // Pick mode (harness/Pick.tsx): the plan's lantern scenario, as a chat with Triage bot or as the session
    // issue-triage-1 with its Inbox decisions. An exchange's id is its first item's.
    harness_chat_read: ({ source }: any) => {
      const at = (h: number, m: number, days = 0) => { const d = new Date(now - days * 86400e3); d.setHours(h, m, 0, 0); return d.toISOString(); };
      const you = (id: string, when: string, text: string) => ({ id, who: "you", text, at: when });
      const bot = (id: string, when: string, text: string, reactions?: string[]) => ({ id, who: "bot", text, at: when, ...(reactions ? { reactions } : {}) });
      const step = (id: string, when: string, text: string, call?: object) => ({ id, who: "step", text, at: when, ...(call ? { call } : {}) });
      if (source.kind === "bot") {
        const c = (m: number) => at(10, m);
        return { name: "Triage bot", where: "lantern", exchanges: [
          { id: "u451", mark: "fixed", picked: true, fix: "u451b", items: [you("u451", c(2), "Tag #451: Upload stops at 99% for files over 2 GB, then the file is gone"), bot("b451", c(2), "bug, P2"), you("u451b", c(3), "Data loss is always P1."), bot("b451b", c(3), "You’re right. bug, P1", ["👍"])] },
          { id: "u453", mark: "okayed", picked: true, items: [you("u453", c(5), "#453: Search fails with error E339 when the file is over 2 GB"), bot("b453", c(5), "bug, P1", ["✅"])] },
          { id: "u455", mark: "unsure", picked: true, items: [you("u455", c(7), "#455: Add a dark mode to the Settings page"), bot("b455", c(7), "feature, P3")] },
          { id: "u456", mark: "okayed", picked: true, items: [you("u456", c(9), "#456: README install step still says npm i -g lantern"), bot("b456", c(9), "docs, P3", ["👍"])] },
          { id: "u458", mark: "fixed", picked: true, fix: "u458b", items: [you("u458", c(12), "#458: Login button sits 2px low on Safari"), bot("b458", c(12), "bug, P2"), you("u458b", c(13), "Looks-only bugs are P3, never P2."), bot("b458b", c(13), "bug, P3")] },
          { id: "u460", mark: "chatter", picked: false, items: [you("u460", c(15), "thanks, that’s all for today"), bot("b460", c(15), "Anytime. 5 issues tagged.")] },
        ] };
      }
      const s = (m: number) => at(9, m, 2), gh = (n: number, l: string) => `gh issue edit ${n} --add-label ${l}`;
      return { name: source.name, where: source.slug, exchanges: [
        { id: "s-task", mark: "task", picked: true, items: [you("s-task", s(0), "Read the issues opened since yesterday and label each one with a type (bug, docs or feature) and a priority (P1 to P3).")] },
        { id: "s-read", mark: "fixed", picked: true, fix: "s453c", items: [step("s-read", s(0), "Read issue #453"), step("s-read2", s(0), "Read issue #455"), step("s-read3", s(1), "Read issue #458"), bot("s453", s(1), "#453 loses the user’s file, so it’s a bug."),
          step("s453c", s(1), gh(453, "bug,P2"), { result: "edited", line: gh(453, "bug,P2"), edited: gh(453, "bug,P1"), note: "Data loss is always P1." })] },
        { id: "s455", mark: "okayed", picked: true, items: [bot("s455", s(2), "#455 asks for something new."), step("s455c", s(2), gh(455, "feature,P3"), { result: "allowed", line: gh(455, "feature,P3") })] },
        { id: "s458", mark: "fixed", picked: true, fix: "s458c", items: [bot("s458", s(3), "#458 is a layout bug."), step("s458c", s(3), gh(458, "bug,P2"), { result: "denied", line: gh(458, "bug,P2"), note: "Looks-only bugs are P3." }),
          step("s458d", s(4), gh(458, "bug,P3"), { result: "allowed", line: gh(458, "bug,P3") })] },
        { id: "s-rule", mark: "rule", picked: true, items: [you("s-rule", s(5), "Also: never add wontfix. Leave that one to me.")] },
        { id: "s-done", mark: "chatter", picked: false, items: [bot("s-done", s(6), "Done. I labelled 3 issues: #453, #455 and #458.")] },
      ] };
    },
    ...fromChatHandlers(),
  };
}

// ---- The job sheet (harness/FromChat.tsx): harness_from_chat and harness_suggest, the plan's lantern scenario ----
// &fromchat opens the app on the sheet as Build the job does, from the Triage bot chat (&fromchat=session: from the
// session issue-triage-1). The build takes 2.5 s. &fits=no: it is not a job that repeats; &chaterror: the build fails;
// &doubt: Claude leaves one question about the instructions. "Pull 3 from lantern's open issues" brings #460, #461,
// #463 (#455 is skipped: it is already an example), with Claude's suggestions.
const q = new URLSearchParams(location.search);
const LANTERN_PICKED = { bot: ["u451", "u453", "u455", "u456", "u458"], session: ["s-task", "s-read", "s455", "s458", "s-rule"] };
if (q.has("fromchat")) {
  const session = q.get("fromchat") === "session";
  (window as { __route?: unknown }).__route = { page: "newworkflow", fromChat: session ? { source: { kind: "session", slug: "lantern", name: "issue-triage-1" }, picked: LANTERN_PICKED.session } : { source: { kind: "bot", slug: "triage-bot" }, picked: LANTERN_PICKED.bot } };
}
const LANTERN_OPEN: Example[] = [[455, "Add a dark mode to the Settings page"], [460, "Thumbnails are blurry on Retina screens"], [461, "Export to CSV drops the last row"], [463, "Explain the dry-run option in the docs"], [464, "Add keyboard shortcuts to the upload dialog"]]
  .map(([n, title]) => ({ id: `gh${n}`, input: `Issue #${n}: ${title}`, answer: null, aside: false }));
const wait = <T,>(ms: number, v: () => T) => new Promise<T>((ok, no) => setTimeout(() => { try { ok(v()); } catch (e) { no(e); } }, ms));
function lanternBuild(source: any): FromChat {
  const at = (m: number) => { const d = new Date(); d.setHours(10, m, 0, 0); return d.toISOString(); };
  const ex = (n: number, text: string, answer: string[]) => ({ id: `x${n}`, input: `#${n}: ${text}`, answer, aside: false });
  const choices = ["bug", "docs", "feature", "P1", "P2", "P3"];
  const draft: Draft = {
    name: "Tag lantern issues", job: "Picks a type and a priority for each new lantern issue.", template: "chat", answer_kind: "labels", choices,
    instructions: "Tag each GitHub issue with one type (bug, docs or feature) and one priority (P1, P2 or P3). Answer with the two tags, comma separated.\nData loss is always P1.\nLooks-only bugs are P3, never P2.",
    examples: [ex(451, "Upload stops at 99% for files over 2 GB, then the file is gone", ["bug", "P1"]), ex(453, "Search fails with error E339 when the file is over 2 GB", ["bug", "P1"]), ex(455, "Add a dark mode to the Settings page", ["feature", "P3"]), ex(456, "README install step still says npm i -g lantern", ["docs", "P3"]), ex(458, "Login button sits 2px low on Safari", ["bug", "P3"])],
    check: { kind: "labels", allowed: choices }, practice: { preset: "normal", ask_each: true },
    from_chat: {
      source, title: source.kind === "session" ? `session ${source.name} in ${source.slug}` : "your chat with Triage bot", picked: 5,
      marks: { x451: { status: "fixed", first_answer: ["bug", "P2"], ask_id: "u451", answer_id: "b451b", evidence: "u451b", at: at(3) }, x453: { status: "okayed", evidence: "✅", at: at(5) }, x455: { status: "unsure", at: at(7) }, x456: { status: "okayed", evidence: "👍", at: at(9) }, x458: { status: "fixed", first_answer: ["bug", "P2"], evidence: "u458b", at: at(13) } },
      rules: [{ text: "Data loss is always P1.", from: "u451b", at: at(3) }, { text: "Looks-only bugs are P3, never P2.", from: "u458b", at: at(13) }],
      doubts: q.has("doubt") ? [{ about: "instructions", question: "Can a docs issue ever be P1?" }] : [],
      more_from: { repo: "you/lantern" },
    },
  };
  return q.get("fits") === "no"
    ? { draft: { ...draft, examples: [] }, fits: false, why_not: "These messages fix one upload bug together, step by step. A Harness job needs the same kind of ask again and again, each with an answer you can check." }
    : { draft, fits: true, why_not: "" };
}
function fromChatHandlers(): Record<string, (a: any) => unknown> {
  return {
    harness_from_chat: ({ source }: any) => wait(2500, () => { if (q.has("chaterror")) throw "Claude Code did not answer within 2 minutes. Nothing was changed; try again in a minute."; return lanternBuild(source); }),
    harness_suggest: ({ draft, inputs }: any) => wait(900, () => inputs.map((s: string) => draft.answer_kind !== "labels" ? null
      : /gone|lost|drops|crash/i.test(s) ? ["bug", "P1"] : /blurry|low|pixel|looks/i.test(s) ? ["bug", "P3"] : /docs?|explain|readme|guide/i.test(s) ? ["docs", "P3"] : /add|support|allow/i.test(s) ? ["feature", "P3"] : ["bug", "P2"])),
    harness_import_github: ({ repo, limit }: any) => (repo === "you/lantern" ? LANTERN_OPEN.slice(0, limit) : sample.slice(0, Math.min(limit, 20)).map((e, i) => ({ ...e, id: `gh${i}` }))),
  };
}
