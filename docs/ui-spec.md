# Rinne v1 — UI spec (from the canvas mockups)

Source: canvas "Rinne v1 UI" (`canvas.json` + `*.dc.html` + `tokens.css`). Backend refs are to `tech-spec.md`
(§5 sessions/gate, §6 sign-in, §7 loop, §8 disk). Paths below are relative to `~/Rinne/` unless absolute.
Copy in quotes or `code` is verbatim from the mockups: copy is the spec. `{x}` = data-bound value.
Sample data (Lantern, `example/lantern`, #452 …) is invented (canvas rule C8); only the shape is spec.

Window: 1440×1040 (Harness long pages 1440×1340). Every screen except Onboarding and New bot:
`TitleBar` (top, full width) → `Rail` (left, 232px) + `main` → optional `Attention` footer (bottom of main column).

---

## 1. Design tokens

- Copy `tokens.css` **as-is** into the app (`app/src/styles/tokens.css`). Light is `:root, [data-theme="light"]`;
  `[data-theme="dark"]` on the root switches a screen and everything inside it. Never hard-code a hex in components.
- Core tokens used by components: `--canvas --surface --surface-2 --surface-3 --surface-4`, `--ink --ink-2 --ink-3 --ink-4 --ink-5`,
  `--line --line-soft --line-strong`, `--btn-bg --btn-fg` (gold `#D9A93F` / near-black), `--accent`,
  `--ok --ok-bg`, `--warn --warn-bg --warn-dot --warn-line`, `--danger --danger-bg --danger-dot`,
  `--blue --blue-bg`, `--lock --lock-bg` (purple = sealed), `--elev` (shadow), `--win-close/min/max`. Palette ramps
  (`--amber-*`, `--blue-*`, `--green-*`, `--orange-*`, `--purple-*`, `--red-*`, `--teal-*`, `--gray-*`, `--ink-a*`) used for tiles/avatars.
- Fonts (Google Fonts in mockups; bundle locally in the app — no network fonts):
  - **Manrope** 400/500/600/700 — body, all UI. Root: `font-family: Manrope, system-ui, sans-serif; font-size: 14px`.
  - **Syne** 600/800 — headings: global `h1{font-family:Syne,Manrope,system-ui,sans-serif}` (BotsHome also `h2`); wordmark "rinne" Syne 800 16px, `letter-spacing:-0.02em`.
  - **JetBrains Mono** 400/500 — paths, branch names, session names, code, traces, diffs: `'JetBrains Mono', ui-monospace, monospace`, usually 12px `--ink-3`.
- Numbers: `[data-theme]{font-variant-numeric:tabular-nums}`.
- Colour meaning (rule C5): purple = sealed; green = kept/held/done; red = reverted/leaked/error; orange/gold = waiting for you.

## 2. Global rules (from Decisions board, apply to every screen)

- C1 one word per thing; use only: Loop, Case, Label, Score code, Scorer, Worker, Tuner, Round, Holdout, Session,
  Vault, Approval gate, Journal, Workflow, Bot. No synonyms.
- C2 scores 0–1, two decimals; a change always has a sign (`+0.03`, `−0.01`, true minus sign) and its likely range next to it.
- C3 where a score first appears, say what it is counted over (e.g. "120 of 120 runs", "same 40 cases × 3 runs").
- C4 one main (gold-filled) button per screen; everything else outlined/ghost. When a screen gains a stronger primary
  (e.g. Sessions → Git tab), demote the other to outlined.
- C6 plain words on screens: "own copy", not "worktree".
- Unscored runs are shown as "unscored", never 0 (A18).
- Only the user approves (never a bot/peer).

## 3. Shared components

### 3.1 Base CSS (exact values from mockups)

```css
/* interaction */
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button,a{transition:background-color .12s ease,border-color .12s ease,filter .12s ease}
button:not(:disabled):hover,a[href]:hover{filter:brightness(0.96)}
[data-theme="dark"] button:not(:disabled):hover,[data-theme="dark"] a[href]:hover{filter:brightness(1.12)}
button:disabled,[aria-disabled="true"]{opacity:.5;cursor:not-allowed}
@keyframes rinne-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.live-dot{animation:rinne-pulse 1.6s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.live-dot{animation:none}}

/* layout */
.app-root{width:100%;min-height:1000px;display:flex;flex-wrap:wrap;background:var(--canvas);color:var(--ink);
  font-family:Manrope,system-ui,sans-serif;font-size:14px}
.main{min-width:0;display:flex;flex-direction:column;gap:24px;padding:32px;box-sizing:border-box}   /* list/detail pages */
.main--centered{min-width:0;display:flex;justify-content:center;padding:48px 32px}                  /* single-task pages */

/* type */
h1{font-size:28px;font-weight:600;letter-spacing:-0.02em;margin:0}          /* hero (Welcome step 0): 40px, line-height 1.1 */
h2{font-size:16px;font-weight:600;margin:0}                                 /* section; card title adds letter-spacing:-0.01em */
.eyebrow{font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:var(--ink-3)}
.mono{font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--ink-3)}

/* card */
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--elev)}
.card--pad{padding:24px;display:flex;flex-direction:column;gap:16px}        /* list cards: overflow:hidden, rows split by 1px var(--line) */
.card--attn{border-color:var(--orange-8)}                                   /* card that needs you */

/* buttons — all pills */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:0 16px;
  border-radius:999px;font-size:14px;font-weight:600;cursor:pointer}
.btn--primary{border:0;background:var(--btn-bg);color:var(--btn-fg)}       /* ONE per screen */
.btn--secondary{border:1px solid var(--line-strong);background:transparent;color:var(--ink)}
.btn--ghost{border:0;background:transparent;color:var(--ink-2)}
.btn--sm{min-height:32px;padding:0 12px;font-size:13px}                     /* secondary in rows */
.btn--icon{width:32px;height:32px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--ink-2)}

/* chips */
.chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600}
.chip--neutral{background:var(--surface-3);color:var(--ink-2)}
.chip--ok{background:var(--ok-bg);color:var(--ok)}
.chip--warn{background:var(--warn-bg);color:var(--warn)}
.chip--danger{background:var(--danger-bg);color:var(--danger)}
.chip--blue{background:var(--blue-1);color:var(--blue)}
.chip--mono{font-family:'JetBrains Mono',monospace;font-weight:500}
.pill-link{min-height:32px;padding:0 12px;border-radius:999px;font-weight:600}  /* Attention items: warn-bg/warn or danger-bg/danger + 8px dot */

/* inputs */
.input{min-height:40px;padding:0 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--surface);
  color:var(--ink);font:inherit;font-size:14px}
.textarea{/* .input + */padding:8px 12px;line-height:1.5;resize:vertical}
input[type=checkbox],input[type=radio]{width:16px;height:16px;accent-color:var(--warn)}
kbd{padding:0 8px;border:1px solid var(--line);border-radius:6px;font:inherit;font-size:12px;color:var(--ink-3)}

/* segmented control (tabs in Runs/Rubric, Effort, priority pickers) */
.seg{background:var(--surface-3);border-radius:10px;padding:2px}
.seg>[aria-selected=true],.seg>[aria-checked=true]{background:var(--surface);box-shadow:var(--elev);color:var(--ink)}
.seg>*{min-height:32px;padding:0 12px;border-radius:6px;font-size:13px;font-weight:600;color:var(--ink-3)}

/* switch: track var(--btn-bg) on / var(--line-strong) off, knob left 16px on / 2px off */
/* selectable option card: border var(--ink) + bg var(--surface-3|--surface-2) when on, else var(--line) / var(--surface) */
/* status dot 8px circle: running = --accent + .live-dot; waiting = --warn-dot; done = --ok; idle = --line-strong; error = --danger-dot */
```

Approval-type CTA `cta` colours in lists: default `--ink-2`, error rows `--danger`.

### 3.2 TitleBar (`TitleBar.dc.html`, prop `title`, default "Home")

- 40px, grid `1fr auto 1fr`, padding `0 16px`, bg `--surface-2`, bottom border `--line`.
- Left: three 12px traffic-light dots `--win-close/--win-min/--win-max`, gap 8 (in Tauri: use native overlay title bar; keep spacing).
- Centre: `{title}` 13px/600 `--ink-2`. Titles per screen listed below.
- Right: search button 220×28, radius 6, border `--line`, bg `--surface`, magnifier icon + "Search" + `<kbd>⌘K</kbd>`; aria-label "Search, Command K". (Search target not designed.)

### 3.3 Rail (`Rail.dc.html`)

Props: `theme` (light|dark), `onTheme`, `active` (home|inbox|workflows|bots|sessions|harness|connections), `bot` (none|test-fixer|triage-bot|docs-checker), `nobots`.
232px wide, full height, bg `--surface-2`, right border `--line`, padding `24px 12px`, column gap 24.

1. Wordmark "rinne" (Syne 800 16px) → Home.
2. Main nav (gap 2). Item: min-height 32, padding `0 12px`, radius 10, gap 12, 500 weight, 18px stroke icon (1.75).
   Active item: fg `--ink`, bg `--surface`, shadow `var(--elev), 0 0 0 1px var(--line)`, `aria-current="page"`; else fg `--ink-2`, transparent.
   | Order | Label | Icon | Target | Badge |
   |---|---|---|---|---|
   | 1 | Home | house (roof + box) | Home | — |
   | 2 | Inbox | tray | Inbox | count pill right-aligned, `--warn-bg`/`--warn`, 12px/600, aria-label "{n} waiting" (sample "3") |
   | 3 | Bots | robot head (rounded rect, antenna, eyes) | Bots | — |
   | 4 | Sessions | terminal prompt `>_` | Sessions | — |
   | 5 | Harness | checklist (ticks + lines) | Harness · All workflows | — |
   | 6 | Connections | plug | Connections | — |
   Note: there is no "Workflows" top item; `active="workflows"` highlights the workflow row in group 4.
3. Group "BOTS" (eyebrow). One row per bot: 18px slot with 8px dot (running = `--accent` pulsing; waiting = `--warn-dot`),
   name 13px/500 ellipsis, then either a warn chip (waiting: count, e.g. "1") or a 12px `--ink-3` label (running: elapsed "4m" or "Running").
   `title`/aria = "Running" | "Waiting for you". Hidden rows when `nobots`. Last row: "+" icon "New bot" (fg `--ink-3`) → New bot.
   Data: `bots/*/bot.md` (name) + live status from the bot's hc terminal (`status`/`turn` events) + pending gate items for that session.
4. Group "WORKFLOWS". One row per workflow (dot `--warn-dot` when a draft/approval waits), e.g. "Issue triage" → Review screen.
   Last row "+" "New workflow" → Save as workflow. Data: `workflows/*/workflow.md`.
5. Footer (margin-top auto, top border `--line`, padding `16px 4px 0 12px`): 32px avatar circle `--surface-3` "Y",
   "You" 13px/600 + status line 12px (`--warn` "GitHub needs sign-in" when any connection is expired; from §6 integrations),
   theme toggle `.btn--icon` (moon in light / sun in dark), aria-label "Switch to dark mode" | "Switch to light mode".

### 3.4 Attention footer — "Needs you" (`Attention.dc.html`)

Props: `release` (review|approve|none, default review), `error` (bool).
`<footer aria-label="Needs you">` min-height 52, padding `8px 24px`, top border `--line`, bg `--surface`, wraps, gap 8. Order:
1. Eyebrow link "Needs you" → Inbox.
2. if `error`: danger pill (alert-circle icon, stroke `--danger-dot`) "GitHub sign-in expired · Reconnect" → Connections.
3. if `release≠none`: warn pill with dot → `release=review`: "Issue triage · draft ready" → Review; `release=approve`: "Triage bot · approve comment on #452" → Approval.
4. warn pill: `<mono>docs-fix</mono>` " is waiting on you" → Sessions.
5. right-aligned plain link, green check: "1 finished · 2 running" → Sessions.
Data: pending gate items + sessions in `needs` state (registry) + integration errors + hc `finished`/`status` counts. Show only non-empty items.

### 3.5 Stepper — workflow run steps (`Stepper.dc.html`)

Prop `at` 0–4 (default 2). `<ol aria-label="Workflow steps">`, 13px. Labels (from the issue-triage workflow; in the app they come from `workflow.md` steps):
"Read issue" · "Draft labels" · "Your review" · "Post to GitHub".
Each step: 24px circle (1.5px ring) + label; connector line 1.5px flex-1 between steps.
- done (`i<at`): ring+fill `--btn-bg`, check icon `--btn-fg`, label `--ink` 500, line after `--btn-bg`.
- current (`i==at`): ring `--warn-dot`, fill `--warn-bg`, number `--warn`, label `--ink` 600, `aria-current="step"`.
- todo: ring `--line-strong`, fill `--surface`, number/label `--ink-4`, line `--line`.

### 3.6 HSteps — harness step bar (`HSteps.dc.html`)

Prop `at` 1–7. `<nav aria-label="Harness steps">`, card-like bar (radius 14, border `--line`, bg `--surface`, padding `8px 12px`, no wrap, x-scroll).
Leading 12px/600 `--ink-3` workflow name ("Issue triage"). Then pills separated by "›" (`--line-strong`):
1 "Labels" → Set up · 2 "Baseline" · 3 "Scores" · 4 "Proposal" · 5 "Keep or revert" · 6 "Rounds" · 7 "Final check".
Pill: min-height 32, padding `0 12px`, radius 999, with an 18px number dot.
- current: bg `--surface-3`, fg `--ink` 600, dot `--btn-bg`/`--btn-fg` (neutral wash so the page primary stays the only gold fill).
- done: fg `--ink-2`, dot `--ok-bg`/`--ok`. todo: fg `--ink-3`, dot `--surface-3`/`--ink-3`.

### 3.7 Other shared bits

- Onboarding stepper (Welcome): 4 steps "Your AI" · "Tools" · "Example" · "Done"; current dot `--btn-bg`, done dot `--ok-bg` + check, todo outlined `--line-strong`.
- Logo tile: 32px slot `data-logo="claude-code|codex|github"`; Claude uses the bundled Claude Code logo image; others show an initial on `--surface-3` ("X" Codex, "G" GitHub, "+" MCP).
- App icon (`AppIcon.dc.html`, props `tile` dark|ivory, `theme`): Dock badge = Inbox waiting count ("badge = 3 waiting in your Inbox"), dot = open. Sizes 64/32/16; "Below 32 the eight spokes merge; a simpler mark may be needed there." (Icon already landed in M1.)

---

## 4. Screens by milestone

Format: **file · rail item · TitleBar title · props**, then Layout / Data / Actions / Copy / States.
Dark boards (`Dark*.dc.html`) are wrappers setting `theme="dark"` on the same board; no layout differences found → M7 only needs the token switch.
Wrappers not present locally (only listed in `canvas.json`): their props below are inferred from the board titles and marked *(inferred)*.

### M2 — Loop / Harness

#### H0 Harness · All workflows
`HarnessMap.dc.html` · Harness · "Harness" · props: theme. 1440×1340.
- Layout: header → "How a round works" strip → Workflows card (search, filter pills, table grouped by repo, count) → Shared tuner card (patterns, latest rounds) → footnote → Attention(release=none).
- Data:
  - Rows: one per `workflows/<name>/`: name + job from `workflow.md`; Cases "{n} training · {m} holdout" (case counts from the vault index — counts only, not contents); Score = last kept round mean from `runs/<round>/scores.json` + trend "{+x} since baseline"; Last round "R5 kept · today" from `tuner/journal.md`; Status derived: `ready` | `baseline` (loop runner busy on baseline) | `needs` (no labels in `vault/<name>/`).
  - Group header = repository (`{repo} · {count}`).
  - Latest rounds: last 4 journal entries across workflows (`{wf} · R{n}`, change, verdict "Kept +0.03" green / "Reverted" red).
  - Patterns: cross-workflow tuner suggestions — **no backend source in tech-spec** (see conflicts).
- Actions: search filters rows; filter pills (aria-pressed) "All 2" · "Ready for holdout check 1" · "Baseline running 1" · "Needs labels 0"; row name → Rounds (H6) for that workflow; "Set up" (only status `needs`) → H1; pattern button "Test in PR type" → becomes disabled "Queued for PR type", tag changes to "PR type · queued after baseline", row Last round becomes "Baseline running · 1 change queued"; "Remind me later" (ghost) no-op; "Show all workflows" resets filter.
- Copy: h1 "All workflows"; sub "Each workflow scores against its own labels. One tuner improves them all."; strip "How a round works": "Worker runs" → "Scored in the vault" → "Score and failed checks" → "Shared tuner" → "One change to one worker"; search placeholder "Search workflows"; "Grouped by repository"; columns "Workflow · Cases · Score · Last round · Status"; status chips "Ready for holdout check" (ok) / "Baseline running" (warn) / "Needs labels" (warn); footer "{shown} of {total} workflows"; empty "No workflows match" / "Nothing has this status right now." / button "Show all workflows"; card h2 "Shared tuner" + "Sees scores and failed checks, never labels. Keeps a change only if the likely range of its gain stays above zero."; "Patterns across workflows"; "Latest rounds"; footnote "Score code is never shared, and each holdout stays sealed until its final check."; no-score cell "—".

#### H1 Set up labels + holdout
`HSetup.dc.html` · Harness · "Harness · Issue triage" · HSteps at=1.
- Layout: HSteps → header (h1, sub, primary link) → Labels card: label-kind chips + "From the example" + "Edit labels" link, 4 case-set tiles, selected set's case list with priority segmented control → Keep rule card → vault note → Attention(none).
- Data: case sets from the vault (training split by ranges, holdout = newest N by date, §7 step 1): name, `Cases a–b · #x–#y`, progress "{k} of {n} checked" / "20 of 20 labelled · sealed", progress bar %. Case rows: issue `#n title` + current label summary ("bug · duplicate of #296") + priority P0–P3. Requires the app to decrypt labels for editing (see conflicts).
- Actions: tile click selects set (border `--ink`); priority radios per case (correct a label); "Edit labels" → H6c; primary "Run baseline" → H2 (starts loop runner baseline: training × N runs, no tuner).
- Copy: h1 "Show it what good looks like"; sub "Past issues with the right answers. 40 for training, the 20 newest sealed until the end."; primary "Run baseline"; "Labels"; chips "Labels" "Priority P0–P3" "Duplicate of" "Repo label list"; "From the example"; "Edit labels"; tile tags "Training" (neutral) / "Holdout" (warn); "{set}" + "Correct anything you disagree with"; "Keep rule"; "Same cases, side by side" "Likely range of the gain above zero"; "Fixed before the test. The final check uses it too."; note "Labels, holdout cases and score code stay sealed in ~/Rinne/vault/issue-triage/. The worker never sees them."
- States: selected set (default "Training B").

#### H2 Baseline run
`HBaseline.dc.html` · Harness · "Harness · Issue triage" · HSteps at=2.
- Layout: HSteps → header (h1, sub, progress line, primary link) → Runs table card (Case, Run 1–3, Mean; last row "All 40 cases" on `--surface-2`) → Trace card (mono) → note → Attention(none).
- Data: `runs/baseline/scores.json` (per case × run score); cell states `Running…` (warn + dot), `Queued` (`--ink-3`), or score; progress "{done} of {total} runs done · score {mean}" from loop runner events. Trace: `runs/<round>/<case>.<n>.jsonl` (stream-json) rendered as `●` lines + final "score {s} · failed: {checks}".
- Actions: primary link "See the scores" → H3 (enabled when done).
- Copy: h1 "Baseline: how good is it today?"; sub "Each of the 40 training cases, run 3 times with no changes."; "120 of 120 runs done · score 0.61"; "See the scores"; columns "Case Run 1 Run 2 Run 3 Mean"; "Trace · case #236, run 2"; sample trace lines e.g. `labels: bug, cache ← “cache” is not in the repo’s label list`, `● score 0.50 · failed: labels, no invented labels`; note "Runs use a frozen copy of the repo. Nothing is written to GitHub."

#### H3 Scores: every run, how it was scored
`Runs.dc.html` · Harness · "Harness · Issue triage" · HSteps at=3. 1340 tall.
- Layout: HSteps → header (breadcrumb "Issue triage · Runs" → H6, h1, sub, segmented "Scored runs | Label new cases") → mode body → Attention(none).
- Mode "Scored runs": left list card ("Runs" + "120 per setup", "All rounds" dropdown, rows) + right breakdown card.
  - Row: "{round} · {issue} · run {n}", score (≥0.80 `--ok`, ≥0.70 `--ink`, else `--danger`), summary ("all 4 checks passed" | "failed: priority, …"), verdict ("R5 kept · round mean 0.73"; reverted in `--danger`).
  - Breakdown: "{round} · case {issue} · run {n} of 3 · {when}", "Score {s}", link "Open answer", toggle "Show trace"/"Hide trace" (reveals trace path), formula line `0.4 × labels {0|1} + 0.3 × priority … + 0.1 × no invented labels {0|1} = {score}`, table Check / You said / Run did / Result (Passed ok / Failed danger) / Points (+0.4 or 0), tfoot "Total {s} of 1.00"; callout "Disagree with a result?" "Change your label and every score is recalculated." + button "Edit labels for {issue}".
  - Data: `runs/<round>/scores.json` (score, failed check names), the case's label (vault, via scorer) and the run's output, trace `runs/<round>/<case>.<n>.jsonl`.
- Mode "Label new cases": "Label 6 new cases" / "Pick a priority and main label for each issue."; "{k} of 6 labelled" + progressbar; per issue: title, blurb, priority seg P0–P3, Label select (bug, feature, docs, question, performance, needs-repro); note "These 6 join the training cases next round. Saved to ~/Rinne/vault/issue-triage/"; `⌘S`; primary "Save and rescore" → back to Scored. Data: new unlabelled issues from the frozen repo cache; writes vault labels.
- Copy: h1 "Every run and its score"; sub "Each run checked against your labels."; "Check by check" + "The tuner sees only the score and failed check names".

#### H4 Tuner proposes one change
`HProposal.dc.html` · Harness · "Harness · Issue triage" · HSteps at=4.
- Layout: HSteps → header (h1, sub, "Veto" secondary, primary link) → "What it looked at" card → "The change" diff card → "Walls check" card → Attention(none).
- Data: tuner output for round N: score in, most-failed checks (from report), journal read note; diff of `worker/` (file name + unified lines; `+` green), "Reason", "Prediction" from `tuner/journal.md` entry; walls results from the code check (§7 walls 1–4).
- Actions: "Veto" toggles → "Vetoed · undo"; while vetoed the primary is `aria-disabled`. Primary "Test old vs new" → H5 (runs step 7). Veto = revert without testing (not in tech-spec).
- Copy: h1 "The tuner proposes one change"; sub "Round 5 · from 0.70 · the score decides, but you can veto"; "What it looked at"; "Score 0.70. Most failed checks: **priority**. A few: duplicate."; "It never sees a label, only which checks failed."; "Read tuner/journal.md, so it skips reverted rounds 2 and 4."; "The change" + `worker/memory.md`; "Reason" "No worked examples to copy for priority."; "Prediction" "Fewer priority failures. Other checks unchanged."; "Walls check": "One file in worker/", "Vault untouched", "Kept rules intact", "Examples are past issues, not training cases" (each with check icon; failing wall = red, round reverted).

#### H5 Keep or revert
`HDecision.dc.html` · Harness · "Harness · Issue triage" · HSteps at=5 · prop `kept` (bool, default true).
- Layout: HSteps → header (h1, sub = round + change in quotes, link "See all rounds" → H6) → result card (Before / After / Change + range note + verdict chip; border `--green-4` kept / `--red-2` reverted) → "Per check" bars (before vs after, after bar `--btn-bg` or `--danger-dot`) → "Prediction check" card → Attention(none).
- Data: old vs new means over same cases × N (from `runs/<round>/scores.json` for both setups), likely range (from per-case gains), per-check pass rates, journal verdict; footer from git commit/revert of `worker/`.
- Copy (kept / reverted):
  - h1 "Kept: the score went up" / "Reverted: the gain may be zero"
  - "Before" 0.70, "After" 0.73 / 0.71, "Change" +0.03 / +0.01
  - "Likely range +0.01 to +0.05, above zero" / "Likely range −0.02 to +0.04, crosses zero"
  - "Per check" + "Pass rate · same 40 cases × 3 runs"; per-row note "+0.10" / "no change" / "−0.01"; rows "Labels" "Priority" "Duplicate" "No invented"
  - Prediction: "Predicted fewer priority failures. Priority went 0.48 → 0.58; other checks held. Prediction held." / "Predicted the right priority on data-loss issues. Priority went 0.48 → 0.52, but duplicate slipped 0.68 → 0.67."
  - Footer: "Committed to worker/memory.md. The next round starts from 0.73." / "Reverted to the round 3 setup. The tuner won’t retry this idea."

#### H6 Rounds, rules and labels (5 tabs)
`Rubric.dc.html` · Harness · "Harness · Issue triage" · HSteps at=6 · prop `tab` rounds|rules|labels|loop|walls. 1340 tall.
Wrappers: 6a Rounds = `Rubric` (tab=rounds) · 6b `RubricRules` tab=rules *(inferred)* · 6c `RubricLabels` tab=labels · 6d `RubricSettings` tab=loop *(inferred)* · 6e `RubricWalls` tab=walls *(inferred)*.
- Header: h1 "Rounds, rules and labels"; stage text + primary button (loop stage machine):
  - round: "Score 0.73 after 5 rounds, up from 0.61." / "Run a round" (starts one loop round §7 steps 2–8)
  - final: "The final check opens the holdout, the 20 newest issues, once. It can’t be undone." / "Open the holdout" (→ H7 behaviour)
  - done: "Holdout: 0.60 → 0.71, likely range +0.03 to +0.19. The holdout is now used up." / "Start over"
- Workflow picker button "{name} {score}" → listbox: search "Search workflows", groups "Recent", "Needs attention" (score "—" when no labels). Tabs (segmented): "Rounds" · "Failures & rules" · "Labels" · "Score settings" · "Walls & proposals"; link "All workflows" → H0.
- **Rounds**: chart "Score by round" + "Mean of {N} runs on each of 40 training cases", links "Decisions", "Every run" → H3; bars (base `--ink-4`, kept `--btn-bg`, reverted `--line-strong`) with legend "Kept" "Reverted" "Baseline"; aria-label lists all scores. Journal card "Journal" "One change per round" `tuner/journal.md`: per entry name, change, "Predicted: {p}", file + likely range, verdict chip, "{before} → {after} · {±delta}". Base entry: "Starting setup, saved from a finished chat". Data: `tuner/journal.md`, `runs/*/scores.json`.
- **Failures & rules**: "Failures you approved" + path label `tuner/failures.md` — list `F1 …`; "Worker rules" + "Each traces to a failure (F) or a round (R)" + `worker/`: rule text, tag chip `(F1)` warn / `(R3)` neutral, by "you" | "tuner · kept"; form "New rule" placeholder "About a kind of issue, not one issue", button "Add rule" → "Added as F4" (disabled). Data: `workflows/<name>/failures.md`, tagged rules in `worker/CLAUDE.md`/`memory.md`.
- **Labels**: "Your labels" "Labels, priority P0–P3 and duplicate. Encrypted in the vault; the agents never see them."; link "Label issues" (→ H3 label mode); table Issues / Cases / Labelled by / Used for ("Training" neutral, "Holdout · sealed" warn, "Live run" ok); note "The holdout, the 20 newest labelled issues, stays sealed until the final check." Data: vault index (ranges + counts only).
- **Score settings**: h2 "Score"; "How your labels become one number per case"; formula `case score = {wl} × labels + {wp} × priority + {wd} × duplicate + {wn} × no_invented_labels`; check definitions ("**Labels** match yours", "**Priority** P0–P3 matches yours", "**Duplicate** same duplicate as yours, or none", "**No invented labels** only labels from the repo’s list"); steppers −/+ for Labels, Priority, Duplicate, No invented labels (step 0.1, 0–1) and "Runs per case" (1–5, default 3); "The four weights add up to 1.0. A case’s score is the mean of its runs."; "Keep rule" "Old and new run side by side on the same cases. A change stays only if the likely range of its gain is above zero." "The rule is fixed before each test, and the old setup is re-measured every round." Data: weights live in `vault/<name>/score.py`; N in workflow config.
- **Walls & proposals**: h2 "Walls" "A script checks every change. Crossing a wall discards it." list: "Labels, holdout and score code stay in an encrypted vault" · "The worker sees none of it; the tuner sees scores and failed checks" · "The worker folder is read-only during runs" · "Runs use a frozen copy of the repo and reach only the model provider" · "New permissions are proposed, never granted". h2 "Waiting for you" count chip; proposal "**Add closed pull requests to the frozen copy**" "Duplicates still fail often; some fixes are only explained in a pull request. From R3."; buttons "Allow" → "Allowed for next round" / "Decline" → "Declined" (both disable after choice); "Past proposals" list (R#, text, verdict chip). Data: `tuner/proposals.md`.

#### H7 Final check & go live
`HFinal.dc.html` · Harness · "Harness · Issue triage" · HSteps at=7.
- Before: eyebrow "One-time check"; h1 "Test on the holdout"; "20 newest issues, sealed in the vault. Neither agent has seen them."; primary "Run the final check" → "Running…" (aria-disabled); stats "Training score 0.73", "5 rounds · 3 kept · 2 reverted", "20 holdout issues"; warning (lock icon) "Opens once and can’t be undone."
- After: h1 "The changes hold up"; "Go live with v2, or keep v1. You can roll back any time."; secondary "Back"; primary link "Use v2 for new issues" → Running; result card "Holdout, before 0.60" "Holdout, after 0.71" "Passes the keep rule" "Gain +0.11 · likely range +0.03 to +0.19 · training 0.61 → 0.73. The holdout is now used up."; Go-live card "**Go live**" "Comments and labels still wait for your approval." rows "Version" "v2 · rounds 1, 3 and 5" / "Keep learning" "Your Looks good / Not right reviews become new labels" / "Roll back" "To v1, the baseline, any time".
- Data: §7 step 9 (holdout once, old vs new); versions = `worker/` git tags (baseline = v1). Holdout-used flag must persist (vault or workflow state). A failing holdout state is not designed.

### M3 — Gate / Inbox / Approval

#### I1 Inbox
`Inbox.dc.html` · Inbox · "Inbox" · prop `empty` (bool).
- Layout: header (h1 + subtitle) → one card per group (`<h2>{name} · {count}` + note, rows) → no Attention footer.
- Row: dot (colour) + title + sub + CTA text + chevron; whole row is a link.
- Groups (order fixed):
  | Group | Note | Sample row (title / sub / CTA → target) | Dot | Source |
  |---|---|---|---|---|
  | Approvals | "Nothing leaves the app until you approve" | "Post a comment on issue #452" / "Triage bot · issue #452" / "Review" → Approval | `--warn-dot` | gate server pending calls (§5) |
  | Conflicts | "Two sessions want the same file" | "upload-bug is waiting on a file" / "docs-fix is editing src/config/defaults.ts" / "Decide" → Sessions | `--warn-dot` | registry taken files, merge-back rebase conflicts, session threads past 5 messages (§4) |
  | Errors | (none) | "GitHub sign-in expired" / "Issue triage can’t read or post until you reconnect" / "Reconnect" (danger) → Connections | `--danger-dot` | integrations auth errors / usage limit (§6: "Sign in again" / "Usage limit") |
  | Finished | "Clears after a day" | "PR type finished" / "12 merged pull requests sorted · example/lantern" / "Open" → result | `--ok` | hc `finished` events, loop runner completion |
- Copy: h1 "Inbox"; subtitle "{n} need you · {m} finished" (n excludes Finished); empty: "You’re all caught up" / "Approvals, conflicts and errors show up here." / link "Back to Home"; empty subtitle "Nothing needs you right now."
- Rail badge = n.

#### I2 Approve outside writes
`Approval.dc.html` · Inbox (active) · "Approve comment" · props: theme.
- Layout: centered; header (breadcrumb link "Issue triage · Issue #452" → Review, Stepper at=3, h1, sub) → one card per pending write → action row → hint → Attention(none).
- Card: type chip ("Comment" warn / "Labels" neutral), "Skip"/"Add back" toggle (skipped card: bg `--surface-2`, border `--surface-4`, opacity .45), h2 title, description (comment body quoted verbatim).
- Data: gate items for this session: tool name + args from the PreToolUse payload (MCP GitHub write: target repo, issue, body, labels); "as you" = the GitHub identity of the token.
- Actions: primary "Approve" + `⌘↵` (disabled when all skipped) → allow each non-skipped call (skipped = deny); "Edit" → editor (returns "denied, use this instead: <edited call>", A6); "Deny" (ghost) → deny with reason. After approve → done state.
- Copy: h1 "Post a comment on issue #452?"; sub "Posts to example/lantern as you, with 2 labels."; card 1 "Post a comment on issue #452" / "“Thanks for the report. Which browser and OS are you on? A log from the failed upload would help us reproduce it. Marked as bug and needs-repro for now.”"; card 2 "Add labels bug, needs-repro" / "Both labels already exist in example/lantern. Nothing else on the issue changes."; hint "Waits in your Inbox until you decide." / "Nothing selected to post."
- Done state: h1 "Comment posted on issue #452" | "Labels added on GitHub" (comment skipped) | "Nothing was posted"; "Issue #452 is triaged. How did it go?"; "Open on GitHub" (external); toggle "Went well" → "Saved as “Looks good”"; link "Could be better" → Rounds (H6).

### M4 — Sessions / Parallel

#### S1–S4 Sessions (one screen, 4 tabs)
`Parallel.dc.html` · Sessions · "Sessions · {project}" · prop `tab` overview|open|files|git.
Wrappers: S1 `Parallel` (overview) · S2 `SessionsOpen` tab=open · S3 `SessionsFiles` tab=files *(inferred; starts with Projects panel collapsed)* · S4 `SessionsGit` tab=git *(inferred)*.
- Layout: Rail → Projects panel (280px, collapsible to 56px; collapsed when tab=files) → main: project header + tabs → tab body → Attention(none). Modal "New session" over all.
- Projects panel: collapse button ("Hide projects"/"Show projects"); search "Search projects"; "New project" (disabled, title "Coming soon"); eyebrow "Active"; rows: initials tile (palette colour), name, meta "{n} tracks · {n} sessions · {ago}", live count badge (warn when any session needs you). Data: `workspaces/*/registry.json`.
- Header: tile, h1 `{name}`, chip "Active", mono `{repo} · main`; primary "New session" `⌘N` (secondary on Git tab); tabs "Overview" · "Open sessions" · "Files" · "Git" (underline `--ink` on selected).
- **Overview**: eyebrow "Tracks" + "New track" (disabled, "Coming soon"). Per track card: label, sub (path scope, e.g. `src/upload/`, or "sessions not in a track"), "+ Session" button, rows (name mono, meta "{ago} · {n} msgs", agent "Claude Code", state chip: "Working" neutral / "Needs you" warn / "Waiting" neutral / "Done" ok); empty "No sessions yet". Row click → Open sessions. Data: registry (name, CLI, status, working on) + hc `status`/`turn` events; msgs from transcript/trace line count.
- **Open sessions**: banner "Changed elsewhere" with `src/upload/chunk.ts · upload-bug`, `docs/config.md · docs-fix`; ready banner "triage-1 is ready to merge" + "Review" → Git. 2 panes side by side (3 when Projects collapsed): title, track, state chip, mono `{agent} · ~/Rinne/workspaces/{slug}/sessions/{name}/copy/` (truncated, full in title), terminal body (xterm via `terminal.attach`), blocked alert, message input.
  - Blocked alert (role=alert): "**Needs you.** Next step edits src/config/defaults.ts, which upload-bug is still editing." buttons "Wait for it" (state → "Waiting") / "Hand to upload-bug" (state → "Handed off").
  - Input label "Message {name}", placeholder "Message {name} or @mention a session" (`terminal.send`; @mention → `message_session` into peer `inbox.jsonl`).
  - Brief shown at top of terminal comes from the SessionStart hook (§4).
- **Files**: tree nav (repo + "main"), indent 8+16·depth; changed files get badge "taken" (neutral, one session) / "{n} sessions" (warn) / "ready" (ok, merged-ready). Preview: path, who chips ("Changed by {s}"), compare toggle "{changes|file}" vs "main", diff lines (`+` `--green-1`, `-` `--danger-bg`, numbered, mono). Overlap alert: "**Both sessions changed the upload limit.** Whoever merges second is replayed on main first." + "Ask them to coordinate" → status "Sent to both sessions". Unchanged file: "No session has changed this file." Data: file watcher + `git status --porcelain` per copy (§4), `git diff main` in each copy.
- **Git**: h2 "Session branches" "Each session works on its own branch. Merging replays it on top of main."; table Session / Branch (`rinne/{name}`) / Ahead / Files / Status / Action. Status chip: "Ready · no overlaps" (ok), "Working · overlaps docs-fix" (warn), "Needs you", "Waiting for upload-bug", "Main moved · update first", "Replayed on main" (ok), "In main" (ok). Actions: primary "Review & merge" (rebase onto main then fast-forward, §4) → row "In main", other branch gets "Main moved · update first" + "Update from main" (rebase) → "Replayed on main"; after merge "Save as workflow" link → Save as workflow. h2 "Recent on main" + secondary "Open pull request" → "Waiting for your approval" (check icon; a gated `git push`/PR). Commits table: sha (mono), message, by ("you" | "you · via Rinne" | "contributor"), when. Data: `git rev-list --count main..rinne/<name>`, `git diff --name-only`, `git log main`.
- **New session dialog**: h2 "New session in {project}", close; "Track" select; "Agent" select "Claude Code" / "Codex · planned" (disabled); "What should it work on?" placeholder "Fix #451: crash when the cache folder is missing"; peers line "Sees {n} other sessions:" `{a · b}` (or "No other active sessions"); "Can message them by name. Threads past 5 replies go to your Inbox."; "Cancel" / primary "Start session" `⌘↵` → worktree + `terminal.run`, opens Open sessions with a new pane (state "Ready", brief text).

### M5 — Bots / Chat

#### B1–B7 Bots (one screen)
`BotsHome.dc.html` · Bots (+ bot row active in Rail) · "Bots · {name}" / "Bots · {name} · Settings" / "Bots" · props `bot` triage-bot|test-fixer|docs-checker, `state` running|waiting|talking|done|error (drives Test fixer), `view` chat|settings, `empty`, `theme`.
Wrappers: B1 BotsHome (triage-bot, waiting approval) · B2 `BotChat` bot=test-fixer state={state} default running · B3 `BotChatWaiting` state=waiting · B4 `BotChatTalking` state=talking · B5 `BotChatDone` state=done · B6 `BotSettings` view=settings · B7 `BotsEmpty` empty=true *(B3–B7 inferred)*.
- Layout: Rail → bot list column → selected bot panel (header + thread + composer, or settings form).
- **List column**: search "Search bots" + filter icon ("Filter"); "+" link "New bot" → NewBot; tabs "All" / "Waiting {n}"; "Pinned" section (tab All only); collapsible groups ("Repo work", "Triage") with count; row: avatar initials on colour, name, role, time, preview (warn colour when waiting), status dot ring. Empty filter: "Nothing is waiting for you."
- **Header**: avatar, "{name}· {role}", "New thread" icon, status chip ("Running" neutral + pulsing `--accent` dot, "Waiting for you" warn, "Done" ok, "Idle", "Stopped" danger; "Paused" when paused); chat view only: "Open session" → Sessions; live: "Pause"/"Resume", "Stop"; ended: "Restart"; model button (Claude logo) "Claude Code · Sonnet"; pin toggle ("Pin"/"Unpin", warn when pinned); settings gear ("Bot settings", pressed in settings).
- **Thread items** (top-down, 24px gap, 8px between consecutive bot/progress lines):
  - day divider (separator) e.g. "Yesterday 14:17", "Today 09:00";
  - event (collapsible): icon ok/live/bad/info + "{lead}{text}· {time}", expands to timestamped step list with dots. Leads: "Completed run ·", "Started by you ·", "Running ·", "You approved ·", "Finished ·", "Stopped ·";
  - user bubble; progress line (muted, e.g. "Making its own copy of example/lantern…");
  - bot message: **lead** + text, optional bullets (**#452** text), file chips (type badge MD/TS/LOG + name → Files tab), external link (e.g. "example/lantern #463");
  - approval card: eyebrow "Waiting for you", title, subject (mono), quoted desc; primary "Approve" `⌘↵`, "Edit", "Deny" → same gate semantics as I2.
- **Composer**: attach ("Attach a file"), input placeholder "Message {name}", `⌘↵`, send icon (primary gold unless an approval card is showing → neutral).
- Data: `bots/<name>/bot.md` (name, job/prompt, CLI + model, tools) + `memory.md`; status from the bot's hc terminal; thread from the session's `trace.jsonl` (PostToolUse/Stop) + user prompts + gate items; file chips from changed files in the bot's copy; PR link from the gated push/PR tool result.
- Sample copy per state (Test fixer): running preview "Running the 3 tests again…" / event "Running · 2 of 3 tests"; waiting "Needs your OK to push", card "Push branch rinne/test-fixer and open a pull request" / "Fix upload offset past 2 GB and missing cache folder" / "Fixes two failing tests. 2 files changed. One flaky test is left for a person, with a note."; talking user "Skip the flaky test and open the PR" → "Watching checks on #463"; done "Opened pull request #463." + "Finished · 7m · 2 fixed, 1 left for you"; error "Stopped · The test run timed out" + "**I stopped.** The tests gave no reply for 10 minutes. Nothing was pushed. Restart me, or tell me what to try."
- **Settings view** (`view=settings`): avatar, h1 `{name}`, mono `~/Rinne/bots/{slug}`; fields "Name", "Role", "Avatar colour" (Blue/Gold/Green/Violet swatches), "Agent" ("Claude Code", "Codex (later)" disabled), "Model" (Sonnet/Opus/Haiku), "Prompt" textarea + "Changes apply from the next run."; "Memory" row: MD badge, mono `~/Rinne/bots/{slug}/memory.md`, note ("updated yesterday"), "Open"; "Tools it can use" checkboxes: "example/lantern" "Its own copy: read, edit, run tests" / "GitHub" "Push branches, open pull requests, comment" / "Shell" "Run commands inside its copy only"; switch "Ask me first" "Before anything leaves its copy: a push, a comment, a pull request."; primary "Save" → "Saved" `⌘S`; "Cancel"; danger zone "Stopping keeps its copy and memory. Deleting removes both." + "Stop bot" + "Delete bot". Writes `bot.md`.
- **Empty** (`empty`): h1 "No bots yet"; "A bot does one repeat job in its own copy of your repo, and asks before anything leaves it."; primary "Create your first bot" → NewBot. Rail Bots group hidden.

#### B8 Create a bot
`NewBot.dc.html` · (modal over Bots, no Rail) · "New bot" · prop `hasBots` (bool).
- Layout: centered dialog card: h1 + close (→ Bots) → optional templates → form → footer.
- Fields (order): "Start from (optional)" (only if `hasBots`): "Blank" "Start from scratch" / "Triage bot" "Copy its job and memory" / "Docs checker" "Copy its job and memory" (prefills name "… copy", role, memory, tools); "Name" placeholder "e.g. Triage bot"; "Colour" radios Gold/Grey/Red/Green/Stone; "What should it do?" placeholder "e.g. When I ask, read new issues on example/lantern and suggest labels and a priority." + hint "Brief it like a teammate. Saved as bot.md."; "Agent CLI" cards "Claude Code" / "Codex" + chip "Planned" (disabled); "Model" select "Claude Opus 5.5 · most capable" / "Claude Sonnet 5.5 · balanced" / "Claude Haiku 5.5 · fastest" / "Your Claude Code default"; "Effort" seg Low/Medium/High/Max with hint "Quick replies. Good for sorting." / "A good default for most bots." / "Thinks longer. For drafts and reviews." / "Slowest. For hard, rare jobs."; "It can use": "Its own copy of example/lantern" (checked), "GitHub", "Tool servers (MCP)", link "Add a tool server…" → Connections; "Memory (optional)" placeholder "e.g. Labels we use: bug, feature, docs, question, performance, needs-repro. P0 means data loss or a crash for everyone." + "Notes kept between runs in memory.md. You and the bot can edit them."; fieldset "Ask me first": "Before changing anything outside Rinne" "Recommended. Comments, labels, pull requests and pushes need your OK." (default) / "Only for actions I mark" "Set this per tool after creating the bot."
- Footer: mono "Saves to ~/Rinne/bots/{slug}/"; "Cancel"; primary "Create and start" `⌘↵` → writes `bot.md` + `memory.md`, starts session (§5 Bots), opens chat (B2).
- Validation: missing required field blocks save and names the field (ModBots).

### M6 — Save as workflow / run a workflow

#### W1 Save a session as a workflow
`SaveWorkflow.dc.html` · Workflows · "Sessions · triage-1" · props: theme.
- Layout: session header (mono "lantern · triage-1", title, "Claude Code" chip, "Done" chip, secondary "Save as workflow") → prompt → step summary lines (check icons) → user correction + agent reply → nudge card → saved toast → side sheet (dialog) → Attention(none).
- Data: session `trace.jsonl` (trace reader proposes steps, inputs, approval points), user corrections in the transcript become "Rules it learned from you".
- Copy: summary "Read issue **#451** · “Crash when the cache folder is missing”", "Picked labels **bug, needs-repro** and priority **P2** · no duplicate found", "Posted a comment on issue **#451** · you approved"; nudge "**Do this again for the next issue?**" "Next time, just give it the issue number." buttons "Not now" / "Save as workflow"; saved "**Saved “Issue triage”**" "This session is its first example." link "Open workflow".
- Sheet `aside role=dialog`: h2 "Save as workflow" + close; "Name" (value "Issue triage"); "What changes each run": was → input (`#451` → "Issue number", `example/lantern` → "Repository"); "Steps" + "Steps you approved pause for your review.": numbered steps "Read the issue" · "Look for duplicates" · "Pick labels" · "Pick a priority (P0–P3)" · "Post a comment on the issue", each with toggle "Automatic" ↔ "Review stop" (warn); default review stop on steps where the gate paused; "Rules it learned from you": "Crashes are P1, even with a workaround" + source `#451`; checkbox (checked) "Set up Harness" "Keep this session as its first scored example."; mono `~/Rinne/workflows/issue-triage/`; `⌘S`; primary "Save workflow" → writes `workflow.md`, `worker/`, closes sheet, shows saved state. Unclear steps are marked for the user to name (ModWorkflow).

#### W2 Run: working
`Running.dc.html` · Workflows · "Issue triage · Running" · prop `failed` (bool).
- Layout: centered: breadcrumb "Issue triage · Issue #452" → Stepper at=1 → status card → Attention(release=none, error=failed).
- Working: h1 "Triaging issue #452…"; "About a minute left. It’ll show up in Needs you when ready."; progressbar (60%); step list (done ✓ / current "Picking labels…" / todo): "Read issue #452, “Upload fails on files over 2 GB”", "Looked for duplicates · none found", "Picking labels…", "Pick a priority and draft a comment"; "Nothing written to GitHub yet."; link "Skip to result" → W3; "Stop" ↔ "Stopped" (aria-pressed; `terminal.interrupt`).
- Failed (role=alert): h1 "Paused: GitHub rate limit reached"; "Your draft is kept and nothing was written. Retries at 14:20."; primary "Continue without duplicate check"; link "Check GitHub connection" → Connections; `<details>` "Technical details": "GitHub search returned 403 (rate limit exceeded). Resets at 14:20. Retried twice."
- Data: a hand-run workflow = interactive session (§7 last line) started from `workflow.md` with one input; progress from session `trace.jsonl` mapped onto workflow steps; errors from tool results.

#### W3 Review the draft
`Main.dc.html` · Workflows · "Issue triage · Review" · props: theme.
- Layout: breadcrumb → Stepper at=2 (3 after save) → header (h1, sub, checks link) → flag callout → draft table card → reject panel or action row → "Ask for a change" input → Attention(release = none | approve after save).
- Draft table (Step / Result chip / Why): "Duplicate" "None found" "Closest is #401 “Slow uploads on big files”; different error"; "Label" "bug" (danger chip) "Uploads should work at any size; this one stops with an error"; "Label" "needs-repro" (blue chip) "No browser, OS or log file given yet"; "Priority" "P3"→"P2" (flag row bg `--orange-1` while open) "Only files over 2 GB fail" / "People lose the whole upload; no workaround yet"; "Comment" "Needs approval" (warn) "Asks for browser, OS and a log from the failed upload".
- Copy: h1 "Review the triage for #452"; sub "Nothing is posted until you approve."; link "3 of 4 checks passed" → H3; flag "**Check the priority.** It’s P3, but people lose the whole upload." buttons "Keep P3" / "Change to P2"; actions primary "Save triage", "Open on GitHub" (external), "Not right"; reject panel h2 "What’s not right?" toggles "Wrong labels" "Missed a duplicate" "Wrong priority", "Anything else?" placeholder "e.g. #401 is a duplicate; it shows the same error", hint "Your note also improves the rules.", "Back", primary "Redraft" → W2; ask input placeholder "Ask for a change, e.g. “also add the performance label”" + "Send" → "Redrafting…" (disabled). After "Save triage": "Labels and priority saved", h1 "Next: post a comment on #452", primary "Review comment" → I2.
- Data: session output (draft); checks = workflow's score checks if the workflow has score code (needs labels; see conflicts); feedback writes to `failures.md` / new labels.

### M7 — Onboarding, Home, Connections, dark theme

#### O1–O5 Onboarding
`Welcome.dc.html` · no Rail · "Welcome to Rinne" · props `step` 0–4, theme. Wrappers: O2 `OnboardingAI` step=1 · O3 `OnboardingTools` step=2 *(inferred)* · O4 `OnboardingExample` step=3 *(inferred)* · O5 `OnboardingDone` step=4 *(inferred)*.
- Layout: TitleBar → (steps ≥1) onboarding stepper → centered content card → (steps 1–3) nav bar: "Back" · hint · next button.
- Next button: primary "Continue"; becomes secondary "Skip for now" when step 2 has GitHub not connected or step 3 has no example; step 3 with example → "Finish". Hints: step 2 unconnected "Add tools later in Connections"; step 3 without example "Add it later from Home".
- **0 Welcome**: h1 (40px) "Turn good chats into workflows"; "Run your coding agent in sessions. Save the chats that work, then make them better in measured rounds."; primary "Get started"; "Takes about 2 minutes".
- **1 Connect your AI**: h1 "Connect your AI"; "Rinne uses the agent already signed in on this Mac. We never see your token."; rows "Claude Code" "Found on this Mac. Uses your own sign-in." → ok "Signed in"; "Codex" "Coming in a later version" → chip "Planned". Data: detect `claude` on PATH + no-op command to check login (§6); if not signed in, "Connect Claude" opens an hc terminal running `claude` (not drawn).
- **2 Add tools**: h1 "Add tools"; "Let the agent read and act beyond the chat. Every outside write waits for your approval."; "GitHub" chip "Suggested" "Signs in with the GitHub CLI, or a token you paste" primary "Sign in"; "MCP server" "Any tool server you run or trust" secondary "Add server"; connected rows show ok "Connected". Data: token → Keychain service `Rinne` (§6).
- **3 Example**: h1 "Try the example workflow"; "It runs on a sample repository. Nothing gets posted."; card "Issue triage" mono "example/lantern" "Suggests labels, a priority and any duplicate for a new issue." + "Add example"; after add: ok "Added" + mono `~/Rinne/workflows/issue-triage/` and catalog: "In the workflow": `workflow.md` "The steps, in plain words", "Worker folder" "Prompt and memory for the agent"; "Sample data": "60 sample issues" "40 to train on, 20 kept back as the holdout", "Labels for each issue" "The answers, kept in the encrypted score vault"; each toggle "Included" (ok, check) ↔ "Include". Data: copy `defaults/` into `~/Rinne/` (§9).
- **4 Done**: h1 "You’re all set"; "{n} connected · Issue triage added" | "No example yet"; primary "Try it on issue #452" (with example) or "Open Rinne" → Home; secondary "Create a bot" → NewBot.
- Missing vs tech-spec §10: no Python 3.10+ check step (see conflicts).

#### HM Home
`Home.dc.html` · Home · "Home" · prop `first` (bool: first-time vs returning).
- Layout: Ask section (h1, form) → optional answer card → suggestions → returning: "Waiting for you" card + "Your workflows" cards | first-time: "Get started" + empty "Waiting for you". No Attention footer.
- Ask form: label "Describe what you need"; textarea placeholder "Summarize issue #452 and suggest labels"; route radiogroup "What to start": "Workflow: Issue triage" + hint "best match" (ok) / "Quick task" "just an answer" / "Session" "edits a repo"; "Attach" (file input); context line "Uses project memory · {asks before posting to GitHub | replies here | works in your copy of example/lantern}"; `⌘↵`; primary "{Run workflow | Start task | Start session}" → W2 | answer card | Sessions open.
- Answer card (Quick task): eyebrow "Quick task", answer text, "Copy"→"Copied", "Shorter"↔"Longer", "Continue as a session" → Sessions. (Quick task = one-shot reply; backend not specified.)
- Suggestions (chips): "Triage issue #452" → W3, "Have Triage bot sort new issues" → Bots, "Open a coding session" → Sessions.
- Returning — "Waiting for you" (count chip, "Open Inbox" link): rows = top Inbox items with CTAs "Review", "Decide", "Reconnect" (same copy as I1). "Your workflows": cards name, job, "Score 0.73" / "Not tuned", "Last run today"; last card "+ New workflow" "Do it once in a session, then save it." → W1. Data: `workflows/*/workflow.md`, latest `runs/*/scores.json`.
- First-time — h2 "Get started": "Issue triage" "Labels, priority and a likely duplicate. You review before anything posts." link "Try it on a sample issue" → W2; "Create a bot" "A teammate for a repeat job, like sorting new issues." link "Set one up" → NewBot. "Waiting for you" empty: "Nothing waiting yet" / "Approvals and finished runs show up here."
- Earlier milestones may ship Home with only the sections whose data exists.

#### C1 Connections
`Connections.dc.html` · Connections · "Connections" · prop `repo` found|missing. 1340 tall.
- Layout: header → cards in order: Agent CLIs, Tools, Project context, Workflows, Catalog → Attention(release=review).
- Copy/data:
  - h1 "Connections"; sub "Connect once and every workflow and bot can use it. Tokens stay in your Keychain."
  - "Agent CLIs" "Each uses its own sign-in on this Mac. Rinne has no account.": "Claude Code" "Runs on your own plan" chip "Signed in" (§6 no-op check); "Codex" "Not available yet" chip "Planned".
  - "Tools" "Turn on what your agents can use." "{n} on": row "GitHub" "Sign-in expired. Sign in again to keep using it." + "Sign in again" + switch (aria-label = name). Add: label "Add a tool server (MCP)", placeholder "Command or URL", button "Add server". Data: Keychain service `Rinne`; switch = include server in sessions' `mcp.json`.
  - "Project context": tile "L", "Lantern context", status chip "Found via GitHub" (ok) | "No access yet" / "Access requested" (warn, border `--orange-8`). Found: "Read-only from example/lantern: CLAUDE.md, labels and the contributing guide. Every session and workflow starts from them." Missing: "Your GitHub account can’t see example/lantern. Ask the owner for access." + "Copy access request" → "Request copied. It connects once access is granted."
  - "Workflows" "Let agents run these as a step.": search "Search 2 workflows…"; rows "Issue triage" / "PR type" with switch (aria "Agents can run {name}"). Data: `workflows/*/workflow.md`; exposure mechanism not in tech-spec.
  - "Catalog" "Everything a workflow or bot can pick from.": groups with counts "Agent CLIs" (Claude Code, Codex · planned), "MCP servers" (GitHub, Sessions (bundled)), "Skills" (Triage an issue, Find duplicate issues, Write a PR summary), "Prompts" (Ask for a reproduction, Duplicate notice, PR summary line).
- Expiry warning before sign-in ends (§6) not drawn.

#### Dark theme
All `Dark*.dc.html` boards = same board with `theme="dark"`. Implementation: set `data-theme` on the app root from the Rail toggle (persist in app settings; default follow system is not designed). Dark hover uses `brightness(1.12)`.

---

## 5. Screen ↔ milestone index

| Milestone | Screens |
|---|---|
| M2 | H0 HarnessMap · H1 HSetup · H2 HBaseline · H3 Runs · H4 HProposal · H5 HDecision · H6 Rubric (+RubricRules, RubricLabels, RubricSettings, RubricWalls) · H7 HFinal |
| M3 | I1 Inbox · I2 Approval · Attention footer · Rail Inbox badge |
| M4 | S1 Parallel (Overview) · S2 SessionsOpen · S3 SessionsFiles · S4 SessionsGit · New session dialog |
| M5 | B1 BotsHome · B2 BotChat · B3 BotChatWaiting · B4 BotChatTalking · B5 BotChatDone · B6 BotSettings · B7 BotsEmpty · B8 NewBot |
| M6 | W1 SaveWorkflow · W2 Running · W3 Main (Review) |
| M7 | O1 Welcome · O2 OnboardingAI · O3 OnboardingTools · O4 OnboardingExample · O5 OnboardingDone · HM Home · C1 Connections · all Dark* · AppIcon (done in M1) |
| Notes only | Architecture · Decisions · ModMap · ModSessions · ModBots · ModChat · ModWorkflow |
