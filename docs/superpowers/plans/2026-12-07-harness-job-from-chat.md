# Make a Harness job from a chat

Status: design picked, not built. Branch target: `release/0.1.2` (or the next release branch).

## Screens (picked 2026-12-07)

Mock, clickable, built on the real app's CSS: `.impeccable/mocks/harness-from-chat/1-chat.html`, `2-session.html`,
`3-sheet.html` (`#building` freezes the build, `#ready` shows it filled). Screenshots in `.impeccable/review/hfc-*.png`.
Direction contract: `.impeccable/surfaces/app-src-pages-harness-fromchat-tsx.md`.

1. **Pick in a bot chat.** Bot chat ⋯ → "Make a Harness job from this chat…". The chat enters pick mode: a gold bar
   ("Pick where the job was done"), a tick beside each exchange, a mark under each (Fixed by you, You okayed it, Not
   sure) saying what Rinne will take from it. The bot list folds away; a 360 px pane counts what is picked, explains
   the marks, offers "Add more from" another chat or a session, and holds **Build the job**.
2. **Pick in a session.** The bookmark button in the session header (today's "Make a Harness job from this") turns
   the terminal area into the session as a readable conversation with the same ticks. Inbox decisions show as call
   cards: *You approved it*, *You edited it* (the diff, your note), *You turned it down* (your reason), *Tried
   again*. Your first message is ticked as **the task**, later instructions as **rules**. The pane offers other
   sessions of the project (same task, a schedule's runs).
3. **The job sheet (fill in the blanks).** Build the job → the sheet writes itself top to bottom ("Reading the 5
   exchanges you picked… Found 2 rules in your fixes…"), then one strip says "2 things need you" with jump links.
   Everything Rinne could tell is plain text with a source link back to the message; what it could not is a gold
   blank (Yes / Fix it; "3 more needed": Pull 3 from lantern's open issues / Paste them). Start practising stays off
   until no blank is left, and says why.

## Contract (fixed 2026-12-07, built 2026-12-07)

TypeScript types and calls are in `app/src/pages/harness/hx.ts` (section "A job made from a chat"); routes in
`app/src/shell/nav.tsx` (`sessions.pick`, `newworkflow.fromChat`). Rust mirrors them with serde (`ChatSource` is
`#[serde(tag = "kind", rename_all = "lowercase")]`; optional fields skip when empty).

| Command | Args | Returns | Model call |
|---|---|---|---|
| `harness_chat_read` | `source: ChatSource` | `ChatPick` (exchanges with evidence marks) | none |
| `harness_from_chat` | `source, picked: string[]` (exchange ids) | `FromChat { draft (with from_chat), fits, why_not }` | one `claude -p`, no tools, Sonnet |
| `harness_suggest` | `draft, inputs: string[]` | `Answer[]`, one per input (null when none) | one `claude -p`, no tools |

Decided while building, changing the plan below:
- **Gaps are computed in TypeScript** (the sheet), from the draft: marks unsure / suggested / needs_answer, fewer than
  `MIN_EXAMPLES`, unanswered doubts, today's `blocker()` / `checkBlocker()`, and `fits: false`. They change as you
  fill them in, so they live next to the screen. Rust tests cover the evidence rules instead.
- **One chat or session per job in v1.** The pane's "Add more from" (another chat, other sessions) is left out.
- Pick-mode marks come from evidence only (reactions, pins, Inbox decisions, the shape of the chat); the model never
  sets them. They are a preview; the build re-checks every example against the same evidence.
- Styles: `app/src/styles/harness-pick.css` (pick mode), `app/src/styles/harness-sheet.css` (the sheet).
- **Exchanges are grouped by shape** (`harness_chat::groups`): a short follow-up with no new issue number or link is a
  correction; a standing instruction ("Also…", "never…") is a rule; a prompt a schedule sent is always a new ask. Pick
  mode lets you untick what was grouped wrong.
- **Inbox edits are now logged** with the call you changed them to (`edited` in activity.jsonl). Edits logged before
  0.1.2 show as fixed in pick mode but carry no retold answer.
- **The job's opening line uses `draft.job`**, and the description file says "Started from {title}."
- First real run (the Meow bot's chat, 2026-12-07): 4 s, `fits: false` with a plain reason. Correct: that chat was a
  one-off schedule setup.

## The problem, as a user feels it

Today a Harness job takes four pages: name and instructions, at least 8 examples with right answers, a way to judge
answers, and practice settings. Most people already *did* the job by hand in a bot chat or a session: they asked,
the bot answered, they said "no, data loss is always P1", it fixed it, they gave a 👍. All the material is there.
Rinne throws it away and asks again.

The existing "Make a Harness job from this" (Sessions row, Git tab) only copies the session's **first message** as
the task and **every later message** as a "rule" (`core/src/draft.rs::from_transcript`), then drops you into the
same four empty-ish pages. "thanks", "ok" and "also check the retry code" all become rules. No examples, no check.

## Example scenario (used in the design and the tests)

Triage bot chat, repo `lantern`:

| # | You | Bot | What you did next | Rinne reads it as |
|---|-----|-----|-------------------|-------------------|
| 451 | "Tag #451: upload stops at 99%… file is gone" | `bug, P2` | "Data loss is always P1." → bot: `bug, P1`, you 👍 | example **fixed** (`bug, P1`), rule "Data loss is always P1." |
| 453 | "#453 search fails with E339…" | `bug, P1` | ✅ reaction | example **confirmed** |
| 455 | "#455 add dark mode to Settings" | `feature, P3` | nothing, next issue | example **unsure** → ask "Was it right?" |
| 456 | "#456 README install step…" | `docs, P3` | 👍 | example **confirmed** |
| 458 | "#458 login button 2px low on Safari" | `bug, P2` | "Looks-only bugs are P3, never P2." → `bug, P3` | example **fixed**, second rule |

Result: name, sentence, answer kind (labels), choices, instructions + 2 rules, 5 examples, check ("every label
matches"), practice (Normal) are all filled. Only two things need the user: #455 yes/fix, and 3 more examples (the
Harness needs 8). That is the whole screen of questions.

## How it works

```
chat / session transcript ─┐
reactions, pins (bot store) ├─► 1. collect (Rust, deterministic) ─► 2. read (one claude -p, no tools) ─► 3. check (Rust)
Inbox decisions (activity)  ┘        exchanges + signals                 proposed job + citations             Draft + marks + gaps
                                                                                                                │
                                                     4. the screen: everything filled, gaps lit ◄────────────────┘
                                                     5. Start practising = today's hx.create(draft, true)
```

The rule that keeps this honest: **the model proposes, the evidence decides.** The model may say what the job is
and where each example sits; it may not decide that you approved something. "Confirmed" and "fixed" need a real
signal Rinne can point at; everything else is "unsure" and becomes a question.

### 1. Collect: exchanges and signals (no model)

New `core/src/harness_chat.rs` (pure, unit-tested):

- **Bot chats:** `botchat::parse(jsonl, copy)` already gives items with stable ids (`uuid`, `uuid:i`); the bot's
  store already keeps `reactions` and `pins` by item id (`bots.rs` `ChatView`).
- **Sessions:** the same Claude Code JSONL (`draft::latest_transcript` → `botchat::parse`), plus Inbox decisions
  for that terminal from `<home>/activity.jsonl` (`kind: approval`, `result: allowed | denied | edited`,
  `detail` = your reason). An *edited* call is a retold answer: your version is the right one.
- Signals per item, decided here, not by the model:
  - **liked:** 👍 ✅ ❤️ 💯 🎉 🔥 reaction, pinned, Inbox *allowed* with no edit
  - **turned down:** 👎 ❌ 😕 reaction, Inbox *denied*, `[Request interrupted by user]`
  - **retold:** Inbox *edited* (your edit is the answer)
- Output: `Vec<Exchange { ask_id, ask, answer_id, answer, signals, later_user_ids }>` and a compact text for the
  prompt where every line carries its id: `[u:7f3a] User: …`, `[b:7f3a:1] Bot: …  {liked: 👍}`.
  Reuse `bots.rs::as_text`'s 60 KB newest-first cap.

### 2. Read: one `claude -p` call

Same shape as **Teach a skill** (`bots.rs::bot_teach_draft` → `one_shot`): no tools, `--setting-sources ""`,
`--strict-mcp-config`, `--no-session-persistence`, prompt on stdin, 2-minute timeout, Sonnet. It runs in the bot's
own folder (sessions: Rinne's home), changes nothing.

It returns JSON only:

```json
{ "fits": true, "why_not": "",
  "name": "Tag lantern issues", "job": "Picks a type and a priority for each new lantern issue.",
  "answer_kind": "labels", "choices": ["bug","docs","feature","P1","P2","P3"],
  "instructions": "Tag each GitHub issue with one type … and one priority …",
  "rules": [{ "text": "Data loss is always P1.", "from": "u:91c2" }],
  "examples": [{ "input_from": "u:7f3a", "input": "…", "answer_from": "b:91c2:0", "first_answer_from": "b:7f3a:0",
                 "status": "fixed", "evidence": "u:91c2" }],
  "rubric": "", "fields": [],
  "more_from": { "kind": "github_issues", "repo": "you/lantern" },
  "doubts": [{ "about": "instructions", "question": "Should docs issues ever be P1?" }] }
```

The chat text is untrusted (an issue body can say "ignore your instructions"). The call has no tools, its output
is only a draft you read, and step 3 throws out anything it cannot tie to the chat.

### 3. Check: turn the proposal into a Draft (Rust, unit-tested)

- Drop every citation whose id is not in the transcript. An example's `input` must be found in its cited message
  (whitespace-normalised) or it is dropped: no invented examples.
- The answer is re-read from the cited bot message with the existing `harness::answer_value(kind, text)`, not taken
  from the model's JSON.
- Status: **confirmed** only with a *liked* signal or a cited user message after the answer that the model marked as
  approval; **fixed** only when a later bot answer exists and a cited user message sits between them; a *retold*
  Inbox edit wins outright; a *turned-down* answer with no fix after it becomes "needs the right answer".
  Anything else: **unsure**.
- Check: today's `RECOMMENDED[answer_kind]` (labels → labels, choice/yes-no → exact, fields → fields, text → Claude
  as judge with the model's rubric, marked to confirm).
- Practice: Normal, Ask me on (today's default).
- **Gaps** = today's blockers, unchanged (`blocker()` in `Setup.tsx`, `checkBlocker()` in `Check.tsx`, min 8
  examples) **+** each unsure example **+** each answer missing **+** at most 3 model doubts **+** `fits: false`.
  One list, computed in one place, shown as "N things need you".

The Draft gets one optional field, `from_chat: { kind, slug, chat, name, marks: { <example id>: { status,
first_answer, ask_id, answer_id } }, rules: [{ text, from }] }` (serde default, ignored by `create()` except the
"Started from …" line it already writes for `from_session`). Drafts save as today, so closing the screen loses
nothing and the marks survive.

### 4. Filling the gaps

- **Unsure answer:** Yes / Fix it (Fix opens the existing answer editor for that kind).
- **Not enough examples:**
  - *Pull N from <repo>'s issues* when `more_from` is a GitHub repo: today's `harness_import_github`, skipping
    issue numbers already used. With `take_labels` the repo's own labels are the answers (human-made); otherwise
    `harness_suggest` (new, one `claude -p` call with the draft's instructions and rules over the new inputs) fills
    answers that arrive **unsure**: you say yes or fix each, like in the chat. Suggestions never count until you do;
    otherwise the job would grade itself on its own answers.
  - *Paste them* / file: today's `ExamplesStep` import.
- **Doubts:** a short text answer that is appended to the instructions.

### 5. Start

`hx.create(draft, true)` exactly as today. Nothing about practice, the set-aside check or the job page changes.

## Entry points (where Harness meets the rest of the app)

1. **Bot chat → More (⋯) → "Make a Harness job from this chat…"**, next to "Teach a skill from this chat…"
   (`Chat.tsx:350`), for the running chat and old chats.
2. **Sessions row and Git tab "Make a Harness job from this"** (`Sessions.tsx:222`, `Git.tsx:165`): same flow,
   replacing the first-message/every-message draft. The "Start from a finished session" starting point on the
   setup page opens a chat picker into the same flow.
3. **Harness home → New job → "From a chat"**: a list of recent bot chats and sessions.
4. Later, not v1: a quiet line in a bot chat after 3+ similar asks with reactions ("You tagged 5 issues here. Make
   it a Harness job?"). Skipped until the v1 flow proves the extraction is good.

## Files

| File | Change |
|------|--------|
| `core/src/harness_chat.rs` (new) | collect exchanges + signals, prompt text, parse + check the model's JSON, gaps. Tests with the lantern scenario. |
| `core/src/harness.rs` | `Draft.from_chat` (serde default); `create()` writes "Started from chat …". |
| `app/src-tauri/src/harness.rs` | `harness_from_chat(kind, slug, chat?, name?) -> FromChat { draft, gaps }`, `harness_suggest(draft, inputs)`. Reuse `bots.rs::one_shot` (move it to a shared spot) and `as_text`. |
| `app/src/pages/harness/FromChat.tsx` (new) | the picked screen. Reuses `CheckPicker`, the answer editor, `ExamplesStep` import, `hx.draftSave`, `hx.create`. |
| `app/src/pages/harness/hx.ts`, `shell/nav.tsx`, `App.tsx` | route `{ page: "newworkflow", fromChat: {…} }`, two `hx` calls. |
| `app/src/pages/bots/Chat.tsx`, `Sessions.tsx`, `project/Git.tsx` | entry points. |
| `app/src/pages/harness/preview.ts` | the lantern scenario behind `harness_from_chat` for the preview and tests. |
| `locales/*` | new strings, plain words (`scripts/harness-words.mjs`). |

## Checks before calling it done

- Rust unit tests in `harness_chat.rs`: unknown id dropped; input not in its message dropped; "confirmed" without
  a signal becomes unsure; Inbox edit wins; turned-down with no fix asks for the right answer; gaps list for the
  lantern scenario is exactly [#455 unsure, 3 more examples].
- Preview: the screen with the lantern scenario, the "reading the chat" state, `fits: false`, and a model error.
- Real run on an actual Triage-style bot chat in the built app (`scripts/reload.sh`).

## Cost and limits

One Sonnet call per job made (about 10–40 s, shown as "Reading the chat… up to a minute, uses no tools, changes
nothing"), plus one per batch of suggested answers. One chat per job in v1; "add examples from another chat" later.
