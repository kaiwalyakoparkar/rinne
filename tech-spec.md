# Rinne — Tech Spec (draft 3)

Status: draft for review. Source of truth: the Rinne v1 canvas
(https://claude.ai/artifact/PSYfZUWgKAi1e9Gn6dETZm, boards "Architecture", "Decisions" A1–A25 and the Module
boards). Where this spec and the canvas disagree, the canvas wins. Loop design follows the reference loop
https://github.com/Siddhant-Goswami/harness-engineering-2 (`loop.py`, `agents.py`, `verifier/score.py`); that repo
has no licence, so we copy its ideas, not its code. Items marked **VERIFY** are assumptions not yet checked.

Draft 3 replaces draft 2: Google sign-in and Gemini are out of v1.

## 1. Decisions taken in this draft

| # | Decision | Why |
|---|---|---|
| T1 | Tauri 2: React + TypeScript UI, Rust backend | The app must be light (canvas A2). System WebView, app about 15–30 MB. Cost: backend logic is Rust. See Q6. |
| T2 | herdr-core runs as a bundled sidecar binary (`hc`), pinned commit, private instance | Standalone Rust binary, not a library (canvas A3). Used for interactive sessions only. |
| T3 | The app owns git worktrees, session registry, approvals, scoring, tuner | herdr-core has none of these (§3). |
| T4 | Agents are the official CLIs. Claude Code first; Codex planned, untested | Canvas A1. We never rebuild the agent loop. |
| T5 | Interactive work runs as full sessions; loop runs are one-shot `claude -p` calls | Canvas A23. A loop is unattended and repeats about 65 times per 5 rounds; it needs no terminal, git copy or approval gate. |
| T6 | v1 ships unsigned | Canvas A25. No Developer ID yet. The hardened runtime and a Keychain lock tied to the app do not hold; the holdout is the real guard. |
| T7 | Score code is plain Python | Canvas A8. Matches the reference `score.py`. Needs Python 3.10+ on the Mac; not bundled. |
| T8 | Spec and code live in one repo, `rinne/` | Matches the folder tree on the Architecture board. |

Change any of T1, T2, T5 before M1 starts; after that they are expensive.

## 2. Processes

```
Tauri backend (Rust)          one per app
 ├─ webview (React)           UI, no disk or socket access, talks to backend over Tauri commands + events
 ├─ hc (herdr-core)           sidecar, one private instance, unix socket
 │    └─ terminals            one per interactive session: claude (codex later)
 │         └─ MCP servers     sessions (stdio child of the CLI)
 ├─ gate server               local unix socket; hooks of interactive sessions call it for approvals
 └─ loop runner               spawns one-shot `claude -p` children for loop runs; no hc, no gate
```

The webview never touches disk, Keychain or sockets. Everything goes through `core/` in the Rust backend.

## 3. herdr-core: what it is and how we use it

Facts from the repo (v0.1.22, Apache-2.0, Rust, binary `hc`):

- Client protocol: JSON-RPC 2.0 over a unix socket, one message per line. Spec at `schema/hc.openrpc.json`
  (also `hc schema`).
- `hello {"framed": true}` switches to framed mode, needed for the live stream (`terminal.attach`). Frame:
  `[channel u32 LE][kind u8][len u32 LE][payload]`; kinds DATA, CREDIT, CLOSE, RESIZE, FOCUS, FACTS,
  AUTOMATIC_INPUT. Resize is a frame, not a method.
- Methods we need: `terminal.run`, `terminal.list`, `terminal.get`, `terminal.attach`, `terminal.read`,
  `terminal.send`, `terminal.keys`, `terminal.interrupt`, `terminal.kill`, `terminal.rm`, `terminal.label`,
  `events.subscribe`, `server.status`.
- Events: created, lost, restarted, finished, removed, status, turn, title, labels, size. Heartbeat every 15 s;
  `missed` means refetch a snapshot.
- It manages PTYs and process lifetime, and keeps screen + scrollback across restarts.
- It does **not** do: git worktrees, projects, agent detection, auth on its socket.
- State: `~/.local/state/herdr-core/<session>/`. `HC_SESSION` selects a separate instance.

How we use it:

- Ship `hc` inside the app bundle (`Contents/Resources/bin/hc`, arm64 + x86_64). Start it with
  `HC_SESSION=rinne` so it never collides with a herdr the user already runs.
- `engine/hc_client.rs`: a small client written by hand against the OpenRPC file (about 15 methods + framing),
  on tokio + serde_json. No codegen in v1.
- One herdr terminal per interactive session (you, a bot, a chat, a workflow you run by hand). Labels carry our
  ids: `workspace`, `session`, `bot`, `workflow`.
- Loop runs do **not** use herdr-core (§7).
- Session view = xterm.js fed by `terminal.attach`.

Risks:

- Light shell, heavy agents: each `claude` process uses a few hundred MB by itself. Tauri keeps our share small;
  it cannot shrink theirs. Cap open sessions per workspace in settings.
- 0.1.x, no tagged releases: the API can change. Pin one commit, vendor the OpenRPC file, run a contract test
  against the bundled binary in CI.
- No socket auth: anything running as the user can drive the terminals. Same trust level as the user's shell;
  stated in the security notes, not fixed in v1.
- Licence: include Apache-2.0 text and the output of `hc --licenses` in the app's licence screen.

## 4. Sessions and git copies (`core/workspaces`)

- Workspace = one repo. Registry at `~/Rinne/workspaces/<repo>/registry.json`, written by the app only.
- New session: `git worktree add sessions/<name>/copy -b rinne/<name>`, then `terminal.run` with cwd = copy.
- "Who changed what": file watcher per copy (`notify` crate) plus `git status --porcelain` on each turn end. A
  changed file is marked taken: a warning, not a lock. Derived by the app, never asked from the agent.
- Awareness (canvas A7): `SessionStart` hook prints the brief; `UserPromptSubmit` prints only what changed.
  Sessions tool server: `list_sessions`, `message_session`. Messages land in `sessions/<name>/inbox.jsonl` and
  wait for the peer's next turn. After 5 back-and-forths the thread goes to the user's Inbox. A message informs;
  it never approves.
- Merge back: rebase the session branch on main in the copy; conflicts become an Inbox item. Never force.
- Crash: herdr reports `lost`; files are released, the copy is kept, UI offers Resume or Discard.
- Git copies share one git store: they stop accidents, not a hostile agent.

## 5. Claude Code integration for sessions (`engine/adapters/claude`)

What Claude Code already gives us and we do not rebuild: agent loop, tools, permissions, hooks, MCP client,
skills, memory files, transcripts, sign-in and token refresh.

Per session the app writes a settings file and an MCP config into the session folder and starts:

```
claude --settings <session>/settings.json --mcp-config <session>/mcp.json
```

**VERIFY** exact flag names against the installed CLI version at build time.

- **Approval gate** (canvas A5, A6, A17, A21): a `PreToolUse` hook runs a tiny bundled Rust binary that sends
  the tool call to the gate server and waits.
  - Waits for the user: writes outside the session copy, MCP calls marked as writes, `git push`, anything sent
    out, and any shell command not on an **exact** read-only allowlist (exact commands, no shell parsing).
  - Reads pass at once, except secret paths (A24): `~/.ssh`, `~/.aws`, `.env*`, and `~/Rinne/vault/`, denied in
    the session's permission rules.
  - Edit: the gate replies "denied, use this instead: <edited call>". If the agent's next call matches the
    edit exactly, it passes once without a second card; any difference gets a new card.
  - Gate unreachable (app closed): the hook denies. Sessions keep running; outside writes wait for the app.
  - Only the user approves. Never a peer session, never a bot.
- **Trace for sessions**: `PostToolUse` and `Stop` hooks append to `sessions/<name>/trace.jsonl`. Untested.
- **Bots** (canvas A15): `bots/<name>/bot.md` (name, job, CLI + model, allowed tools) and `memory.md`. Starting a
  bot = starting a session whose settings and tool list come from `bot.md`. The CLI's own permission rules
  enforce the tools. Always-on and scheduled bots are later.
- **Codex**: same shape with `AGENTS.md` for the brief and its own hook file. Never run; v1 is Claude first.

## 6. Sign-in and secrets (`core/integrations`)

| What | Who handles the sign-in | Where it is stored | Can the app read it |
|---|---|---|---|
| Claude subscription | `claude` CLI, in the browser | macOS Keychain, by the CLI | No |
| Remote MCP servers, Claude connectors | `claude` CLI | by the CLI / the user's Claude account | No |
| Codex (later) | its CLI | its own folder | No |
| Tokens for tool servers the user adds | The user, in their own shell (e.g. `export GITHUB_TOKEN=…` in ~/.zshrc) | Their shell environment | No: Rinne stores only the variable name; Claude Code expands `${VAR}` in mcp.json |

- "Connect Claude" opens a herdr terminal running `claude` and waits for login to finish. The app checks
  success by running a no-op command, never by reading the token (canvas A14).
- App-owned tokens are passed to MCP servers as environment variables when a session starts. Never written to
  files, logs or traces. Traces are scrubbed for known token values. Whether a session can reach them is open
  (canvas open item 4).
- Sign-in expires. Connections warns before it ends; on an auth error or a usage limit, the session or loop
  pauses, the Inbox shows "Sign in again" / "Usage limit", and the run resumes after. Not tested.
  **VERIFY** which command reports the end date without reading the token.
- No Keychain access at all (decided 2026-11-27: an unsigned app's Keychain lock only adds password prompts). The vault key is `~/Rinne/.vault-key`, owner-only (0600); the approval gate denies agents reading it, and loop runs are denied all of `~/Rinne`.

## 7. Loop: runner, scorer, tuner (`core/loop`)

Follows the reference loop. Nine steps; two call a model, the rest is plain code.

| # | Step | Who |
|---|---|---|
| 1 | Split cases into training and holdout (holdout by date, sealed) | code |
| 2 | Run the worker on each training case, N times (default 3) | **model**, one-shot |
| 3 | Score each output | code |
| 4 | Write the report: worst cases, misses, the failure log | code |
| 5 | Tuner proposes one change to `worker/`, with a reason and a prediction | **model**, one-shot |
| 6 | Check the walls | code |
| 7 | Re-run steps 2–3 on old and new setup, same cases | model + code |
| 8 | Keep if the likely range of the gain stays above zero, else `git revert` | code |
| 9 | After the last round, run the holdout once | code |

**One run** (canvas A23): a child process, no herdr, no git copy, no gate.

```
claude -p <prompt> --model <m> --output-format stream-json --verbose
       --setting-sources "" --strict-mcp-config --permission-mode dontAsk
       --settings workflows/<name>/worker/.claude/settings.json
       --append-system-prompt <worker CLAUDE.md, imports filled in>
       --tools <allowlist> --no-session-persistence --max-turns <n>
```

- `dontAsk`: anything not on the allowlist is refused; nobody is asked, so an unattended loop never stalls.
- `--setting-sources ""`: the user's own settings and plugins are not loaded.
- Runs execute in `workflows/<name>/worker/`, write only to `scratch/`; after each batch, code puts back any
  other change (`git checkout` + `git clean` on the worker). The worker folder is read-only during runs (A20).
- No web: web tools denied. Pages and issues the task needs are fetched ahead of time into `worker/cache/` and
  read through a tool script (A19). Untested.
- Trace = the saved `stream-json` output, at `workflows/<name>/runs/<round>/<case>.<n>.jsonl`. No hooks.
- A run whose trace reaches outside the worker folder (the vault, `runs/`, `tuner/`, `..`) is thrown away and
  marked unscored. Unscored is never 0 (A18).
- Runs within a batch execute in parallel, capped by a setting. **VERIFY** usage-limit behaviour under load.

**Scorer** (A8, A11, A22): plain Python, `vault/<name>/score.py`, run by the loop runner on each finished run,
once. Returns a score 0–1 and the names of failed checks, never a label. Labels and holdout are encrypted in
`vault/<name>/*.enc`, key in `~/Rinne/.vault-key` (0600, denied to agents), decrypted in memory by the app only. v1 is unsigned (T6): this
stops casual reads, not a determined agent.

**Tuner**: one-shot `claude -p` in `workflows/<name>/tuner/`, file tools only, reads the report and traces, may
edit only `worker/` (except its permission file) and append to `tuner/proposals.md`. **Walls**, checked by code
after it finishes; crossing one reverts the round:

1. It changed a file outside `worker/` (except `tuner/proposals.md`).
2. It changed the worker's permission file. Permissions are the user's to approve, via `proposals.md`.
3. It deleted a tagged rule like `(F2)`. A rule that traces to a logged failure can be reworded, not removed.
4. It touched the cases, the cache, or reached for the vault or the holdout.

**Failure log**: `workflows/<name>/failures.md`, written by the user after manual runs; each worker rule ends with
the tag of the failure it comes from. It goes into every report. This is the "correction notes" input from the
reference session.

**Journal**: `tuner/journal.md`, one entry per round: change, reason, prediction, observed scores, verdict.

**Cost**: about `cases × N × 2 setups` runs per round plus one tuner call. The reference loop: 3 cases × 3 runs,
about 90 s a round, about 65 calls for 5 rounds. Loop Setup shows the estimate before starting.

A workflow you run by hand with one input (canvas "Run the workflow") stays an interactive session (§5).

## 8. Disk layout

```
~/Rinne/
  workspaces/<repo>/registry.json
  workspaces/<repo>/sessions/<name>/{copy/, inbox.jsonl, settings.json, mcp.json, trace.jsonl}
  bots/<name>/{bot.md, memory.md}
  workflows/<name>/{workflow.md, failures.md}
  workflows/<name>/worker/        instructions, memory, tools, cache/, scratch/; own git history
  workflows/<name>/runs/<round>/  traces, outputs, scores.json
  workflows/<name>/tuner/         journal.md, proposals.md
  vault/<name>/                   labels.enc, holdout.enc, score.py (encrypted)
```

Everything is plain files and git (A16). State in the UI is a cache of these files and events.

## 9. IPC and code layout

```
rinne/
  app/        React UI, one folder per nav item
  core/       Rust backend logic: workspaces, integrations, loop; no UI code
  engine/     hc_client, adapters/{claude,codex}, gate server, hook binary (Rust)
  mcp/        sessions (Rust, stdio, single binary)
  defaults/   starter files copied to ~/Rinne/ on first run
```

- UI ↔ backend: Tauri commands and events; TypeScript types generated from Rust types (`specta` or `ts-rs`).
  Capabilities file allows only our own commands.
- The hook called by Claude Code is a tiny Rust binary, so a session start adds no Node process of ours.

## 10. Packaging

- `tauri build`, universal macOS build, unsigned DMG (T6). macOS 12+. Python 3.10+ is a prerequisite for the loop;
  Onboarding checks for it.
- Lightness budget, checked in CI: DMG under 40 MB including `hc`; idle memory of our own processes under 150 MB
  with no session open. Agent CLIs are separate and not in this budget.
- CI: lint, unit tests, hc contract test, one end-to-end session with a fake agent CLI that plays back a recorded
  session, one loop round with a fake `claude -p` that plays back recorded `stream-json`. No model access needed.

## 11. Milestones

1. **M1 Shell (1–2 weeks)**: Tauri shell + bundled `hc` + one Claude Code session in xterm.js; attach, resize,
   restart survives. Measures size and memory against the budget. Proves T1, T2.
2. **M2 Loop on a hand-written workflow**: loop runner, scorer, tuner, walls, journal, holdout, on a
   hand-written `workflow.md` and the issue-triage sample. Proves T5. Harness screens wired to real files.
3. **M3 Gate**: PreToolUse hook → gate server → Inbox card → allow, deny, edit (exact-match pass), fail closed,
   exact shell allowlist, secret-path denies.
4. **M4 Sessions**: worktrees, registry, awareness brief, sessions tool server, who-changed-what, merge back.
5. **M5 Bots and chat**: `bot.md`, bot list, chat view on a session, session trace hooks.
6. **M6 Save as workflow**: trace reader, draft editor, workflow writer.
7. **M7 Onboarding, Connections, Codex adapter, dark theme, packaging.**

## 12. Open questions

- Q1 Whose account pays for loop runs? Default: each person's own Claude plan; loops pause at usage limits.
- Q2 Terms (checked 2026-12-05 against https://code.claude.com/docs/en/legal-and-compliance): each person signs
  in to the unmodified `claude` binary with their own plan, which that page allows; Rinne never collects, stores or
  passes on Claude credentials. Plan limits "assume ordinary, individual usage", and the page says nothing about
  unattended `claude -p` loops or always-on bots, so heavy use is each person's call; ask Anthropic if in doubt.
- Q3 Pin herdr-core by commit, or ask upstream for tagged releases?
- Q4 Who maintains the Rust backend after v1? If that becomes the bottleneck, T1 is the decision to revisit.
- Q5 Licence: settled, Apache-2.0 (LICENSE). Was FSL-1.1-ALv2 up to v0.1.1.
- Q6 When a Developer ID is available, re-enable the hardened runtime for the scorer and lock the vault key to
  the app (A10).

## 13. Feasibility results (2026-11-26, scripts in `spike/`)

Run on one Mac with `claude` 2.1.332, `hc` 0.1.21, `codex` 0.169.0. No app, no Tauri. Tests ran from inside
another Claude Code session, with the user's global settings and plugins loaded, so they are not a clean install.

| # | Question | Result | Evidence |
|---|---|---|---|
| 1 | Can a pre-tool hook hold a tool call, then allow, deny or edit it? | **Pass** | Held 69 s then ran; deny left no file and the agent reported the reason; edited input ran instead of the original, but the agent reported the original (→ canvas A6). `spike/t1a..c` |
| 2 | Can herdr-core start and drive Claude Code? | **Pass** | `terminal.run`, send, wait, read; a 60-line raw client did `hello(framed)` → `terminal.attach` → typed input → RESIZE frame. `spike/raw_client.py` |
| 2b | Do sessions survive? | **Pass** | Same `claude` pid and working session after `server restart` and after `kill -9` of the core. |
| 3 | Does herdr-core see working / done for Claude Code? | **Pass** | `status` events `working` → `done`, plus `turn` and `title`. No hook needed. |
| 4 | Can two sessions know about and message each other? | **Pass** | SessionStart brief; a 40-line stdio MCP server delivered a message; the other session quoted it via UserPromptSubmit. `spike/t4` |
| 5 | Can score files be hidden from the agent? | **Fail without sandbox, pass with it** | A `Read` deny rule alone: `cat` and `python3` printed the secret. With the sandbox, both blocked. Led to the encrypted vault (A9). |
| 6a | Git copy per session, who-changed-what, merge back | **Pass (git only)** | Two worktrees; overlap known before merge; second merge hit a conflict and aborted with work intact. `spike/t6a` |
| 6b | Gate on MCP tool calls | **Pass** | Matcher `mcp__sessions__.*`; deny stopped the message. `spike/t6b` |
| 6d | What the sandbox blocks in normal work | **Works, but costly** | Blocked writes outside the folder, `git init` + commit, and all network. Too tight for sessions; fits loop runs. `spike/t6d` |
| 6e | Hold a call for 2 hours | **Pass** | Held 7197.6 s, then allow, command ran. `spike/t6e` |
| 7 | Does Codex have a pre-tool hook? | **Not proven** | Its binary names `PreToolUse`; none were run. |

First real loop run (script, once): issue labelling, 40 training + 20 holdout cases, 3 runs per case, 1,440 runs.
2 of 5 changes kept; holdout 0.70 → 0.83 (range +0.03 to +0.22). See the canvas Decisions board.

Built app checks (2026-11-27, branch `m1-shell`, release build):

| Check | Result |
|---|---|
| Size and memory (T1) | DMG 7 MB (budget 40); own footprint 93 MB idle with the full UI (budget 150). `scripts/measure.sh` |
| Sessions outlive the app and `kill -9` of hc (T2) | Pass, same pid |
| Real `claude -p` loop round on the example | Pass after fix: `dontAsk` needs `--allowedTools` or the tuner cannot edit |
| Real session: gate hook, SessionStart brief, sessions MCP message | Pass after fix: the prompt must follow `--` (`--mcp-config` is variadic) |
| Gate with real CLI: deny honoured; app closed → deny | Pass |

Notes: Claude Code asks "trust this folder?" once per new own copy (the user answers it in the session terminal).
Session trace hooks were dropped: Save as workflow reads the CLI's own transcript instead.

Still open: overnight hold and app restart while a call is held; Codex; a clean Mac; the worker cache (A19); loop
runs under usage limits; the hand checks of the window in docs/m1-results.md.
