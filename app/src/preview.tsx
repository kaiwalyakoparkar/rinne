// Dev-only preview: the real UI in a browser, with sample data behind every backend command (Tauri mockIPC).
// Not part of the app build (vite builds index.html only).
import { mockIPC } from "@tauri-apps/api/mocks";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/tokens.css";
import "./styles/base.css";

const now = Date.now();
const run = (n: number, score: number, failed: string[] = []) => ({ n, score, failed, output: failed.length ? "LABELS: bug, cache" : "LABELS: bug" });
const batch = { "107": [run(0, 1), run(1, 1), run(2, 0.6, ["labels"])], "114": [run(0, 0.4, ["labels", "no invented labels"]), run(1, 0.6, ["labels"]), run(2, 0.4, ["labels"])], "121": [run(0, 1), run(1, 1), run(2, 1)] };
const rounds = [
  { round: 1, verdict: "kept", reason: "Added a rule: needs-repro only when there are no steps or logs.", predict: "Fewer extra needs-repro labels.", diff: "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n+Use needs-repro only when the issue gives no steps, version or log. (F1)", old: 0.61, new: 0.68, paired: { gain: 0.07, lo: 0.02, hi: 0.12, n: 40 } },
  { round: 2, verdict: "reverted", reason: "Prefer one label per issue.", predict: "Fewer invented labels.", diff: "", old: 0.68, new: 0.69, paired: { gain: 0.01, lo: -0.02, hi: 0.04, n: 40 } },
  { round: 3, verdict: "wall: deleted tagged rule (F1)", reason: "Simplified the rules.", predict: "", diff: "", old: null, new: null, paired: null },
];
const summary = { baseline: 0.61, threshold: 0.02, final_score: 0.73, rounds, holdout: { gain: 0.11, lo: 0.03, hi: 0.19, n: 20 }, holdout_start: 0.6, holdout_tuned: 0.71, unscored: 2 };
const sessions = [
  { name: "upload-bug", task: "Fix #451: crash when the cache folder is missing", status: "active", created_ms: now - 3600e3, terminal: "lantern--upload-bug", state: "live", activity: "working", changes: ["src/upload/chunk.ts", "src/config/defaults.ts"], ahead: 2, copy: "/Users/you/Rinne/workspaces/lantern/sessions/upload-bug/copy", track: "src/upload/" },
  { name: "docs-fix", task: "Update the config docs", status: "active", created_ms: now - 600e3, terminal: "lantern--docs-fix", state: "live", activity: "done", changes: ["docs/config.md", "src/config/defaults.ts"], ahead: 0, copy: "/Users/you/Rinne/workspaces/lantern/sessions/docs-fix/copy", track: "" },
  { name: "triage-1", task: "Issue triage: #452", status: "merged", created_ms: now - 86400e3, terminal: "lantern--triage-1", state: "finished", activity: null, changes: [], ahead: 0, copy: "", track: "" },
  { name: "issue-triage-1", task: "issue-triage: #453 search fails when the file is over 2 GB", status: "active", created_ms: now - 2 * 86400e3, last_ms: now - 2 * 86400e3 + 900e3, terminal: "lantern--issue-triage-1", state: "live", activity: "done", changes: [], ahead: 0, copy: "/Users/you/Rinne/workspaces/lantern/sessions/issue-triage-1/copy", track: "" },
  { name: "cache-retry", task: "Retry uploads when the cache is busy", status: "active", created_ms: now - 4 * 86400e3, last_ms: now - 3 * 86400e3, terminal: "lantern--cache-retry", state: null, activity: null, changes: ["src/upload/retry.ts"], ahead: 1, copy: "/Users/you/Rinne/workspaces/lantern/sessions/cache-retry/copy", track: "src/upload/" },
  { name: "search-index", task: "", status: "active", created_ms: now - 18 * 86400e3, last_ms: now - 12 * 86400e3, terminal: "lantern--search-index", state: "finished", activity: null, changes: [], ahead: 3, copy: "/Users/you/Rinne/workspaces/lantern/sessions/search-index/copy", track: "src/search/" },
  { name: "old-spike", task: "Spike: stream uploads in chunks", status: "merged", created_ms: now - 50 * 86400e3, last_ms: now - 45 * 86400e3, terminal: "lantern--old-spike", state: null, activity: null, changes: [], ahead: 0, copy: "", track: "src/upload/" },
];
const others = [
  { slug: "harbor", repo: "/Users/you/code/harbor", base: "main", overlaps: {}, escalations: [], sessions: [
    { name: "login-flow", task: "Add passkey sign-in", status: "active", created_ms: now - 7200e3, terminal: "harbor--login-flow", state: "live", activity: "working", changes: ["web/login.tsx"], ahead: 1, copy: "/Users/you/Rinne/workspaces/harbor/sessions/login-flow/copy", track: "web/" },
    { name: "rate-limit", task: "Rate-limit the public API", status: "active", created_ms: now - 6 * 86400e3, terminal: "harbor--rate-limit", state: null, activity: null, changes: [], ahead: 0, copy: "/Users/you/Rinne/workspaces/harbor/sessions/rate-limit/copy", track: "api/" },
  ] },
  { slug: "ledger-api", repo: "/Users/you/code/ledger-api", base: "main", overlaps: {}, escalations: [], sessions: [] },
  { slug: "old-site", repo: "/Users/you/code/old-site", base: "main", overlaps: {}, escalations: [], sessions: [
    { name: "move-to-astro", task: "Move the site to Astro", status: "merged", created_ms: now - 40 * 86400e3, terminal: "old-site--move-to-astro", state: null, activity: null, changes: [], ahead: 0, copy: "", track: "" },
  ] },
];
const handlers: Record<string, (a: any) => unknown> = {
  settings_get: () => ({ onboarded: !location.search.includes("onboarding"), agent_workflows: ["issue-triage"] }),
  notify_permission: () => "allowed",
  workflow_list: () => [{ name: "issue-triage", cases: 40, has_cases: true, running: false, summary }, { name: "pr-type", cases: 0, has_cases: false, running: false, summary: null }],
  workflow_read: () => ({ has_cases: true, workflow: "# Issue triage\n\nInputs: {{Issue}}\n\n## Task\nSuggest labels for {{Issue}}\n\n## Steps\n1. Read the issue\n2. Pick labels (review stop)\n", instructions: "You label new GitHub issues for example/lantern.\nUse needs-repro only when the issue gives no steps, version or log. (F1)\n", failures: "# Failures\n\n- (F1) Added needs-repro to an issue with full steps and logs\n", journal: "", proposals: "# Proposals\n\n- R3: allow reading closed pull requests\n", summary, baseline: batch, rounds: rounds.map((r) => ({ round: r.round, scores: r.paired ? { old: batch, new: batch } : null })) }),
  workflow_labels: () => ({ training: Object.keys(batch).map((id) => ({ id, input: `Issue #${id}: search fails with error E339 when the file is over 2 GB`, label: ["bug"] })), holdout_count: 20, holdout_used: true }),
  workflow_score_code: () => "def score(output, label):\n    return {'score': 1.0, 'failed': []}\n",
  workflow_versions: () => [{ name: "v1", commit: "a1b2c3d", when: "2026-11-27T10:00:00+05:30" }, { name: "v2", commit: "e4f5a6b", when: "2026-11-27T12:00:00+05:30" }],
  workflow_inputs: () => ["Issue"],
  harness_overview: () => ({ patterns: [["labels", ["issue-triage"], 14], ["no invented labels", ["issue-triage"], 3]], latest: rounds.map((r) => ["issue-triage", r.round, r.verdict, r.reason]) }),
  workspace_list: () => [{ slug: "lantern", repo: "/Users/you/code/lantern", base: "main", sessions, overlaps: { "src/config/defaults.ts": ["upload-bug", "docs-fix"] }, escalations: [] }, ...others],
  workflow_progress: () => ({ steps: ["Read the issue", "Pick labels (review stop)", "Post the labels"], step: 2, last: "LABELS: bug", state: "live", activity: "done" }),
  gate_list: () => [{ id: 1, session: "lantern--docs-fix", tool_name: "Bash", tool_input: { command: "git push origin rinne/docs-fix", description: "Push the branch" }, cwd: "/Users/you/Rinne/workspaces/lantern/sessions/docs-fix/copy", since_ms: now - 120e3 }],
  bot_list: () => [{ slug: "triage-bot", name: "Triage bot", role: "Sorts new issues", colour: "gold", repo: "/Users/you/code/lantern", model: "sonnet", tools: ["shell"], job: "When I ask, read new issues and suggest labels and a priority.", effort: "medium", pinned: true, memory: "Labels: bug, docs", workspace: "lantern", terminal: "lantern--bot-triage-bot", state: null, activity: null }],
  bot_thread: () => [
    { kind: "user", text: "Any new issues today?", at: new Date(now - 300e3).toISOString() },
    { kind: "progress", text: "Read issues #450–#452", at: new Date(now - 280e3).toISOString() },
    { kind: "bot", text: "Three new issues.\n#450 docs typo → docs, P3\n#451 crash when the cache folder is missing → bug, P1\n#452 search fails over 2 GB → bug, P2", at: new Date(now - 240e3).toISOString() },
  ],
  env_check: () => ({ claude_found: true, claude_version: "2.1.332 (Claude Code)", claude_signed_in: true, python_found: true, python_version: "3.15", python_ok: true }),
  connections_list: () => [{ name: "github", target: "github-mcp-server stdio", enabled: true, token_env: "GITHUB_TOKEN" }],
  github_status: () => ({ installed: true, signed_in: true, detail: "Signed in as you" }),
  project_context: () => [{ workspace: "lantern", repo: "/Users/you/code/lantern", files: ["CLAUDE.md", "CONTRIBUTING.md"] }],
};
const at = (d: number, h: number, m = 0) => { const x = new Date(); return +new Date(x.getFullYear(), x.getMonth(), x.getDate() + d, h, m); };
const schedRun = (id: string, name: string, at_ms: number, result = "started", reason = "", o = {}) => ({ id, name, at_ms, result, reason, trigger: "timer", terminal: result === "started" ? "lantern--triage-1" : null, bot: null, ...o });
let schedules: any[] = [
  { id: "s1", name: "Morning issue check", prompt: "Read issues opened since yesterday and suggest labels.", target: { kind: "project", slug: "lantern", track: "src/upload/" }, when: { kind: "weekdays", time: 540 }, model: "sonnet", effort: "", on: true, missed: "run", next_ms: at(1, 9), last: schedRun("s1", "Morning issue check", at(0, 9)), webhook: "http://127.0.0.1:52814/hook/5f1c0a" },
  { id: "s2", name: "Watch the build", prompt: "Check CI.", target: { kind: "project", slug: "lantern", track: "" }, when: { kind: "every", minutes: 15 }, model: "", effort: "", on: true, missed: "skip", next_ms: now + 9 * 60e3, last: schedRun("s2", "Watch the build", now - 6 * 60e3, "skipped", "The last run is still working."), webhook: null },
  { id: "s3", name: "Weekly triage summary", prompt: "Summarise the week.", target: { kind: "bot", slug: "triage-bot", separate: false }, when: { kind: "weekly", days: [0, 4], time: 990 }, model: "", effort: "", on: false, missed: "skip", next_ms: null, last: schedRun("s3", "Weekly triage summary", at(-3, 16, 30), "failed", "The bot stopped before the prompt could be sent. Open it to see why.", { bot: "triage-bot" }), webhook: null },
];
const schedRuns = () => [...schedules.map((s) => s.last).filter(Boolean), schedRun("s1", "Morning issue check", at(-1, 9)), schedRun("s1", "Morning issue check", at(-2, 9), "skipped", "Rinne was closed or the Mac was asleep at that time.")];
handlers.schedule_list = () => schedules;
handlers.schedule_save = ({ schedule: s }) => { const id = s.id || `s${schedules.length + 1}`; const old = schedules.find((x) => x.id === id); const n = { last: null, webhook: null, ...old, ...s, id, next_ms: s.on ? at(1, 9) : null }; schedules = old ? schedules.map((x) => (x.id === id ? n : x)) : [...schedules, n]; return id; };
handlers.schedule_delete = ({ id }) => { schedules = schedules.filter((s) => s.id !== id); return null; };
handlers.schedule_run = ({ id }) => { const s = schedules.find((x) => x.id === id); return (s.last = schedRun(id, s.name, Date.now(), "started", "", { trigger: "manual" })); };
handlers.schedule_history = ({ id }) => schedRuns().filter((r) => r.id === id);
handlers.schedule_calendar = ({ fromMs, toMs }) => ({ runs: schedRuns().filter((r) => r.at_ms >= fromMs && r.at_ms < toMs), coming: ([...[1, 2, 3, 4, 5, 6, 7, 8].map((d) => ["s1", at(d, 9)]), ...Array.from({ length: 300 }, (_, i) => ["s2", now + i * 900e3])] as [string, number][]).filter(([, t]) => t >= fromMs && t < toMs) });
handlers.schedule_webhook = ({ id, on }) => { const url = on ? "http://127.0.0.1:52814/hook/9ab3" : null; schedules.find((s) => s.id === id).webhook = url; return url; };
handlers.reply_quiet = () => false;
// ?empty: a brand-new user with nothing set up yet.
if (location.search.includes("empty")) {
  for (const k of ["schedule_list", "schedule_history", "workflow_list", "workspace_list", "gate_list", "bot_list", "connections_list", "project_context"]) handlers[k] = () => [];
  handlers.harness_overview = () => ({ patterns: [], latest: [] });
}
// ?trust: a session and the bot wait on Claude Code's folder-trust question.
if (location.search.includes("trust")) {
  sessions[0].activity = "trust";
  const bots = handlers.bot_list({}) as Record<string, unknown>[];
  handlers.bot_list = () => bots.map((b) => ({ ...b, state: "live", activity: "trust", copy: "/Users/you/Rinne/workspaces/lantern/sessions/bot-triage-bot/copy" }));
  handlers.session_trust = ({ id }) => { if (id === sessions[0].terminal) sessions[0].activity = "working"; else handlers.bot_list = () => bots.map((b) => ({ ...b, state: "live", activity: "working" })); return null; };
}
handlers.terminal_states = () => [...sessions, ...(handlers.bot_list({}) as typeof sessions)].filter((s) => s.terminal && s.state).map((s) => [s.terminal, s.state, s.activity]);
mockIPC((cmd, args) => {
  if (cmd.startsWith("plugin:event|")) return 0;
  const h = handlers[cmd];
  if (!h) { console.log("[preview] no mock for", cmd, args); return null; }
  return h(args);
});
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode><App /></React.StrictMode>);
