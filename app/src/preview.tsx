// Dev-only preview: the real UI in a browser, with sample data behind every backend command (Tauri mockIPC).
// Not part of the app build (vite builds index.html only).
import { mockIPC } from "@tauri-apps/api/mocks";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Dock } from "./pages/Dock";
import { BrowserBar } from "./pages/Browser";
import { webviewLabel } from "./shell/nav";
import * as P from "./pages/Project";
import { botHandlers } from "./pages/bots/preview";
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
  { name: "issue-triage-1", task: "issue-triage: #453 search fails when the file is over 2 GB", status: "active", created_ms: now - 2 * 86400e3, last_ms: now - 2 * 86400e3 + 900e3, terminal: "lantern--issue-triage-1", state: "live", activity: "done", changes: [], ahead: 0, copy: "/Users/you/Rinne/workspaces/lantern/sessions/issue-triage-1/copy", track: "", scheduled: true },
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
let settings: any = { onboarded: !location.search.includes("onboarding"), agent_workflows: ["issue-triage"] };
const handlers: Record<string, (a: any) => unknown> = {
  settings_get: () => settings,
  settings_set: ({ key, value }) => { const taken = key === "keys" && value && Object.values(value).some((k) => ["Cmd+Q", "Cmd+W", "Cmd+C", "Cmd+,"].includes(k as string)); if (taken) throw "That shortcut is already used."; settings = { ...settings, [key]: value }; if (value === null) delete settings[key]; return null; },
  keys_recording: () => null, login_item: ({ on }) => (on ? "on" : "off"), settings_shells: () => ["/bin/bash", "/bin/zsh"], app_notify: () => null,
  notify_permission: () => "allowed",
  workflow_list: () => [{ name: "issue-triage", cases: 40, has_cases: true, running: false, summary }, { name: "pr-type", cases: 0, has_cases: false, running: false, summary: null }],
  workflow_read: () => ({ has_cases: true, workflow: "# Issue triage\n\nInputs: {{Issue}}\n\n## Task\nSuggest labels for {{Issue}}\n\n## Steps\n1. Read the issue\n2. Pick labels (review stop)\n", instructions: "You label new GitHub issues for example/lantern.\nUse needs-repro only when the issue gives no steps, version or log. (F1)\n", failures: "# Failures\n\n- (F1) Added needs-repro to an issue with full steps and logs\n", journal: "", proposals: "# Proposals\n\n- R3: allow reading closed pull requests\n", summary, baseline: batch, rounds: rounds.map((r) => ({ round: r.round, scores: r.paired ? { old: batch, new: batch } : null })) }),
  workflow_labels: () => ({ training: Object.keys(batch).map((id) => ({ id, input: `Issue #${id}: search fails with error E339 when the file is over 2 GB`, label: ["bug"] })), holdout_count: 20, holdout_used: true }),
  workflow_score_code: () => "def score(output, label):\n    return {'score': 1.0, 'failed': []}\n",
  workflow_versions: () => [{ name: "v1", commit: "a1b2c3d", when: "2026-11-27T10:00:00+05:30" }, { name: "v2", commit: "e4f5a6b", when: "2026-11-27T12:00:00+05:30" }],
  workflow_inputs: () => ["Issue"],
  harness_patterns: () => ({ patterns: [["labels", ["issue-triage"], 14], ["no invented labels", ["issue-triage"], 3]], latest: rounds.map((r) => ["issue-triage", r.round, r.verdict, r.reason]) }),
  workspace_list: () => [{ slug: "lantern", repo: "/Users/you/code/lantern", base: "main", sessions, overlaps: { "src/config/defaults.ts": ["upload-bug", "docs-fix"] }, escalations: [] }, ...others],
  workflow_progress: () => ({ steps: ["Read the issue", "Pick labels (review stop)", "Post the labels"], step: 2, last: "LABELS: bug", state: "live", activity: "done" }),
  gate_list: () => [{ id: 2, session: "lantern--bot-triage-bot", tool_name: "mcp__sessions__table_write", tool_input: { table: "people-1a2b", add: [{ Name: "Linus Torvalds", Company: "Kernel", Status: "New" }], update: [{ row: "r1", set: { Status: "Customer", "Next step date": "2026-12-09" } }], delete: ["r3"] }, cwd: "/Users/you/Rinne/workspaces/lantern/sessions/bot-triage-bot/copy", since_ms: now - 40e3 }, { id: 1, session: "lantern--docs-fix", tool_name: "Bash", tool_input: { command: "git push origin rinne/docs-fix", description: "Push the branch" }, cwd: "/Users/you/Rinne/workspaces/lantern/sessions/docs-fix/copy", since_ms: now - 120e3 }],
  ...botHandlers,
  env_check: () => ({ claude_found: true, claude_version: "2.1.332 (Claude Code)", claude_signed_in: true, python_found: true, python_version: "3.15", python_ok: true }),
  connections_list: () => [{ name: "github", target: "github-mcp-server stdio", enabled: true, token_env: "GITHUB_TOKEN" }],
  github_status: () => ({ installed: true, signed_in: true, detail: "Signed in as you" }),
  project_context: () => [{ workspace: "lantern", repo: "/Users/you/code/lantern", files: ["CLAUDE.md", "CONTRIBUTING.md"] }],
};
const at = (d: number, h: number, m = 0) => { const x = new Date(); return +new Date(x.getFullYear(), x.getMonth(), x.getDate() + d, h, m); };
const schedRun = (id: string, name: string, at_ms: number, result = "started", reason = "", o = {}) => ({ id, name, at_ms, result, reason, trigger: "timer", terminal: result === "started" ? "lantern--triage-1" : null, bot: null, ...o });
let schedules: any[] = [
  { id: "s1", keep: 10, kept: [{ name: "morning-issue-c-3", terminal: "lantern--cache-retry", why: "It has changes." }, { name: "morning-issue-c-1", terminal: "lantern--search-index", why: "You wrote in it." }], name: "Morning issue check", prompt: "Read issues opened since yesterday and suggest labels.", target: { kind: "project", slug: "lantern", track: "src/upload/" }, when: { kind: "weekdays", time: 540 }, model: "sonnet", effort: "", on: true, missed: "run", next_ms: at(1, 9), last: schedRun("s1", "Morning issue check", at(0, 9)), webhook: "http://127.0.0.1:52814/hook/5f1c0a" },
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
  activity_list: () => [
    ["approval", "You", "Bash git push origin rinne/docs-fix", "allowed", "", "lantern--docs-fix"], ["approval", "You", "Bash gh issue close 451", "denied", "Not yet", "lantern--upload-bug"], ["trust", "You", "Trusted the folder of a new copy", "trusted", "", "lantern--docs-fix"],
    ["schedule", "Schedule", "Watch the build", "skipped", "The last run is still working.", null], ["flow", "Webhook", "Issue to fix", "failed", "Fix: Its session ended before it answered.", null], ["merge", "You", "Merged old-spike into main of lantern", "merged", "", "lantern--old-spike"],
  ].map(([kind, who, what, result, detail, terminal], i) => ({ at_ms: now - i * 5 * 3600e3, kind, who, what, result, detail, terminal, bot: null, flow: kind === "flow" ? "f1" : null })),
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
const pState = (slug: string): any => (slug === "lantern" ? (handlers.project_read({}) as any).state : (pMarks[slug] ??= { label: "", snooze_until: 0, done: false }));
// ?empty: a brand-new user with nothing set up yet.
if (location.search.includes("empty")) {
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
Object.assign(handlers, {
  session_edit: ({ slug, name, change }: any) => { const s = [...sessions, ...others.flatMap((o) => o.sessions.filter(() => o.slug === slug))].find((x) => x.name === name); if (s) Object.assign(s, change); return null; },
  session_stop: ({ name }: any) => { const s = sessions.find((x) => x.name === name); if (s) Object.assign(s, { state: null, activity: null }); return null; },
  session_fork: ({ name, newName }: any) => { const s = sessions.find((x) => x.name === name)!; sessions.unshift({ ...s, name: newName, terminal: `lantern--${newName}`, created_ms: Date.now(), last_ms: Date.now(), activity: "idle" } as any); return `lantern--${newName}`; },
  session_new: ({ name, opts }: any) => { sessions.unshift({ ...sessions[0], name, task: opts.prompt, terminal: `lantern--${name}`, kind: opts.kind, track: opts.track, created_ms: Date.now(), last_ms: Date.now() } as any); return `lantern--${name}`; },
  session_resume: ({ name }: any) => { const s = sessions.find((x) => x.name === name)!; Object.assign(s, { state: "live", activity: "working" }); return s.terminal; },
  session_transcript: () => "/Users/you/.claude/projects/x/0a1b2c3d-1111-2222-3333-444455556666.jsonl",
  session_screens: () => [...sessions, ...others.flatMap((o) => o.sessions)].filter((s) => s.state === "live").map((s) => [s.terminal, ["● Read(src/upload/chunk.ts)", "  ⎿ 214 lines", "● The crash comes from the missing folder.", "", `> ${s.name}`]]),
  session_defaults_get: () => ({ project: null, global: null, session: { model: "opus", effort: "high", mode: "plan" } }),
  session_defaults_set: () => null,
  session_draft: () => ({ name: "", task: "Suggest labels for #452", inputs: [], steps: [{ text: "Read the issue", review: false }, { text: "Post the labels", review: true }], rules: ["Use only labels the repo has."] }),
  workflow_save_draft: ({ draft }: any) => draft.name,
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
  "page.html": "<h1 style='color:teal'>Hello</h1><script>document.body.innerHTML='SCRIPT RAN'</script><img src='https://example.com/x.png'><p>A page</p>", "data.json": '{"name": "lantern", "sizes": [1, 2, {"deep": true}], "none": null}', "broken.json": '{\n  "a": 1,\n  "b": [1, 2,],\n}\n', "shot.png": "", "deck.pptx": "", "brief.md": "# Brief\n\nWe build lanterns.\n", "plan.md": PLAN, "tracker.md": "# Tracker\n", "todos.md": "# Todos\n",
};
let pTask: any = { state: null, exit_code: null }, pOk = "", pStamp = 1;
Object.assign(handlers, {
  project_read: () => pInfo, project_marks: () => ({ lantern: pInfo.state, ...pMarks }), project_free_notes: ({ on }: any) => { (pInfo.state as any).free_notes = on; return null; },
  project_label: ({ slug, label }: any) => { pState(slug).label = label; return null; }, project_snooze: ({ slug, until }: any) => { pState(slug).snooze_until = until; return null; }, project_done: ({ slug, done }: any) => { Object.assign(pState(slug), { done, kept_active: !done }); return null; },
  project_track: ({ from, to, folder }: any) => { pInfo.state.tracks = [...pInfo.state.tracks.filter((t) => t.name !== from), ...(to ? [{ name: to, folder }] : [])]; return null; },
  project_unattach: () => { pInfo.state.folders = []; return null; }, project_link: () => null,
  project_list_change: ({ file, op, line, value }: any) => { const all = file === "todos.md" ? [pInfo.notes.todos] : pInfo.notes.phases.map((p) => p.items); for (const l of all) { const i = l.findIndex((x) => x.line === line); if (op === "tick" && i >= 0) l[i] = { ...l[i], done: !l[i].done }; if (op === "edit" && i >= 0) l[i] = { ...l[i], text: value }; if (op === "remove" && i >= 0) l.splice(i, 1); } if (op === "add") (file === "todos.md" ? pInfo.notes.todos : pInfo.notes.phases.find((p) => p.line === line)!.items).push({ line: Math.random(), text: value, done: false }); return null; },
  project_recent: () => [{ root: "session:upload-bug", rel: "src/upload/chunk.ts", at_ms: now - 6e5 }, { root: "repo", rel: "README.md", at_ms: now - 36e5 }],
  project_tree: ({ rel }: any) => { const seen = new Map<string, any>(); for (const f of Object.keys(pFiles)) { if (rel && !f.startsWith(rel + "/")) continue; const rest = rel ? f.slice(rel.length + 1) : f, n = rest.split("/")[0]; seen.set(n, { name: n, rel: rel ? `${rel}/${n}` : n, dir: rest.includes("/") }); } return [...seen.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)); },
  project_find: ({ q }: any) => Object.keys(pFiles).filter((f) => f.includes(q)),
  project_open: ({ rel }: any) => { if (/\.(png|pptx)$/.test(rel)) return { ...(handlers.library_preview({ path: "x.png" }) as object), ...(rel.endsWith(".pptx") ? { note: "A picture of the first page, made by macOS Quick Look. Open the file in its app for the rest." } : {}), at_ms: 1, size: 68, editable: false }; if (!(rel in pFiles)) throw `${rel} is not there any more.`; return { kind: "text", mime: "text/plain", data: pFiles[rel], note: "", at_ms: pStamp, size: pFiles[rel].length, editable: true }; },
  project_stat: ({ rel }: any) => (/\.(png|pptx)$/.test(rel) ? 1 : pStamp),
  project_save: ({ rel, base, text, force }: any) => { if (base != null && pFiles[rel] !== base && !force) throw "The file changed on disk since you opened it."; pFiles[rel] = text; pStamp++; return null; },
  project_note_save: ({ file, text }: any) => { pFiles[file] = text; pStamp++; if (!pInfo.notes.have.includes(file)) pInfo.notes.have.push(file); return null; },
  project_rename: ({ from, to }: any) => { pFiles[to] = pFiles[from]; delete pFiles[from]; return null; }, project_trash: ({ rel }: any) => { delete pFiles[rel]; return null; }, project_new_folder: () => null, project_finder: () => null, project_remove: () => null,
  project_diff: () => ({ against: "where it branched from main", patch: "@@ -1,4 +1,5 @@\n // Sends a file in chunks.\n-export const retries = 1;\n+export const retries = 3;\n+export const wait = 200;\n \n export async function send(name: string) {\n" }),
  template_list: () => [{ name: "Starter", files: ["brief.md", "plan.md", "todos.md"], builtin: true }, { name: "Web app", files: ["brief.md", "todos.md"], builtin: false }], template_save: ({ name }: any) => (name ? ["brief.md", "plan.md"] : null), template_apply: () => ["plan.md"], template_trash: () => null,
  ide_diffs: () => (location.search.includes("ide") ? [{ id: 1, slug: "lantern", session: "upload-bug", at: "session:upload-bug", rel: "src/upload/chunk.ts", tab: "t", patch: "@@ -1,2 +1,2 @@\n // Sends a file in chunks.\n-export const retries = 1;\n+export const retries = 3;\n", new_file: false }] : []), ide_answer: () => null, ide_selection: () => null, project_ide: ({ on }: any) => { (pInfo.state as any).ide = on; return null; },
  change_diff: ({ input }: any) => ({ at: "repo", rel: String(input.file_path ?? "").split("/").pop(), patch: "@@ -1,2 +1,2 @@\n # Config\n-retries = 1\n+retries = 3\n", new_file: false }),
  session_add_file: ({ name }: any) => `/Users/you/Rinne/workspaces/lantern/project/added-files/${name}`, session_add_dropped: () => [],
  project_locate: ({ text }: any) => { if (!(text in pFiles)) throw `${text} is not a file of this project.`; return { slug: "lantern", at: "repo", rel: text }; },
  project_git: () => [{ root: "repo", name: "lantern", path: "/Users/you/code/lantern", branch: "main", changes: [[" M", "README.md"], ["??", "page.html"]], branches: [{ name: "main", current: true, at_ms: now - 36e5 }, { name: "rinne/upload-bug", current: false, at_ms: now - 72e5 }], commits: Array.from({ length: 8 }, (_, i) => ({ hash: `a1b2c${i}`, subject: `Commit number ${i}: change the uploader so it waits before it tries again`, author: "You", at_ms: now - i * 86400e3 })) }, { root: "folder:0", name: "harbor", path: "/Users/you/code/harbor", branch: "dev", changes: [[" M", "web/login.tsx"]], branches: [], commits: [] }],
  task_list: () => [{ label: "test", line: "npm 'run' 'test'", cwd: "/Users/you/code/lantern", env: {}, problem: "", terminal: "task-test-1", ...pTask }, { label: "deploy", line: "echo ${input:x}", cwd: "", env: {}, problem: "It uses ${input:x}, which only VS Code can fill in.", terminal: "task-deploy-1", state: null, exit_code: null }],
  task_run: ({ accepted }: any) => { const text = "npm 'run' 'test'\n\nin /Users/you/code/lantern"; if (pOk !== text && accepted !== text) return text; pOk = text; pTask = { state: "finished", exit_code: 1 }; return null; },
  task_stop: () => null, task_output: () => "> lantern@1.0.0 test\n\n1 failing\n",
});
// Harness (spec4 contract): "label-issues" has finished practising, "sort-support" is practising now (its story grows
// every 3 s and waits at an Ask-me step until harness_answer_idea). Any other name answers as label-issues.
const hxIssues: [string, string[]][] = [
  ["Typo in the export guide", ["docs"]], ["search fails with error E339 when the file is over 2 GB. Steps: open, search. Logs attached.", ["bug"]],
  ["Keyboard shortcut for login", ["feature"]], ["Crash on start, no idea why", ["bug", "needs-repro"]], ["Install page links to an old version", ["docs"]],
  ["Support dark mode in upload", ["feature"]], ["Upload stops at 99 %. Version 3.6, log below.", ["bug"]], ["App froze once yesterday", ["bug", "needs-repro"]],
  ["Add CSV export", ["feature"]], ["README says Node 18, app needs 20", ["docs"]], ["Sync deletes renamed files. Steps: rename, sync. Log attached.", ["bug"]],
  ["Something is wrong with sync", ["bug", "needs-repro"]], ["Let me pick the theme per window", ["feature"]], ["FAQ answer about licences is outdated", ["docs"]],
  ["Settings window cut off at 125 % scaling, screenshot attached", ["bug"]], ["Search sometimes misses files", ["bug", "needs-repro"]],
  ["Docs: explain the cache folder", ["docs"]], ["Export to PDF", ["feature"]], ["Login fails with SSO. Steps and log attached.", ["bug"]], ["Weird behaviour after update", ["bug", "needs-repro"]],
];
const hxExamples = hxIssues.map(([title, answer], i) => ({ id: `i${101 + i}`, input: `Issue #${101 + i}: ${title}`, answer: i >= 16 ? null : answer, aside: i >= 16 }));
const hxCheck = { kind: "labels", allowed: ["bug", "docs", "feature", "needs-repro"] };
const hxDiff = "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n@@ -3,3 +3,4 @@\n Choose every label that applies from: bug, docs, feature, needs-repro.\n+Add needs-repro only when the issue has no steps and no logs. (F1)\n \n Answer with exactly one line: LABELS: label1, label2\n";
const hxLine = (kind: string, text_key: string, vars: Record<string, string | number> = {}, ago = 0, diff?: string) => ({ at_ms: Date.now() - ago, kind, text_key, vars, ...(diff ? { diff } : {}) });
const hxDone = () => [
  hxLine("trying", "harness.story.trying", { examples: 16, repeats: 3 }, 3600e3),
  hxLine("result", "harness.story.result", { right: 12, of: 16, pct: 75 }, 3300e3),
  hxLine("trying", "harness.story.thinking", { round: 1 }, 3250e3),
  hxLine("idea", "harness.story.idea", { round: 1, reason: "Add needs-repro only when there are no steps or logs.", predicted: "Fewer wrong needs-repro." }, 3200e3, hxDiff),
  hxLine("trying", "harness.story.testing", { round: 1 }, 3200e3),
  hxLine("kept", "harness.story.kept", { round: 1, right: 14, of: 16, pct: 87.5, before_right: 12, before_pct: 75 }, 2800e3),
  hxLine("trying", "harness.story.thinking", { round: 2 }, 2750e3),
  hxLine("idea", "harness.story.idea", { round: 2, reason: "Prefer one label per issue.", predicted: "Fewer extra labels." }, 2700e3),
  hxLine("trying", "harness.story.testing", { round: 2 }, 2700e3),
  hxLine("undone", "harness.story.not_better", { round: 2, right: 14, of: 16, pct: 87.5 }, 2300e3),
  hxLine("trying", "harness.story.thinking", { round: 3 }, 2250e3),
  hxLine("idea", "harness.story.idea", { round: 3, reason: "Simplify the rules.", predicted: "" }, 2200e3),
  hxLine("blocked", "harness.story.blocked.lesson", { round: 3, why: "deleted tagged rule (F1)" }, 2200e3),
  hxLine("trying", "harness.story.final_check", { aside: 4 }, 2100e3),
  hxLine("final", "harness.story.final", { right: 3, of: 4, before_right: 2 }, 1800e3),
].reverse();
const hxLiveStart = Date.now();
let hxAsked: boolean | null = null;
const hxLive = () => {
  const ask = "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n@@ -2,2 +2,3 @@\n Sort each message into one category.\n+A message that mentions an invoice or a refund is Billing.\n";
  const all = [
    hxLine("trying", "harness.story.trying", { examples: 12, repeats: 3 }),
    hxLine("trying", "harness.story.progress", { done: 31, total: 36 }),
    hxLine("result", "harness.story.result", { right: 8, of: 12, pct: 66.7 }),
    hxLine("trying", "harness.story.thinking", { round: 1 }),
    hxLine("idea", "harness.story.idea", { round: 1, reason: "Treat messages that mention an invoice as Billing.", predicted: "Fewer Billing messages sorted as Other." }, 0, ask),
    hxLine("ask", "harness.story.ask", { round: 1 }, 0, ask),
    ...(hxAsked === null ? [] : hxAsked ? [hxLine("trying", "harness.story.testing", { round: 1 }), hxLine("trying", "harness.story.progress", { done: 40, total: 72 })] : [hxLine("undone", "harness.story.skipped", { round: 1 }), hxLine("trying", "harness.story.thinking", { round: 2 })]),
  ];
  const n = hxAsked === null ? Math.min(6, 1 + Math.floor((Date.now() - hxLiveStart) / 3000)) : all.length;
  return all.slice(0, n).map((l, i) => ({ ...l, at_ms: hxLiveStart + i * 3000 })).reverse();
};
const hxOverview = (name: string) => name === "sort-support"
  ? { job: "Sort support messages into Billing, Bug, Account or Other.", answer_kind: "choice", binary: true, now: { right: 8, of: 12, pct: 66.7 }, before: null, history: [{ round: 0, pct: 66.7, verdict: "start" }], learned: [],
    misses: [{ id: "m4", input: "Hi, the invoice for March is wrong, please fix.", said: "ANSWER: Other", expected: "Billing" }],
    examples: hxExamples.slice(0, 15).map((e, i) => ({ ...e, id: `m${i + 1}`, input: `Support message ${i + 1}`, answer: i >= 12 ? null : ["Billing", "Bug", "Account", "Other"][i % 4], aside: i >= 12 })),
    aside_count: 3, check: { kind: "exact", ignore_case: true }, final: null, running: true }
  : { job: "Pick labels for each new GitHub issue.", answer_kind: "labels", binary: false, now: { right: 14, of: 16, pct: 87.5 }, before: { right: 12, of: 16, pct: 75 },
    history: [{ round: 0, pct: 75, verdict: "start" }, { round: 1, pct: 87.5, verdict: "kept" }, { round: 2, pct: 87.5, verdict: "undone" }, { round: 3, pct: 87.5, verdict: "blocked" }],
    learned: [{ round: 1, verdict: "kept", reason: "Add needs-repro only when there are no steps or logs.", predicted: "Fewer wrong needs-repro.", diff: hxDiff }, { round: 2, verdict: "undone", reason: "Prefer one label per issue.", predicted: "Fewer extra labels.", diff: "--- a/worker/CLAUDE.md\n+++ b/worker/CLAUDE.md\n@@ -4,0 +5 @@\n+Prefer one label per issue.\n" }, { round: 3, verdict: "blocked", reason: "Simplify the rules.", predicted: "", diff: "" }],
    misses: [{ id: "i104", input: hxExamples[3].input, said: "LABELS: bug", expected: ["bug", "needs-repro"] }, { id: "i116", input: hxExamples[15].input, said: "LABELS: bug, feature", expected: ["bug", "needs-repro"] }],
    examples: hxExamples, aside_count: 4, check: hxCheck, final: { right: 3, of: 4, before_right: 2 }, running: false };
const hxDrafts: Record<string, any> = {};
const hxTemplates = [
  { id: "issues", title: "Label issues", blurb: "Pick labels for a new GitHub issue.", instructions: "You label new GitHub issues.\n\nChoose every label that applies from: bug, docs, feature, needs-repro.\n\nAnswer with exactly one line: LABELS: label1, label2\n", answer_kind: "labels", choices: ["bug", "docs", "feature", "needs-repro"], check: hxCheck, sample: hxExamples.map((e, i) => ({ ...e, answer: hxIssues[i][1], aside: false })) },
  { id: "support", title: "Sort support messages", blurb: "Put each message in one category.", instructions: "Sort each support message into one category: Billing, Bug, Account, Other.\n\nAnswer with exactly one line: ANSWER: <category>\n", answer_kind: "choice", choices: ["Billing", "Bug", "Account", "Other"], check: { kind: "exact", ignore_case: true } },
  { id: "fields", title: "Pull fields out of text", blurb: "For example an invoice: amount, date.", instructions: "Read the text and pull out these fields: amount, date.\n\nAnswer with one JSON object, like {\"amount\": \"\", \"date\": \"\"}.\n", answer_kind: "fields", check: { kind: "fields", fields: ["amount", "date"], ignore_case: true } },
  { id: "summary", title: "Summarise", blurb: "Say it in a few sentences.", instructions: "Summarise the text in at most 3 sentences.\n", answer_kind: "text", check: { kind: "claude", rubric: "Covers the main point and is at most 3 sentences." } },
  { id: "yesno", title: "Yes/no decision", blurb: "Answer yes or no.", instructions: "Decide yes or no.\n\nAnswer with exactly one line: ANSWER: yes or ANSWER: no\n", answer_kind: "yesno", choices: ["yes", "no"], check: { kind: "exact", ignore_case: true } },
  { id: "reply", title: "Write a reply", blurb: "Draft a reply to a message.", instructions: "Write a short, friendly reply to the message.\n", answer_kind: "text", check: { kind: "claude", rubric: "Answers the question asked, is polite, and is under 120 words." } },
  { id: "session", title: "Start from a finished session", blurb: "Use what you did in a session as the starting instructions.", instructions: "", answer_kind: "text", check: { kind: "claude", rubric: "" } },
  { id: "blank", title: "Blank", blurb: "Start with nothing filled in.", instructions: "", answer_kind: "text", check: { kind: "exact", ignore_case: true } },
];
const hxTry = ({ check, expected, answer }: any) => {
  if (check.kind === "labels" && Array.isArray(expected)) {
    const said = String(answer).replace(/^.*?:/, "").split(",").map((s: string) => s.trim().toLowerCase()).filter(Boolean);
    const ok = said.filter((s: string) => expected.includes(s)), extra = said.filter((s: string) => !expected.includes(s)), miss = expected.filter((e: string) => !said.includes(e));
    const score = Math.max(0, (ok.length - extra.length) / Math.max(1, expected.length));
    return { score, right: score >= 0.999, reason: score >= 0.999 ? "All right." : [...miss.map((m: string) => `missing: ${m}`), ...extra.map((x: string) => `not right: ${x}`)].join("; ") };
  }
  if (check.kind === "claude") return { score: 0.6, right: false, reason: "Mentions the main point but is 4 sentences long." };
  const right = String(answer).replace(/^ANSWER:\s*/i, "").trim().toLowerCase() === String(expected).trim().toLowerCase();
  return { score: right ? 1 : 0, right, reason: right ? "All right." : `expected ${expected}` };
};
Object.assign(handlers, {
  harness_templates: () => hxTemplates,
  harness_draft_get: ({ name }: any) => hxDrafts[name] ?? null,
  harness_draft_save: ({ draft }: any) => { hxDrafts[draft.name] = draft; return null; },
  harness_import_file: () => hxExamples.slice(0, 12).map((e, i) => ({ ...e, id: `r${i + 1}`, answer: hxIssues[i][1].join(", "), aside: false })),
  harness_import_github: ({ limit, takeLabels }: any) => hxExamples.slice(0, Math.min(limit ?? 20, 20)).map((e, i) => ({ ...e, id: `gh${101 + i}`, answer: takeLabels ? hxIssues[i][1] : null, aside: false })),
  harness_check_try: hxTry,
  harness_estimate: ({ draft }: any) => {
    const n = draft.examples.length, aside = draft.examples.filter((e: any) => e.aside).length || Math.max(1, Math.round(n * 0.2));
    const r = ({ quick: 1, normal: 3, thorough: 5 } as Record<string, number>)[draft.practice.preset] ?? 3, runs = (n - aside) * 3 * (1 + 2 * r) + aside * 6;
    return { runs, coach_calls: r, judge_calls: draft.check.kind === "claude" ? runs : 0, minutes: Math.ceil((runs * 30 / 4 + r * 60) / 60) };
  },
  harness_create: ({ draft }: any) => draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
  harness_overview: ({ name }: any) => hxOverview(name),
  harness_story: ({ name }: any) => (name === "sort-support" ? hxLive() : hxDone()),
  harness_answer_idea: ({ keep }: any) => { hxAsked = keep; return null; },
  harness_practise: () => null,
  harness_undo: () => null, harness_fix_answer: () => null, harness_lesson: () => null,
  harness_use: ({ input }: any) => ({ answer: /log|steps/i.test(input) ? "LABELS: bug" : "LABELS: bug, needs-repro", run_id: `u${Date.now()}` }),
  harness_feedback: () => null,
});
if (location.search.includes("harness")) {
  handlers.workflow_list = () => [{ name: "label-issues", cases: 16, has_cases: true, running: false, summary }, { name: "sort-support", cases: 12, has_cases: true, running: true, summary: null }];
}
function ProjectPreview() {
  const [tab, setTab] = React.useState("Overview");
  const [show, setShow] = React.useState<{ at: string; rel: string } | undefined>();
  const [msg, setMsg] = React.useState("");
  const [theme, setTheme] = React.useState("light");
  const ws = { slug: "lantern", repo: "/Users/you/code/lantern", base: "main", sessions, overlaps: {}, escalations: [] } as any;
  const p = { ws, onError: setMsg, onOpenSession: (t: string) => setMsg(`open ${t}`), onNewSession: (o?: object) => setMsg(`new session ${JSON.stringify(o ?? {})}`) };
  const openFile = (at: string, rel: string) => { setShow({ at, rel }); setTab("Files"); };
  React.useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return <div className="app" data-theme={theme} style={{ gridTemplateColumns: "minmax(0,1fr)", gridTemplateRows: "44px minmax(0,1fr)" }}>
    <div className="row" style={{ padding: "0 12px" }}><div className="seg" role="tablist">{["Overview", "Plan", "Files", "Git", "Settings"].map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>)}</div><button className="btn btn--ghost btn--sm" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>Theme</button><button className="btn btn--ghost btn--sm" onClick={() => window.dispatchEvent(new CustomEvent("rinne-open-file", { detail: { term: "lantern--upload-bug", text: "src/upload/chunk.ts", line: 120 } }))}>Click a path</button><span id="msg" className="small in-trunc">{msg}</span></div>
    <div style={{ display: "flex", minHeight: 0, minWidth: 0 }}><div className="content" style={{ flex: 1 }}>
      {tab === "Overview" ? <P.ProjectOverview {...p} onOpenFile={openFile} /> : tab === "Plan" ? <P.ProjectPlan {...p} /> : tab === "Files" ? <P.ProjectFiles {...p} show={show} /> : tab === "Git" ? <P.ProjectGit {...p} onOpenFile={openFile} /> : <P.ProjectSettings {...p} />}
    </div><P.FilePanel onError={setMsg} /></div>
  </div>;
}
mockIPC((cmd, args) => {
  if (cmd.startsWith("plugin:event|")) return 0;
  const h = handlers[cmd];
  if (!h) { console.log("[preview] no mock for", cmd, args); return null; }
  return h(args);
});
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode>{location.search.includes("project") ? <ProjectPreview /> : webviewLabel() === "dock" ? <Dock /> : webviewLabel() === "browser-ui" ? <BrowserBar /> : <App />}</React.StrictMode>);
