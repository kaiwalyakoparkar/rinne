// Dev-only preview: the real UI in a browser, with sample data behind every backend command (Tauri mockIPC).
// Not part of the app build (vite builds index.html only).
//
// Query flags for the project tabs (app/tests/tabs uses them; combine with &):
//   ?project            the five project tabs of "lantern" on their own (no query: the whole app)
//   &empty              an empty project: no sessions, tracks, plan, todos, notes, recent or added files, folders, tasks
//   &many               40 sessions, 13 of them in main (the Git tab with many branches)
//   &waiting=a,b        those sessions wait for your approval (the "needs" state)
//   &discard=name       the Git tab opens with that session's discard question (as from a session's ⋯ menu)
//   &tab=Plan           opens on that tab (Overview, Plan, Files, Git or Settings) instead of Overview
//   &start=name         New session starts a session with that name at once and returns it (Plan's Start links it)
//   &tasks=running|failed|none   the "test" task is running / ended with exit 1 / there is no tasks.json
//   &ondisk             a session rewrites README.md every 4 s ("changed on disk" while you edit it)
//   &fail=cmd,cmd       those backend commands fail, e.g. fail=session_merge or fail=task_list
//   &hang=cmd,cmd       those backend commands never answer (to see "Loading…" and busy states)
//   &pick=/a/path       what the native file or folder picker returns; &pick= (empty) = cancelled. A path with
//                       "plain" in it is a folder that is not a git repository.
//   &ide                a change proposed by Claude Code waits in the file panel
// fail, hang and pick work on the whole app too (preview.html?pick=…); there ?empty is a new user with no projects.
// ?update=ready|installing|error|updated: the update notice in the title bar (no flag: up to date, nothing shows);
// see upState below.
// Tests: window.__calls is every command call ({cmd, args}), window.__resetCalls() empties it; window.__preview has
// pick (as &pick), fails and hangs (Sets, as &fail and &hang), disk(rel, text?) (a session writes a file) and
// addSession(name) (a session appears, as if started from the New session form).
const flags = new URLSearchParams(location.search);
import { mockIPC } from "@tauri-apps/api/mocks";
import { t } from "./i18n";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Dock } from "./pages/Dock";
import { BrowserBar } from "./pages/Browser";
import { webviewLabel } from "./shell/nav";
import * as P from "./pages/Project";
import { botHandlers, meowRuns } from "./pages/bots/preview";
import { harnessHandlers } from "./pages/harness/preview";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/project/kit.css";
import "./styles/project/overview.css";
import "./styles/project/plan.css";
import "./styles/project/files.css";
import "./styles/project/git.css";
import "./styles/project/settings.css";
import "./styles/harness-pick.css";
import "./styles/harness-sheet.css";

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
  { name: "upload-bug", task: "Fix #451: crash when the cache folder is missing", cc_title: "Upload crash on missing cache folder", status: "active", created_ms: now - 3600e3, terminal: "lantern--upload-bug", state: "live", activity: "working", changes: ["src/upload/chunk.ts", "src/config/defaults.ts"], ahead: 2, copy: "/Users/you/Rinne/workspaces/lantern/sessions/upload-bug/copy", track: "src/upload/" },
  { name: "docs-fix", task: "Update the config docs", status: "active", created_ms: now - 600e3, terminal: "lantern--docs-fix", state: "live", activity: "done", changes: ["docs/config.md", "src/config/defaults.ts"], ahead: 0, copy: "/Users/you/Rinne/workspaces/lantern/sessions/docs-fix/copy", track: "" },
  { name: "triage-1", task: "Issue triage: #452", status: "merged", created_ms: now - 86400e3, terminal: "lantern--triage-1", state: "finished", activity: null, changes: [], ahead: 0, copy: "", track: "" },
  { name: "issue-triage-1", task: "issue-triage: #453 search fails when the file is over 2 GB", status: "active", created_ms: now - 2 * 86400e3, last_ms: now - 2 * 86400e3 + 900e3, terminal: "lantern--issue-triage-1", state: "live", activity: "done", changes: [], ahead: 0, copy: "/Users/you/Rinne/workspaces/lantern/sessions/issue-triage-1/copy", track: "", scheduled: true },
  { name: "cache-retry", task: "Retry uploads when the cache is busy", cc_title: "Retry busy-cache uploads", status: "active", created_ms: now - 4 * 86400e3, last_ms: now - 3 * 86400e3, terminal: "lantern--cache-retry", state: null, activity: null, changes: ["src/upload/retry.ts"], ahead: 1, copy: "/Users/you/Rinne/workspaces/lantern/sessions/cache-retry/copy", track: "src/upload/" },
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
/** Files changed by more than one active session (the backend works this out the same way). */
const overlapsOf = (ss: any[]) => { const by: Record<string, string[]> = {}; for (const s of ss) if (s.status === "active") for (const f of s.changes) (by[f] ??= []).push(s.name); return Object.fromEntries(Object.entries(by).filter(([, v]) => v.length > 1)); };
const removed = new Set<string>();
let servers = [{ name: "github", target: "github-mcp-server stdio", enabled: true, token_env: "GITHUB_TOKEN" }, { name: "linear", target: "https://mcp.linear.app/mcp?team=abc", enabled: false, token_env: "" }, { name: "long-one", target: "npx -y @example/a-tool-server-with-a-long-name@latest --workspace /Users/you/code/lantern --verbose", enabled: true, token_env: "" }];
// raw: the name as `claude mcp list` gives it; key: Claude Code's server key (setup.rs server_key).
const tool = (raw: string, status: string, where: string) => {
  const [source, name] = raw.startsWith("claude.ai ") ? ["claude.ai", raw.slice(10)] : raw.startsWith("plugin:") ? ["plugin", raw.split(":").slice(2).join(":")] : ["yours", raw];
  return { name, source, status, where, raw, key: raw.replace(/[^A-Za-z0-9_-]/g, "_") };
};
// A busy Mac like the user's real one: 42 of Claude Code's tools (43 with Rinne's Sessions), 16 needing sign-in, 2 not
// working. ?allclear: all ready; ?loading: Claude Code never answers; ?noclaude: Claude Code is not installed.
const allclear = location.search.includes("allclear");
const claudeTools = [
  ...["Slack", "Google Drive", "Notion", "Figma", "Atlassian", "Canva", "HubSpot", "Miro", "Asana", "Linear", "Stripe", "Sentry", "Vercel", "Cloudflare", "Box", "Zapier"].map((n) => tool(`claude.ai ${n}`, "ready", `mcp.${n.toLowerCase().replace(" ", "")}.com`)),
  ...["Higgsfield", "Gmail", "Google Calendar", "Granola", "Buffer", "Intercom"].map((n) => tool(`claude.ai ${n}`, allclear ? "ready" : "sign_in", `mcp.${n.toLowerCase().replace(" ", "")}.com`)),
  ...["context7:context7", "marketing:slack", "marketing:figma", "marketing:canva", "marketing:amplitude", "marketing:ahrefs", "marketing:hubspot", "engineering:linear", "engineering:datadog", "engineering:atlassian"].map((n) => tool(`plugin:${n}`, allclear ? "ready" : "sign_in", "npx")),
  ...["context-mode:context-mode", "repomix-mcp:repomix", "engineering:github", "marketing:notion"].map((n) => tool(`plugin:${n}`, "ready", "npx")),
  tool("plugin:marketing:gmail", allclear ? "ready" : "unknown", ""),
  tool("playwright", "ready", "npx"),
  tool("tokensave", allclear ? "ready" : "failed", "tokensave"),
  tool("agentmemory", allclear ? "ready" : "failed", "npx"),
  tool("memory", "ready", "npx"),
  tool("fetch", "ready", "uvx"),
];
let settings: any = { onboarded: !location.search.includes("onboarding"), agent_workflows: ["issue-triage"], claude_tools_off: ["claude_ai_Canva"], ...(location.search.includes("dark") ? { theme: "dark" } : {}) };
const handlers: Record<string, (a: any) => unknown> = {
  settings_get: () => settings,
  settings_set: ({ key, value }) => { const taken = key === "keys" && value && Object.values(value).some((k) => ["Cmd+Q", "Cmd+W", "Cmd+C", "Cmd+,"].includes(k as string)); if (taken) throw "That shortcut is already used."; settings = { ...settings, [key]: value }; if (value === null) delete settings[key]; return null; },
  keys_recording: () => null, login_item: ({ on }) => (on ? "on" : "off"), settings_shells: () => ["/bin/bash", "/bin/zsh"], app_notify: () => null,
  notify_permission: () => "allowed",
  workflow_list: () => [{ name: "issue-triage", title: "Issue triage", cases: 40, has_cases: true, running: false, summary }, { name: "pr-type", title: "PR type", cases: 0, has_cases: false, running: false, summary: null }],
  workflow_read: () => ({ has_cases: true, workflow: "# Issue triage\n\nInputs: {{Issue}}\n\n## Task\nSuggest labels for {{Issue}}\n\n## Steps\n1. Read the issue\n2. Pick labels (review stop)\n", instructions: "You label new GitHub issues for example/lantern.\nUse needs-repro only when the issue gives no steps, version or log. (F1)\n", failures: "# Failures\n\n- (F1) Added needs-repro to an issue with full steps and logs\n", journal: "", proposals: "# Proposals\n\n- R3: allow reading closed pull requests\n", summary, baseline: batch, rounds: rounds.map((r) => ({ round: r.round, scores: r.paired ? { old: batch, new: batch } : null })) }),
  workflow_labels: () => ({ training: Object.keys(batch).map((id) => ({ id, input: `Issue #${id}: search fails with error E339 when the file is over 2 GB`, label: ["bug"] })), holdout_count: 20, holdout_used: true }),
  workflow_score_code: () => "def score(output, label):\n    return {'score': 1.0, 'failed': []}\n",
  workflow_versions: () => [{ name: "v1", commit: "a1b2c3d", when: "2026-11-27T10:00:00+05:30" }, { name: "v2", commit: "e4f5a6b", when: "2026-11-27T12:00:00+05:30" }],
  workflow_inputs: () => ["Issue"],
  harness_patterns: () => ({ patterns: [["labels", ["issue-triage"], 14], ["no invented labels", ["issue-triage"], 3]], latest: rounds.map((r) => ["issue-triage", r.round, r.verdict, r.reason]) }),
  workspace_list: () => [{ slug: "lantern", repo: "/Users/you/code/lantern", base: "main", sessions, overlaps: overlapsOf(sessions), escalations: [] }, ...others].filter((w) => !removed.has(w.slug)),
  workflow_progress: () => ({ steps: ["Read the issue", "Pick labels (review stop)", "Post the labels"], step: 2, last: "LABELS: bug", state: "live", activity: "done" }),
  gate_list: () => [{ id: 2, session: "lantern--bot-triage-bot", tool_name: "mcp__sessions__table_write", tool_input: { table: "people-1a2b", add: [{ Name: "Linus Torvalds", Company: "Kernel", Status: "New" }], update: [{ row: "r1", set: { Status: "Customer", "Next step date": "2026-12-09" } }], delete: ["r3"] }, cwd: "/Users/you/Rinne/workspaces/lantern/sessions/bot-triage-bot/copy", since_ms: now - 40e3 }, { id: 1, session: "lantern--docs-fix", tool_name: "Bash", tool_input: { command: "git push origin rinne/docs-fix", description: "Push the branch" }, cwd: "/Users/you/Rinne/workspaces/lantern/sessions/docs-fix/copy", since_ms: now - 120e3 }],
  ...botHandlers,
  env_check: () => (location.search.includes("noclaude") ? { claude_found: false, claude_version: null, claude_signed_in: false, python_found: true, python_version: "3.9.6", python_ok: false } : { claude_found: true, claude_version: "2.1.332 (Claude Code)", claude_signed_in: true, python_found: true, python_version: "3.15", python_ok: true }),
  connections_list: () => servers.map((x) => ({ ...x })),
  connections_save: ({ server }) => { if (!/^[A-Za-z0-9_-]+$/.test(server.name)) throw "Name: letters, digits, - or _, like github."; if (server.token_env && !/^[A-Z0-9_]+$/.test(server.token_env)) throw "The key's name uses capitals, digits and _ only, like GITHUB_TOKEN."; servers = [...servers.filter((x) => x.name !== server.name), server]; return null; },
  connections_remove: ({ name }) => { servers = servers.filter((x) => x.name !== name); return null; },
  // ~3 s like a (cached) real answer; ?noclaude: Claude Code missing; ?claudefail: it did not answer.
  connections_claude: ({ fresh }) => new Promise((ok, no) => location.search.includes("loading") || setTimeout(() => (location.search.includes("claudefail") ? no("Claude Code did not answer within 45 seconds. Press Check again in a minute.") : ok(location.search.includes("noclaude") ? { found: false, tools: [], age_s: 0 } : { found: true, tools: claudeTools, age_s: fresh ? 0 : 120 })), 3000)),
  github_login: () => "rinne--github-login", github_login_close: () => null,
  connections_term: () => "rinne--claude-tools", connections_term_close: () => null,
  github_status: () => ({ installed: true, signed_in: true, detail: "Signed in as you" }),
  project_context: () => [{ workspace: "lantern", repo: "~/code/lantern", files: ["CLAUDE.md", "CONTRIBUTING.md"], doc: "/Users/you/code/lantern/CLAUDE.md" }, { workspace: "harbor", repo: "~/code/harbor", files: [], doc: null }],
};
const at = (d: number, h: number, m = 0) => { const x = new Date(); return +new Date(x.getFullYear(), x.getMonth(), x.getDate() + d, h, m); };
const schedRun = (id: string, name: string, at_ms: number, result = "started", reason = "", o = {}) => ({ id, name, at_ms, result, reason, trigger: "timer", terminal: result === "started" ? "lantern--triage-1" : null, bot: null, ...o });
let schedules: any[] = [
  { id: "s1", keep: 10, kept: [{ name: "morning-issue-c-3", terminal: "lantern--cache-retry", why: "It has changes." }, { name: "morning-issue-c-1", terminal: "lantern--search-index", why: "You wrote in it." }], name: "Morning issue check", prompt: "Read issues opened since yesterday and suggest labels.", target: { kind: "project", slug: "lantern", track: "src/upload/" }, when: { kind: "weekdays", time: 540 }, model: "sonnet", effort: "", on: true, missed: "run", next_ms: at(1, 9), last: schedRun("s1", "Morning issue check", at(0, 9)), webhook: "http://127.0.0.1:52814/hook/5f1c0a" },
  { id: "s2", name: "Watch the build", prompt: "Check CI.", target: { kind: "project", slug: "lantern", track: "" }, when: { kind: "every", minutes: 15 }, model: "", effort: "", on: true, missed: "skip", next_ms: now + 9 * 60e3, last: schedRun("s2", "Watch the build", now - 6 * 60e3, "skipped", "The last run is still working."), webhook: null },
  { id: "s3", name: "Weekly triage summary", prompt: "Summarise the week.", target: { kind: "bot", slug: "triage-bot", separate: false }, when: { kind: "weekly", days: [0, 4], time: 990 }, model: "", effort: "", on: false, missed: "skip", next_ms: null, last: schedRun("s3", "Weekly triage summary", at(-3, 16, 30), "failed", "The bot stopped before the prompt could be sent. Open it to see why.", { bot: "triage-bot" }), webhook: null },
];
const schedRuns = () => [...schedules.map((s) => s.last).filter(Boolean), schedRun("s1", "Morning issue check", at(-1, 9)), schedRun("s1", "Morning issue check", at(-2, 9), "skipped", "Rinne was closed or the Mac was asleep at that time.")];
// ?bc=…: Meow's schedule (bots/preview.ts) and runs that say how they ended.
const bc = new URLSearchParams(location.search).get("bc");
const bcRuns: any[] = [];
if (bc) {
  const meow = (at_ms: number, o = {}) => schedRun("s9", "How are you", at_ms, "started", "", { terminal: "lantern--bot-meow", bot: "meow", ...o });
  const runs = [
    meow(meowRuns.second, { outcome: "working" }),
    meow(meowRuns.first, { trigger: "manual", outcome: "replied", took_ms: 6000, reply: "Meow! 😺 *stretches* Mrrp mrrp. Meow?" }),
    meow(at(-1, 10), { outcome: "quiet", took_ms: 4000 }),
    schedRun("s9", "How are you", at(-2, 10), "skipped", "The bot is still working on the last run.", { terminal: null, bot: "meow" }),
  ];
  schedules.unshift({ id: "s9", name: "How are you", prompt: "How are you", target: { kind: "bot", slug: "meow", separate: false }, when: { kind: "daily", time: 600 }, model: "", effort: "", on: true, missed: "skip", next_ms: at(1, 10), last: runs[0], webhook: null });
  bcRuns.push(...runs);
}
handlers.schedule_list = () => schedules;
handlers.schedule_save = ({ schedule: s }) => { const id = s.id || `s${schedules.length + 1}`; const old = schedules.find((x) => x.id === id); const n = { last: null, webhook: null, ...old, ...s, id, next_ms: s.on ? at(1, 9) : null }; schedules = old ? schedules.map((x) => (x.id === id ? n : x)) : [...schedules, n]; return id; };
handlers.schedule_delete = ({ id }) => { schedules = schedules.filter((s) => s.id !== id); return null; };
handlers.schedule_run = ({ id }) => { const s = schedules.find((x) => x.id === id); return (s.last = schedRun(id, s.name, Date.now(), "started", "", { trigger: "manual" })); };
handlers.schedule_history = ({ id }) => (id === "s9" ? bcRuns : schedRuns().filter((r) => r.id === id));
handlers.schedule_calendar = ({ fromMs, toMs }) => ({ runs: schedRuns().filter((r) => r.at_ms >= fromMs && r.at_ms < toMs), coming: ([...[1, 2, 3, 4, 5, 6, 7, 8].map((d) => ["s1", at(d, 9)]), ...Array.from({ length: 300 }, (_, i) => ["s2", now + i * 900e3])] as [string, number][]).filter(([, t]) => t >= fromMs && t < toMs) });
handlers.schedule_webhook = ({ id, on }) => { const url = on ? "http://127.0.0.1:52814/hook/9ab3" : null; schedules.find((s) => s.id === id).webhook = url; return url; };
handlers.reply_quiet = () => false;
handlers.schedule_github = ({ id, watch }: any) => { schedules.find((s) => s.id === id).github = watch; return null; };
handlers.dock_glance = () => [{ term: "lantern--docs-fix", name: "docs-fix · lantern", state: "needs", what: "wants your approval" }, { term: "lantern--upload-bug", name: "upload-bug · lantern", state: "working", what: "working" }, { term: "lantern--triage-1", name: "triage-1 · lantern", state: "finished", what: "finished" }];
handlers.dock_open = () => null;
const bwBar = { tabs: [{ id: 1, url: "https://example.com/", title: "Example Domain", loading: false }, { id: 2, url: "https://docs.github.com/en", title: "GitHub Docs", loading: true }], active: 1, note: "" };
Object.assign(handlers, { browser_state: () => bwBar, browser_open: () => null, open_link: () => null, browser_go: () => null, browser_nav: () => null, browser_select: ({ id }: any) => { bwBar.active = id; return null; }, browser_close: () => null, browser_external: () => null, browser_clear: () => { throw "On this macOS the browser shares its data store with Rinne, so Rinne does not clear it."; } });
const flowRun = (state: string, o = {}) => ({ id: `r${state}`, flow: "f1", name: "Issue to fix", at_ms: now - 3600e3, trigger: "manual", state, input: { text: "#452", data: null }, steps: [
  { name: "Sort", kind: "bot", state: "done", start_ms: now - 3600e3, end_ms: now - 3500e3, output: "bug, P2\nThe search index overflows past 2 GB.", reason: "", terminal: "lantern--bot-triage-bot", bot: "triage-bot" },
  { name: "Fix", kind: "session", state: state === "running" ? "running" : state, start_ms: now - 3500e3, end_ms: state === "running" ? 0 : now - 3000e3, output: null, reason: state === "failed" ? "Its session ended before it answered. Open it to see why." : "Waiting for your answer or approval.", terminal: "lantern--upload-bug", bot: null },
  { name: "Tell me", kind: "notify", state: state === "running" ? "waiting" : "skipped", start_ms: 0, end_ms: 0, output: null, reason: "", terminal: null, bot: null },
], ...o });
let flows: any[] = [{ id: "f1", name: "Issue to fix", running: true, last: flowRun("running"), steps: [
  { name: "Sort", action: { kind: "bot", slug: "triage-bot", separate: false }, text: "Suggest labels for {{input}}" },
  { name: "Fix", action: { kind: "session", slug: "lantern", track: "", model: "sonnet", effort: "" }, text: "Fix the issue described in {{step 1}}" },
  { name: "Tell me", action: { kind: "notify" }, text: "Done: {{step 2}}" },
] }];
Object.assign(handlers, {
  flow_list: () => flows, flow_runs: ({ id }: any) => (id === "f1" ? [flowRun("running"), flowRun("failed", { at_ms: now - 86400e3, trigger: "webhook", input: { text: "", data: "{}" } })] : []),
  flow_save: ({ flow: f }: any) => { if (!f.name.trim()) throw "Give the flow a name of up to 60 characters."; const id = f.id || `f${flows.length + 1}`; flows = [...flows.filter((x) => x.id !== id), { running: false, last: null, ...f, id }]; return id; },
  flow_delete: ({ id }: any) => { flows = flows.filter((f) => f.id !== id); return null; }, flow_run: () => "r1", flow_stop: () => { flows = flows.map((f) => ({ ...f, running: false })); return null; },
  flow_export: ({ id }: any) => { const f = flows.find((x) => x.id === id); return JSON.stringify({ rinne_flow: 1, name: f.name, steps: f.steps }, null, 2); }, flow_export_file: () => "/Users/you/Rinne/flows/exports/issue-to-fix.json",
  flow_import: ({ text }: any) => { const v = JSON.parse(text); if (v.rinne_flow !== 1) throw "That is not a Rinne flow, or it was made by a newer Rinne."; const id = `f${flows.length + 1}`; flows = [...flows, { id, name: v.name, steps: v.steps, running: false, last: null }]; return id; },
  activity_list: () => ([
    [0.4, "merge", "You", "Merged docs-fix into main of lantern", "merged", "", "lantern--docs-fix"],
    [0.5, "approval", "You", "Bash rm -rf node_modules", "denied", "Not in this copy", "lantern--upload-bug"],
    [1.2, "approval", "You", "Bash git push origin rinne/docs-fix", "allowed", "", "lantern--docs-fix"],
    [2, "schedule", "Schedule", "Morning issue check", "started", "", "lantern--issue-triage-1"],
    [3, "session", "Rinne", "Session upload-bug in lantern", "started", "Fix #451: crash when the cache folder is missing", "lantern--upload-bug"],
    [24, "flow", "Webhook", "Issue to fix", "failed", "Fix: Its session ended before it answered. Open it to see why.", null],
    [26, "session", "You", "Bot Bot Trail", "deleted", "Its notes and files went to the Trash", null],
    [27, "schedule", "Schedule", "Watch the build", "skipped", "The last run is still working.", null],
    [29, "trust", "You", "Trusted the folder of a new copy", "trusted", "Same repo, with the click on another session", "lantern--docs-fix"],
    [74, "merge", "You", "Merged old-spike into main of lantern", "merged", "", "lantern--old-spike"],
  ] as [number, ...string[]][]).map(([h, kind, who, what, result, detail, terminal]) => ({ at_ms: now - (h as number) * 3600e3, kind, who, what, result, detail, terminal, bot: null, flow: kind === "flow" ? "f1" : null })),
});
const file = (name: string, kind: string, origin: string, h: number, size: number, more = {}) => ({ path: `/Users/you/Rinne/workspaces/lantern/sessions/upload-bug/copy/${name}`, name: name.split("/").pop(), rel: name, kind, size, at_ms: now - h * 3600e3, origin, project: "lantern", owner: "upload-bug", owner_kind: "session", terminal: "lantern--upload-bug", bot: null, favourite: false, folder: "", ...more });
const PLAN = "# Retry uploads\n\nWhy: uploads fail when the cache is **busy**.\n\n## Steps\n\n1. Read `chunk.ts`\n2. Add a retry\n   - at most three times\n- [x] Tests\n\n| File | Change |\n|---|---|\n| chunk.ts | retry |\n\n```ts\nretry(3)\n```\n";
let libFolders = ["Reports"];
let libFiles = [
  file("docs/report.md", "document", "changed", 1, 4200, { favourite: true, folder: "Reports" }), file("shot.png", "image", "attachment", 2, 68), file("src/upload/chunk.ts", "code", "changed", 3, 18_400),
  file("data/issues.csv", "sheet", "changed", 30, 220_000), file("spec.pdf", "document", "attachment", 50, 1_800_000), file("demo.mov", "media", "attachment", 80, 42_000_000), file("build/out.bin", "other", "scratch", 90, 900),
  file("labels.csv", "sheet", "attachment", 5, 900, { owner: "Triage bot", owner_kind: "bot", bot: "triage-bot", project: "" }),
];
const docTexts: Record<string, string> = { "/Users/you/code/lantern/CLAUDE.md": "# Lantern\n\nUse tabs. Run `npm test` before you finish.\n", "/Users/you/.claude/plans/retry-uploads.md": PLAN, "/Users/you/Rinne/bots/triage-bot/memory.md": "Labels: bug, docs\n" };
Object.assign(handlers, {
  usage_read: ({ starts }: { starts: number[] }) => ({ prices_read: "2026-11-03", rows: starts.flatMap((_, day) => [["lantern", "session", "upload-bug", "Fix #451: crash when the cache folder is missing", "claude-opus-5-5", 0.9], ["lantern", "bot", "bot-triage-bot", "Triage bot", "claude-haiku-5-5", 0.05], ["harbor", "session", "login-flow", "Add passkey sign-in", "some-new-model", null]].flatMap(([project, kind, name, title, model, c], k) => {
    const n = Math.abs(Math.round(Math.sin(day * 1.7 + k * 2) * 40 * (k === 2 ? 0.2 : 1)));
    return n < 6 || (day % 7 > 4 && k) ? [] : [{ day, project, kind, name, title, terminal: `${project}--${name}`, bot: kind === "bot" ? "triage-bot" : null, status: k === 2 ? "merged" : "active", model, input: n * 900, output: n * 700, cache_read: n * 41000, cache_write: n * 2600, replies: n, cost: c == null ? null : (n * (c as number)) / 10 }];
  })) }),
  library_list: () => ({ files: libFiles, folders: libFolders }),
  library_mark: ({ path, favourite, folder }: any) => { libFiles = libFiles.map((f) => (f.path === path ? { ...f, favourite, folder } : f)); return null; },
  library_folder: ({ from, to }: any) => { libFolders = [...libFolders.filter((f) => f !== from), ...(to ? [to] : [])].sort(); libFiles = libFiles.map((f) => (from && f.folder === from ? { ...f, folder: to } : f)); return null; },
  library_open: () => null,
  library_preview: ({ path }: any) => (path.endsWith(".png") ? { kind: "image", mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", note: "" } : path.endsWith(".md") ? { kind: "text", mime: "text/plain", data: PLAN, note: "" } : /\.(ts|csv)$/.test(path) ? { kind: "text", mime: "text/plain", data: "export const retries = 3;\n", note: "" } : { kind: "none", mime: "", data: "", note: "This type of file has no preview. Open it, or show it in Finder." }),
  docs_list: () => Object.keys(docTexts).map((path, i) => ({ path, name: path.split("/").pop(), group: ["project", "plan", "memory"][i], owner: ["lantern", "", "Triage bot"][i], size: 100, at_ms: now - i * 86400e3, editable: i === 0 })),
  doc_read: ({ path }: any) => docTexts[path],
  doc_save: ({ path, text }: any) => { docTexts[path] = text; return null; },
  search_all: ({ q, titlesOnly }: any) => [
    { kind: "session", title: "old-spike", sub: "lantern · Spike: stream uploads in chunks", snippet: "", at_ms: now - 50 * 86400e3, archived: true, terminal: "lantern--old-spike" },
    { kind: "file", title: "chunk.ts", sub: "upload-bug · src/upload/chunk.ts", at_ms: now - 3 * 3600e3, path: libFiles[2].path },
    { kind: "plan", title: "retry-uploads.md", sub: "Your own", snippet: `Why: ${q} fails when the cache is busy.`, at_ms: now - 86400e3, path: "/Users/you/.claude/plans/retry-uploads.md" },
    ...(titlesOnly ? [] : [0, 2].map((entry) => ({ kind: "message", title: "upload-bug", sub: "lantern · Claude", snippet: `…the crash comes from ${q} when the folder is missing, so I added a retry and a test for it…`, at_ms: now - 3600e3, path: "/t.jsonl", entry, terminal: "lantern--upload-bug", more: 4 }))),
  ].map((h) => ({ snippet: "", project: "lantern", terminal: "", bot: null, path: "", entry: null, archived: false, discarded: false, more: 0, ...h })),
  transcript_read: () => [
    { role: "user", text: "Fix the upload crash", tool: null }, { role: "thinking", text: "Look at chunk.ts first.", tool: null },
    { role: "assistant", text: "The crash comes from the **upload** path when the folder is missing.\n\n- Added a retry", tool: null },
    { role: "tool", text: "", tool: { id: "t", name: "Edit", input: { file_path: "src/upload/chunk.ts" }, result: "ok", failed: false } },
  ].map((e, i) => ({ ...e, time: "", at_ms: now - 3600e3 + i * 60e3, usage: null, model: "claude-opus-5-5" })),
});
const pMarks: Record<string, any> = { "ledger-api": { label: "Ledger", snooze_until: now + 3600e3, done: false } };
const pState = (slug: string): any => (slug === "lantern" ? pInfo.state : (pMarks[slug] ??= { label: "", snooze_until: 0, done: false }));
// Harness jobs (pages/harness/preview.ts); ?harness also leaves a half-done draft to continue.
Object.assign(handlers, harnessHandlers(location.search.includes("harness") && !location.search.includes("empty"), handlers));
// Harness round 2 (HB): fallbacks until pages/harness/preview.ts mocks these with its own job state.
const hxEx: Record<string, any[]> = {};
handlers.harness_examples ??= ({ name, op }: any) => {
  const list = (hxEx[name] ??= [...(handlers.harness_overview({ name }) as any).examples]);
  if (op.add) list.push(...op.add.map((e: any, i: number) => ({ ...e, id: e.id || `n${Date.now()}${i}`, answer: e.aside ? null : e.answer })));
  if (op.delete) hxEx[name] = list.filter((e) => !op.delete.includes(e.id));
  if (op.aside) for (const c of op.aside) { const e = list.find((x) => x.id === c.id); if (!e) throw `There is no example ${c.id} in this job.`; if (!c.aside && e.aside && name === "label-issues") throw "The final check has already used this set-aside example. Moving it to practice would let Rinne learn the answer it was checked on, so it stays set aside."; e.aside = c.aside; if (c.aside) e.answer = null; }
  if (op.import_file || op.import_github) list.push({ id: `r${Date.now()}`, input: "Issue #301: Sync stops after sleep", answer: ["bug"], aside: false });
  return hxEx[name];
};
handlers.harness_check_set ??= () => null;
handlers.harness_drafts ??= () => (location.search.includes("empty") ? [] : [{ name: "Invoice fields", job: "Reads an invoice and fills in amount, date and vendor.", step: 1, updated_ms: Date.now() - 2 * 3600e3 }]);
// ?empty: a brand-new user with nothing set up yet.
if (location.search.includes("empty")) {
  claudeTools.length = 0;
  for (const k of ["flow_list", "flow_runs", "activity_list", "schedule_list", "schedule_history", "workflow_list", "workspace_list", "gate_list", "bot_list", "connections_list", "project_context", "docs_list", "search_all"]) handlers[k] = () => [];
  handlers.harness_patterns = () => ({ patterns: [], latest: [] });
  handlers.usage_read = () => ({ rows: [], prices_read: "2026-11-03" });
  handlers.library_list = () => ({ files: [], folders: [] });
}
// ?trust: a session and the bot wait on Claude Code's folder-trust question.
if (location.search.includes("trust")) {
  sessions[0].activity = "trust";
  const bots = handlers.bot_list({}) as Record<string, unknown>[];
  handlers.bot_list = () => bots.map((b) => ({ ...b, state: "live", activity: "trust", copy: "/Users/you/Rinne/workspaces/lantern/sessions/bot-triage-bot/copy" }));
  handlers.session_trust = ({ id }) => { if (id === sessions[0].terminal) sessions[0].activity = "working"; else handlers.bot_list = () => bots.map((b) => ({ ...b, state: "live", activity: "working" })); return null; };
}
// &update=ready|installing|error|updated: the update notice in the title bar (no flag: Rinne is up to date, nothing shows).
// ready = 0.1.2 downloaded, Restart waits; installing = restarting into it; error = its download failed (Try again);
// updated = the first launch after updating from 0.1.1. The notes are docs/releases/v0.1.1.md as GitHub has them.
const upFlag = flags.get("update");
const upNotes = `Apple silicon, macOS 12+. Everything since 0.1.0 is in #2.

## Sessions

- **A new session is ready in a fraction of a second.** Claude Code used to wait 1–3 s for your \`.zshrc\`. Rinne now
  saves your login environment once and reuses it. If that saved copy can't find \`claude\` (say you just installed
  it), the session falls back to running \`.zshrc\`.
- **No "trust this folder" question for Rinne's own copies.** Sessions, bots and Harness jobs each work in a new copy
  of your repo, so Claude Code asked to trust every one. Rinne now marks its own copies as trusted. Folders outside
  Rinne's home still ask.
- **The @ menu knows your other sessions.** Type \`@fea\` and \`feature-1\` is on top, then this copy's files. Picking a
  session sends your prompt to it, as \`@feature-1\` already did. Sessions started by the last version get the menu
  too, without a restart.
- **The @ menu finds files the way you type them.** \`@ApiService\` offers \`ApiService.java\` first, not
  \`apiservice-*.ts\` look-alikes, because a capital letter asks for that case. \`@apisvcimpl\` finds
  \`ApiServiceImpl.java\`.
- **\`@feature-1\` wakes a brand-new session.** A message to a session that had not had a turn yet reached its inbox but
  never woke it.
- **Titles come from Claude Code.** A session shows your rename, else Claude Code's own title (\`/rename\`, or the one it
  makes), else your first message. Each name chip keeps its own colour.
- **Split button** in the session header: open another session, or a new one, beside this one.
- **Reuse a discarded session's name.** The old one becomes \`<name>-1\`, so Search still finds what was said in it.

## Bots

- **Bots run by themselves.** Rinne starts every bot when it opens, and starts it again if its process ends, until you
  press Stop.
- **Stop means stopped.** A stopped bot stays stopped until you press Start. A schedule's prompt waits in the bot's
  queue and goes in when you press Start. A flow step for a stopped bot fails and says why.
- **A message typed just after a bot starts is no longer lost.** It waits until Claude Code is ready.
- Bots live on the Bots page only. They no longer show as rows on the Sessions page or in the command palette.

## Project tabs

- **Overview** puts sessions on a board by state: working, needs you, ready to merge, no changes yet. Track chips sit on
  top; the plan, todos, files, folders and tasks sit below.
- **Plan** reads as one document with an outline beside it. Finished phases fold away, and Start phase is the one gold
  button.
- **Files** marks the files a session changed in its copy and opens them side by side with your folder. With no file
  open, it lists what each session changed.
- **Git** draws each session's branch as a line off main. Pick one to see its files and what you can do with it:
  update it from main, merge it, open a pull request, or discard it. Each action says what it does. Each repo's
  uncommitted files, recent commits and branches sit beside the map.
- **Settings** puts About this project beside Automation, with Remove project apart at the bottom.
- **Review in Git** and **Open in Git** open the Git tab with that session picked. Arrow keys move between the tabs.
- The Tasks window no longer shows its heading twice. New text is translated into German, Spanish, French, Hindi and
  Japanese.

## Terminal

- The terminal now looks like part of Rinne: the app's background and text colours, its JetBrains Mono font, and its
  colour palette for program output. It has a 16px inset and no black frame. Cursor and selection use your accent
  colour.

## Licence

- Rinne is licensed under FSL-1.1-ALv2. The app now carries its licence and the Apache 2.0 notice for the bundled hc.

## Install or update

\`\`\`sh
curl -fsSL https://raw.githubusercontent.com/kaiwalyakoparkar/rinne/main/install.sh | sh
\`\`\`

While the repo is private:

\`\`\`sh
gh api repos/kaiwalyakoparkar/rinne/contents/install.sh -H 'Accept: application/vnd.github.raw' | sh
\`\`\`

Bundles hc 0.1.22. Signed ad-hoc (no Developer ID).
`;
const upUrl = "https://github.com/kaiwalyakoparkar/rinne/releases/tag/v0.1.2";
let upState: any = {
  current: upFlag === "updated" ? "0.1.2" : "0.1.1",
  phase: upFlag === "ready" || upFlag === "installing" || upFlag === "error" ? upFlag : "idle",
  latest: upFlag && upFlag !== "updated" ? { version: "0.1.2", notes: upNotes, published_at: "2026-12-05T09:30:00Z", url: upUrl } : null,
  error: upFlag === "error" ? "Could not download the new version. Rinne will try again in an hour." : null,
  checked_at: now,
  just_updated: upFlag === "updated" ? { from: "0.1.1", to: "0.1.2", notes: upNotes, url: upUrl } : null,
};
Object.assign(handlers, {
  update_status: () => upState,
  update_check: () => upState,
  update_install: () => new Promise(() => {}), // the real app quits and opens again here
  update_dismiss: () => { upState = { ...upState, just_updated: null }; return null; },
});
Object.assign(handlers, {
  session_edit: ({ slug, name, change }: any) => { const s = [...sessions, ...others.flatMap((o) => o.sessions.filter(() => o.slug === slug))].find((x) => x.name === name); if (s) Object.assign(s, change); return null; },
  session_stop: ({ name }: any) => { const s = sessions.find((x) => x.name === name); if (s) Object.assign(s, { state: null, activity: null }); return null; },
  session_fork: ({ name, newName }: any) => { const s = sessions.find((x) => x.name === name)!; sessions.unshift({ ...s, name: newName, terminal: `lantern--${newName}`, created_ms: Date.now(), last_ms: Date.now(), activity: "idle" } as any); return `lantern--${newName}`; },
  session_new: ({ name, opts }: any) => { if (sessions.some((s) => s.name === name)) throw `A session named ${name} already exists in this workspace.`; sessions.unshift({ ...sessions[0], name, task: opts.prompt, terminal: `lantern--${name}`, kind: opts.kind, track: opts.track, created_ms: Date.now(), last_ms: Date.now() } as any); return `lantern--${name}`; },
  session_resume: ({ name }: any) => { const s = sessions.find((x) => x.name === name)!; Object.assign(s, { state: "live", activity: "working" }); return s.terminal; },
  session_transcript: () => "/Users/you/.claude/projects/x/0a1b2c3d-1111-2222-3333-444455556666.jsonl",
  session_screens: () => [...sessions, ...others.flatMap((o) => o.sessions)].filter((s) => s.state === "live").map((s) => [s.terminal, ["● Read(src/upload/chunk.ts)", "  ⎿ 214 lines", "● The crash comes from the missing folder.", "", `> ${s.name}`]]),
  session_defaults_get: () => ({ project: null, global: null, session: { model: "opus", effort: "high", mode: "plan" } }),
  session_defaults_set: () => null,
  session_draft: () => ({ name: "", task: "Suggest labels for #452", inputs: [], steps: [{ text: "Read the issue", review: false }, { text: "Post the labels", review: true }], rules: ["Use only labels the repo has."] }),
});
// The Git tab's actions, with the store changing as the real ones change it (sessions.rs merge_msg for the texts).
const sessOf = ({ slug, name }: any) => { const s = (slug === "lantern" ? sessions : others.find((o) => o.slug === slug)?.sessions ?? []).find((x) => x.name === name); if (!s) throw `There is no session named ${name}.`; return s as any; };
const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;
Object.assign(handlers, {
  session_merge: (a: any) => { const s = sessOf(a), n = s.ahead + (s.changes.length ? 1 : 0); if (!n) return "Nothing to merge yet."; Object.assign(s, { status: "merged", state: null, activity: null, changes: [], ahead: 0 }); return `Merged: ${commits(n)} on main.`; },
  session_update: (a: any) => { const s = sessOf(a); return s.ahead ? `Replayed: ${commits(s.ahead)} on main.` : "Nothing to merge yet."; },
  session_pr: (a: any) => { const s = sessOf(a); if (s.changes.length) Object.assign(s, { ahead: s.ahead + 1, changes: [] }); return "https://github.com/you/lantern/pull/42"; },
  session_discard: (a: any) => { Object.assign(sessOf(a), { status: "discarded", state: null, activity: null }); return null; },
  session_message: () => null, // the call log (window.__calls) holds what was sent
});
handlers.terminal_states = () => [...sessions, ...(handlers.bot_list({}) as typeof sessions)].filter((s) => s.terminal && s.state).map((s) => [s.terminal, s.state, s.activity]);
// ?project: the project tabs on their own, until the Sessions page mounts them.
const pInfo = {
  state: { label: "Lantern", snooze_until: 0, done: false, tracks: [{ name: "src/upload/", folder: "src/upload" }, { name: "Docs", folder: "" }], folders: ["/Users/you/code/harbor"], links: { "upload-bug": "Phase 1: Read the code" }, tasks_ok: {} },
  notes: { have: ["brief.md", "plan.md", "tracker.md", "todos.md"], dir: "/Users/you/Rinne/workspaces/lantern/project", added: ["spec.pdf", "labels.csv"], todos: [{ line: 2, text: "Ask about the 2 GB limit", done: false }, { line: 3, text: "Rename the cache folder", done: true }],
    phases: [{ line: 2, title: "Phase 1: Read the code", items: [{ line: 3, text: "Find where uploads fail", done: true }, { line: 4, text: "List the callers", done: false }] }, { line: 6, title: "Phase 2: Add the retry", items: [{ line: 7, text: "Retry three times", done: false }] }] },
};
const pFiles: Record<string, string> = {
  "README.md": PLAN, "src/upload/chunk.ts": "// Sends a file in chunks.\nexport const retries = 3;\n\nexport async function send(name: string) {\n  for (let i = 0; i < retries; i++) {\n    if (await put(`/up/${name}`)) return true; /* done */\n  }\n  return false;\n}\n" + Array.from({ length: 400 }, (_, i) => `const line${i} = "${"x".repeat(i % 90)}";`).join("\n") + "\n",
  "page.html": "<h1 style='color:teal'>Hello</h1><script>document.body.innerHTML='SCRIPT RAN'</script><img src='https://example.com/x.png'><p>A page</p>", "data.json": '{"name": "lantern", "sizes": [1, 2, {"deep": true}], "none": null}', "broken.json": '{\n  "a": 1,\n  "b": [1, 2,],\n}\n', "shot.png": "", "deck.pptx": "", "manual.pdf": "", "data.bin": "", "brief.md": "# Brief\n\nWe build lanterns.\n", "plan.md": PLAN, "tracker.md": "# Tracker\n", "todos.md": "# Todos\n",
};
const taskRun = "npm 'run' 'test'\n\nin /Users/you/code/lantern";
const tasksAs = flags.get("tasks");
let pTask: any = tasksAs === "running" ? { state: "live", exit_code: null } : tasksAs === "failed" ? { state: "finished", exit_code: 1 } : { state: null, exit_code: null }, pOk = pTask.state ? taskRun : "", pStamp = 1;
/** Folders made with New folder: the tree is otherwise worked out from the files' paths. */
const pDirs = new Set<string>();
/** Each path under `rel` (itself included), for a folder's rename or Trash. */
const under = (rel: string) => Object.keys(pFiles).filter((k) => k === rel || k.startsWith(`${rel}/`));
let templates = [{ name: "Starter", files: ["brief.md", "plan.md", "todos.md"], builtin: true }, { name: "Web app", files: ["brief.md", "todos.md"], builtin: false }];
let ideDiffs = location.search.includes("ide") ? [{ id: 1, slug: "lantern", session: "upload-bug", at: "session:upload-bug", rel: "src/upload/chunk.ts", tab: "t", patch: "@@ -1,2 +1,2 @@\n // Sends a file in chunks.\n-export const retries = 1;\n+export const retries = 3;\n", new_file: false }] : [];
const harbor = { name: "harbor", path: "/Users/you/code/harbor", branch: "dev", changes: [[" M", "web/login.tsx"]], branches: [], commits: [] };
Object.assign(handlers, {
  project_read: () => structuredClone(pInfo), project_marks: () => ({ lantern: pInfo.state, ...pMarks }), project_free_notes: ({ on }: any) => { (pInfo.state as any).free_notes = on; return null; },
  project_label: ({ slug, label }: any) => { pState(slug).label = label; return null; }, project_snooze: ({ slug, until }: any) => { pState(slug).snooze_until = until; return null; }, project_done: ({ slug, done }: any) => { Object.assign(pState(slug), { done, kept_active: !done }); return null; },
  project_track: ({ from, to, folder }: any) => {
    if (!from && !to) throw "Give the track a name.";
    if (to && to !== from && pInfo.state.tracks.some((t) => t.name === to)) throw `There is a track named ${to} already.`;
    pInfo.state.tracks = [...pInfo.state.tracks.filter((t) => t.name !== from), ...(to ? [{ name: to, folder }] : [])];
    if (from && to) for (const s of sessions) if (s.track === from) s.track = to; // a rename moves its sessions too
    return null;
  },
  project_attach: ({ path }: any) => { if (path === "/Users/you/code/lantern") throw "That is the project's own repo."; if (pInfo.state.folders.includes(path)) throw `${path} is attached already.`; pInfo.state.folders.push(path); return null; },
  project_unattach: ({ path }: any) => { pInfo.state.folders = pInfo.state.folders.filter((f) => f !== path); return null; },
  project_add_file: ({ path }: any) => { const n = path.split("/").pop(); if (n.startsWith(".env")) throw `${n} usually holds passwords, so it is not added.`; if (!pInfo.notes.added.includes(n)) pInfo.notes.added.push(n); return `${pInfo.notes.dir}/added-files/${n}`; },
  project_link: ({ session, phase }: any) => { if (!sessions.some((s) => s.name === session)) throw `There is no session named ${session}.`; (pInfo.state.links as Record<string, string>)[session] = phase; return null; },
  project_list_change: ({ file, op, line, value }: any) => { const all = file === "todos.md" ? [pInfo.notes.todos] : pInfo.notes.phases.map((p) => p.items); for (const l of all) { const i = l.findIndex((x) => x.line === line); if (op === "tick" && i >= 0) l[i] = { ...l[i], done: !l[i].done }; if (op === "edit" && i >= 0) l[i] = { ...l[i], text: value }; if (op === "remove" && i >= 0) l.splice(i, 1); } if (op === "add") (file === "todos.md" ? pInfo.notes.todos : pInfo.notes.phases.find((p) => p.line === line)!.items).push({ line: Math.random(), text: value, done: false }); return null; },
  project_recent: () => [{ root: "session:upload-bug", rel: "src/upload/chunk.ts", at_ms: now - 6e5 }, { root: "repo", rel: "README.md", at_ms: now - 36e5 }],
  project_tree: ({ rel }: any) => { const seen = new Map<string, any>(); for (const f of [...Object.keys(pFiles), ...[...pDirs].map((d) => `${d}/`)]) { if (rel && !f.startsWith(rel + "/")) continue; const rest = rel ? f.slice(rel.length + 1) : f, n = rest.split("/")[0]; if (n) seen.set(n, { name: n, rel: rel ? `${rel}/${n}` : n, dir: rest.includes("/") }); } return [...seen.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)); },
  project_find: ({ q }: any) => Object.keys(pFiles).filter((f) => f.includes(q)),
  project_open: ({ rel }: any) => {
    if (rel.endsWith(".pdf") && rel in pFiles) return { kind: "pdf", mime: "application/pdf", data: "JVBERi0xLjQKJSVFT0YK", note: "", at_ms: 1, size: 14, editable: false };
    if (rel.endsWith(".bin") && rel in pFiles) return { kind: "none", mime: "", data: "", note: "This type of file has no preview. Open it, or show it in Finder.", at_ms: 1, size: 900, editable: false };
    if (/\.(png|pptx)$/.test(rel)) return { ...(handlers.library_preview({ path: "x.png" }) as object), ...(rel.endsWith(".pptx") ? { note: "A picture of the first page, made by macOS Quick Look. Open the file in its app for the rest." } : {}), at_ms: 1, size: 68, editable: false }; if (!(rel in pFiles)) throw `${rel} is not there any more.`; return { kind: "text", mime: "text/plain", data: pFiles[rel], note: "", at_ms: pStamp, size: pFiles[rel].length, editable: true }; },
  project_stat: ({ rel }: any) => (/\.(png|pptx|pdf|bin)$/.test(rel) ? 1 : pStamp),
  project_save: ({ rel, base, text, force }: any) => { if (base != null && pFiles[rel] !== base && !force) throw "The file changed on disk since you opened it."; pFiles[rel] = text; pStamp++; return null; },
  project_note_save: ({ file, text }: any) => { pFiles[file] = text; pStamp++; if (!pInfo.notes.have.includes(file)) pInfo.notes.have.push(file); return null; },
  project_rename: ({ from, to }: any) => { if (to in pFiles || pDirs.has(to)) throw `${to} is there already.`; for (const k of under(from)) { pFiles[to + k.slice(from.length)] = pFiles[k]; delete pFiles[k]; } if (pDirs.delete(from)) pDirs.add(to); return null; },
  project_trash: ({ rel }: any) => { for (const k of under(rel)) delete pFiles[k]; pDirs.delete(rel); return null; },
  project_new_folder: ({ rel }: any) => { pDirs.add(rel); return null; }, project_finder: () => null,
  project_remove: ({ slug }: any) => { const live = sessions.filter((s) => s.status === "active").map((s) => s.name); if (slug === "lantern" && live.length) throw `Still active here: ${live.join(", ")}. Merge or discard them first.`; removed.add(slug); return null; },
  project_diff: () => ({ against: "where it branched from main", patch: "@@ -1,4 +1,5 @@\n // Sends a file in chunks.\n-export const retries = 1;\n+export const retries = 3;\n+export const wait = 200;\n \n export async function send(name: string) {\n" }),
  template_list: () => templates,
  template_save: ({ name }: any) => { const files = [...pInfo.notes.have]; templates = [...templates.filter((t) => t.name !== name), { name, files, builtin: false }]; return files; },
  template_apply: ({ name }: any) => { const w = templates.find((t) => t.name === name)!.files.filter((f) => !pInfo.notes.have.includes(f)); for (const f of w) { pInfo.notes.have.push(f); pFiles[f] ??= `# ${f}\n`; } return w; },
  template_trash: ({ name }: any) => { templates = templates.filter((t) => t.name !== name); return null; },
  ide_diffs: () => ideDiffs, ide_answer: ({ id }: any) => { ideDiffs = ideDiffs.filter((d) => d.id !== id); return null; }, ide_selection: () => null, project_ide: ({ on }: any) => { (pInfo.state as any).ide = on; return null; },
  change_diff: ({ input }: any) => ({ at: "repo", rel: String(input.file_path ?? "").split("/").pop(), patch: "@@ -1,2 +1,2 @@\n # Config\n-retries = 1\n+retries = 3\n", new_file: false }),
  session_add_file: ({ name }: any) => `/Users/you/Rinne/workspaces/lantern/project/added-files/${name}`, session_add_dropped: () => [],
  project_locate: ({ text }: any) => { if (!(text in pFiles)) throw `${text} is not a file of this project.`; return { slug: "lantern", at: "repo", rel: text }; },
  project_git: () => [{ root: "repo", name: "lantern", path: "/Users/you/code/lantern", branch: "main", changes: [[" M", "README.md"], ["??", "page.html"]], branches: [{ name: "main", current: true, at_ms: now - 36e5 }, { name: "rinne/upload-bug", current: false, at_ms: now - 72e5 }], commits: Array.from({ length: 8 }, (_, i) => ({ hash: `a1b2c${i}`, subject: `Commit number ${i}: change the uploader so it waits before it tries again`, author: "You", at_ms: now - i * 86400e3 })) },
    ...pInfo.state.folders.map((path, i) => ({ ...(path === harbor.path ? harbor : { name: path.split("/").pop(), path, branch: path.includes("plain") ? null : "main", changes: [], branches: [], commits: [] }), root: `folder:${i}` }))],
  task_list: () => tasksAs === "none" ? [] : [{ label: "test", line: "npm 'run' 'test'", cwd: "/Users/you/code/lantern", env: {}, problem: "", terminal: "task-test-1", ...pTask }, { label: "deploy", line: "echo ${input:x}", cwd: "", env: {}, problem: "It uses ${input:x}, which only VS Code can fill in.", terminal: "task-deploy-1", state: null, exit_code: null }],
  // Asks first (the exact command), then "runs": a running one restarts and keeps running, otherwise it ends with exit 1.
  task_run: ({ accepted }: any) => { if (pOk !== taskRun && accepted !== taskRun) return taskRun; pOk = taskRun; if (pTask.state !== "live") pTask = { state: "finished", exit_code: 1 }; return null; },
  task_stop: () => { pTask = { state: "finished", exit_code: null }; return null; }, task_output: () => "> lantern@1.0.0 test\n\n1 failing\n",
});
// ?project&empty: a project just added, with nothing in it yet.
if (flags.has("project") && flags.has("empty")) {
  sessions.length = 0;
  Object.assign(pInfo.state, { tracks: [], folders: [], links: {} });
  Object.assign(pInfo.notes, { have: [], added: [], todos: [], phases: [] });
  handlers.project_recent = () => [];
  handlers.task_list = () => [];
}
// ?project&many: 40 sessions (the Git tab's map with many branches): 33 more, a third of them already in main.
if (flags.has("project") && flags.has("many")) for (let i = 1; i <= 33; i++) sessions.push({ name: `task-${i}`, task: `Task ${i}: tidy part ${i} of the uploader`, status: i % 3 ? "active" : "merged", created_ms: now - i * 5 * 3600e3, terminal: `lantern--task-${i}`, state: i % 4 === 1 ? "live" : null, activity: i % 4 === 1 ? "working" : null, changes: i % 3 && i % 5 ? [`src/part-${i}.ts`] : [], ahead: i % 3 ? i % 4 : 0, copy: "", track: "" } as any);
/** A session writes `rel` (the Viewer's 3 s look at the file's time sees it). */
const disk = (rel: string, text = `${pFiles[rel] ?? ""}Edited by a session.\n`) => { pFiles[rel] = text; pStamp++; };
if (flags.has("ondisk")) setInterval(() => disk("README.md"), 4000);
// New project (Sessions page): a folder whose path has "plain" in it is not a git repo until Set up git.
const inited = new Set<string>();
Object.assign(handlers, {
  workspace_add: ({ repo }: any) => {
    const slug = repo.split("/").pop();
    if (repo.includes("plain") && !inited.has(repo)) throw `${repo} is not a git repository. Pick the folder that has your project's .git in it.`;
    removed.delete(slug);
    if (slug !== "lantern" && !others.some((o) => o.slug === slug)) others.push({ slug, repo, base: "main", overlaps: {}, escalations: [], sessions: [] });
    return slug;
  },
  workspace_init: ({ path }: any) => { inited.add(path); return handlers.workspace_add({ repo: path }); },
  // The native picker (pick.tsx): &pick, or window.__preview.pick, else a sample path.
  "plugin:dialog|open": ({ options }: any) => (pv.pick !== undefined ? pv.pick : options?.directory ? "/Users/you/code/shared-lib" : "/Users/you/Downloads/notes.txt"),
});
let bump = () => {};
const waitingOn = new Set((flags.get("waiting") ?? "").split(",").filter(Boolean));
/** A session the New session form started (&start, window.__preview.addSession). */
const addSession = (name: string, o: { prompt?: string; track?: string } = {}) => {
  if (sessions.some((s) => s.name === name)) throw `A session named ${name} already exists in this workspace.`;
  sessions.unshift({ name, task: o.prompt ?? "", status: "active", created_ms: Date.now(), terminal: `lantern--${name}`, state: "live", activity: "working", changes: [], ahead: 0, copy: `/Users/you/Rinne/workspaces/lantern/sessions/${name}/copy`, track: o.track ?? "" });
  bump();
  return `lantern--${name}`;
};
function ProjectPreview() {
  const [tab, setTab] = React.useState(flags.get("discard") ? "Git" : flags.get("tab") ?? "Overview"); // &discard: as the session menu's Discard… does
  const [show, setShow] = React.useState<{ at: string; rel: string } | undefined>();
  const [msg, setMsg] = React.useState("");
  const [theme, setTheme] = React.useState("light");
  const [discard, setDiscard] = React.useState(flags.get("discard"));
  const [picked, setPicked] = React.useState<string | null>(null);
  const [, setV] = React.useState(0);
  // Like the Sessions page: the project is read again every 4 s and after a change, so what the mocks changed shows.
  React.useEffect(() => { bump = () => setV((v) => v + 1); const t = setInterval(bump, 4000); return () => clearInterval(t); }, []);
  const ws = { slug: "lantern", repo: "/Users/you/code/lantern", base: "main", sessions: [...sessions], overlaps: overlapsOf(sessions), escalations: [] } as any;
  const p = { ws, onError: setMsg, onOpenSession: (t: string) => setMsg(`open ${t}`), waiting: (s: { name: string }) => waitingOn.has(s.name), onOpenGit: (s?: string) => { setTab("Git"); setDiscard(null); setPicked(s ?? null); },
    onNewSession: (o?: { prompt?: string; track?: string }) => { setMsg(`new session ${JSON.stringify(o ?? {})}`); const n = flags.get("start"); return n ? Promise.resolve(addSession(n, o)) : undefined; } };
  const openFile = (at: string, rel: string) => { setShow({ at, rel }); setTab("Files"); };
  React.useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return <div className="app" data-theme={theme} style={{ gridTemplateColumns: "minmax(0,1fr)", gridTemplateRows: "44px minmax(0,1fr)" }}>
    <div className="row" style={{ padding: "0 12px" }}><div className="sx-tabs" role="tablist">{["Overview", "Plan", "Files", "Git", "Settings"].map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setDiscard(null); setPicked(null); }}>{t}</button>)}</div><button className="btn btn--ghost btn--sm" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>Theme</button><button className="btn btn--ghost btn--sm" onClick={() => window.dispatchEvent(new CustomEvent("rinne-open-file", { detail: { term: "lantern--upload-bug", text: "src/upload/chunk.ts", line: 120 } }))}>Click a path</button><span id="msg" className="small in-trunc">{msg}</span></div>
    <div style={{ display: "flex", minHeight: 0, minWidth: 0 }}><div className="content" style={{ flex: 1 }}>
      {tab === "Overview" ? <P.ProjectOverview {...p} onOpenFile={openFile} /> : tab === "Plan" ? <P.ProjectPlan {...p} /> : tab === "Files" ? <P.ProjectFiles {...p} show={show} /> : tab === "Git" ? <P.ProjectGit {...p} onOpenFile={openFile} picked={picked} discard={discard} onChanged={() => bump()} onSaveWorkflow={(n) => setMsg(`harness job from ${n}`)} onDiscarded={(s) => { setDiscard(null); setMsg(`discarded ${s.name}`); }} />
        : <P.ProjectSettings {...p} onChanged={() => bump()} onRemoved={() => setMsg("removed lantern")} />}
    </div><P.FilePanel onError={setMsg} /></div>
  </div>;
}
const pv = { pick: flags.has("pick") ? flags.get("pick") || null : undefined as string | null | undefined, fails: new Set((flags.get("fail") ?? "").split(",").filter(Boolean)), hangs: new Set((flags.get("hang") ?? "").split(",").filter(Boolean)), disk, addSession };
const calls: { cmd: string; args: unknown }[] = [];
Object.assign(window, { __preview: pv, __calls: calls, __resetCalls: () => { calls.length = 0; } });
mockIPC((cmd, args) => {
  if (cmd.startsWith("plugin:event|")) return 0;
  let copy = args; try { copy = JSON.parse(JSON.stringify(args ?? {})); } catch {}
  calls.push({ cmd, args: copy });
  if (pv.fails.has(cmd)) throw `${cmd} failed in the preview.`;
  if (pv.hangs.has(cmd)) return new Promise(() => {});
  const h = handlers[cmd];
  if (!h) { console.log("[preview] no mock for", cmd, args); return null; }
  return h(args);
});
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode>{location.search.includes("project") ? <ProjectPreview /> : webviewLabel() === "dock" ? <Dock /> : webviewLabel() === "browser-ui" ? <BrowserBar /> : <App />}</React.StrictMode>);

// ?bc=working|run|history (add &dark): Meow's chat with the Working bubble; that chat opened from Schedules at a run; or
// the Schedules page with Meow's schedule's History open.
if (bc) (async () => {
  const wait = async <T,>(f: () => T | null | undefined) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`?bc=${bc}: timed out`); };
  const btn = (text: string, within: ParentNode = document) => [...within.querySelectorAll("button")].filter((b) => b.textContent?.trim() === text);
  const rail = (label: string) => wait(() => [...document.querySelectorAll(".rail-label")].find((e) => e.textContent === label)?.closest("button"));
  if (bc === "working") return (await rail("Bots"))!.click();
  (await rail("Schedules"))!.click();
  const row = await wait(() => [...document.querySelectorAll(".sc-row")].find((r) => r.textContent?.includes("How are you")));
  btn("History", row)[0].click();
  if (bc === "run") (await wait(() => btn("Open in chat")[1]))!.click();
})();

// ?ns=blank|typed|settings|error|starting|resume|nolist (add &dark, &lang=de): the New session popover in that state, for
// screenshots. error = a name that is taken; starting = a start that never ends; nolist = the list hidden.
const ns = new URLSearchParams(location.search).get("ns");
if (ns) (async () => {
  const wait = async <T,>(f: () => T | null | undefined) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`?ns=${ns}: timed out`); };
  const q = (s: string) => document.querySelector<HTMLElement>(s);
  const type = async (v: string) => { const el = await wait(() => q("input.ns-name") as HTMLInputElement); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); return el; };
  localStorage.setItem("sessions-layout", JSON.stringify({ hideList: ns === "nolist" }));
  if (ns === "starting") handlers.session_new = () => new Promise(() => {});
  (await wait(() => [...document.querySelectorAll(".rail-label")].find((e) => e.textContent === t("Sessions"))?.closest("button")))!.click();
  if (ns === "resume") {
    (await wait(() => q('[title^="cache-retry"]')))!.click();
    (await wait(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Resume with options…")))!.click();
    return;
  }
  (await wait(() => q(ns === "nolist" ? "[data-ns-anchor]" : ".ns-plus")))!.click();
  if (ns === "blank" || ns === "nolist") return;
  const el = await type(ns === "error" ? "upload-bug" : "upload");
  if (ns === "settings") (await wait(() => q(".ns-line")))!.click();
  if (ns === "error" || ns === "starting") el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
})();
