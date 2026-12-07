<div align="center">

<img src="app/src-tauri/icons/rinne.svg" alt="Rinne logo" width="128" height="128">

# 輪廻 Rinne

**Run coding agents on your Mac. Approve every outside write yourself. Make your workflows better, one measured round at a time.**

![macOS](https://img.shields.io/badge/macOS-12%2B-000?logo=apple&logoColor=white)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-backend-B7410E?logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Claude Code](https://img.shields.io/badge/agent-Claude%20Code-D97757)
![Status](https://img.shields.io/badge/status-v0.1%20·%20early-yellow)

</div>

---

## ✨ What it does

| | |
|---|---|
| 🖥️ **Sessions** | Each Claude Code session gets its own git copy of your repo and a real terminal. Up to 6 panes, its own window, or "Open in Terminal". Sessions stay alive when you quit the app. |
| 🛡️ **Approval gate** | Anything an agent wants to write outside its own copy waits in the **Inbox** until you say yes. |
| 🔁 **Harness (loops)** | Save a workflow, give it test cases and a score script, and Rinne runs it in rounds (`claude -p`), keeps a holdout set aside, and shows you which change made the score go up. |
| 🤖 **Bots** | Chat-driven agents with their own setup, including git. |
| 👥 **Channels** | A group chat with several bots. Write to one with `@name`, or to each in turn with `@all`. |
| 📁 **Project folder** | A brief, plan, todos and notes every session of a project can read, plus its files, git state and tasks. |
| ⏰ **Schedules** | Start a session, or message a bot, at set times or from a local web address. |
| 🧩 **Flows** | Several steps in a row: ask a bot, start a session, show a notification. Each step can use the answers before it. |
| 📚 **Library** | Every file your sessions and bots made or were given, with a preview. Plans and agent files too. |
| 📊 **Usage** | Tokens and an estimated cost per day, model, session, bot and project. |
| 🔎 **Search** | Titles and everything said, archived sessions included. |
| 💬 **@mentions** | Send a prompt to another session with `@name` (type `@` and a few letters: the menu offers the session first); it wakes up and picks it up. |
| 🪶 **Light** | 5.7 MB DMG, about 78 MB memory with the app open ([measured](docs/m1-results.md)). |

## 🧭 How it fits together

```mermaid
flowchart LR
  UI["React UI<br/>(webview)"] -- Tauri commands --> BE["Rust backend<br/>core/ + engine/"]
  BE --> HC["hc (herdr-core)<br/>terminals that stay alive"]
  HC --> CC["claude<br/>interactive sessions"]
  CC -- PreToolUse hook --> GATE["gate server<br/>→ Inbox approval"]
  BE --> LOOP["loop runner<br/>one-shot claude -p"]
  LOOP --> SCORE["score.py<br/>+ holdout"]
```

---

## 📦 Install

```sh
curl -fsSL https://raw.githubusercontent.com/kaiwalyakoparkar/rinne/main/install.sh | sh
```

Puts the latest release in `/Applications` and opens it (Apple silicon, macOS 12+). Run it again to update; open
sessions keep running. First run checks for Claude Code (and its sign-in) and Python, and tells you what is missing.

While the repo is private, fetch the script with your GitHub login instead (needs `gh auth login`):

```sh
gh api repos/kaiwalyakoparkar/rinne/contents/install.sh -H 'Accept: application/vnd.github.raw' | sh
```

## 🏗️ Build from source

About 5 minutes, then copy it to Applications.

### 1. Get the tools

| Tool | Why | Get it |
|---|---|---|
| macOS 12+ | Rinne is a Mac app | — |
| Xcode command line tools | compiler, `git` | `xcode-select --install` |
| Rust | backend | `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \| sh` |
| Node 22 + npm | UI build | `brew install node@22` |
| Python 3.10+ | score scripts for loops | `brew install python` |
| Claude Code (`claude`) | the agent | [docs.claude.com/claude-code](https://docs.claude.com/en/docs/claude-code/overview) |
| `hc` **0.1.22** (herdr-core) | terminal engine, bundled into the app | must be on `PATH`; the build checks its sha256 against `scripts/hc.sha256` |

Check:

```sh
rustc --version && node --version && python3 --version && claude --version && hc --version   # hc 0.1.22
```

### 2. Build

```sh
git clone https://github.com/kaiwalyakoparkar/rinne.git
cd rinne/app
npm install
npm run tauri build -- --bundles app
../scripts/sign.sh
```

The app lands in `target/release/bundle/macos/`. `sign.sh` gives it a signature that stays the same from build to build,
so macOS does not ask for folder access again after each one. Without it, every build counts as a different app.

> [!WARNING]
> That signature goes by the name `com.kaiwalyakoparkar.rinne` only: any program signed with this identifier would match the same
> permission; a Developer ID certificate is the real fix.

To pass it on as a DMG: `hdiutil create -volname Rinne -srcfolder ../target/release/bundle/macos/Rinne.app -format UDZO Rinne.dmg`.

### 3. Install and open

1. Move any older Rinne in Applications to the Trash, then:

   ```sh
   ditto ../target/release/bundle/macos/Rinne.app /Applications/Rinne.app
   ```

   Only ever open this copy, not the one in `target/`.
2. v0.1 has **no Developer ID**, so on a Mac that got it as a download macOS blocks the first launch. Either right-click
   Rinne → **Open** → **Open**, or run:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Rinne.app
   ```

3. Open Rinne. The first-run setup checks for Claude Code (and its sign-in) and Python, and tells you what is missing.

---

## 🛠️ Develop

```sh
cd app && npm install
npm run tauri dev          # builds helper bins (scripts/build-bins.sh), then runs the app with hot reload
```

**Try the latest changes:** `scripts/reload.sh` pulls, rebuilds, signs, installs to `/Applications/Rinne.app` (the previous app goes to the
Trash) and opens that copy. Running sessions survive the restart.

**UI only, no backend:** `cd app && npx vite --port 1430`, then open http://localhost:1430/preview.html
(add `?onboarding` for the first-run flow). Every command gets sample data from `app/src/preview.tsx`.

## 🧪 Test

```sh
cargo test --workspace                 # unit + integration; a fake `claude` plays back recorded stream-json
cd app && npm run build                # type-check + bundle the UI
cargo test -p rinne-core --test real_claude -- --ignored --nocapture   # one real loop round (costs model calls)
scripts/measure.sh                     # with the release app open: DMG size + memory footprint
```

**Built-app self-test** — the app clicks through its own UI with the real backend and Claude Code, writes
`/tmp/rst/selftest.json`, and quits:

```sh
open -n --env RINNE_HOME=/tmp/rst --env RINNE_SELFTEST=1 target/release/bundle/macos/Rinne.app
```

Use a fresh, short `RINNE_HOME`: unix socket paths are limited to about 104 bytes.
Rinne runs once per data folder: opening it again focuses the open window. An app started with `RINNE_HOME` set
(the self-test, a second data folder) skips that check and runs alongside. The self-test also leaves the saved window
size alone and never shows notifications. Its window floats on top and on every Space for its minute or so: macOS
pauses drawing in a covered window, which made runs flaky while the Mac was in use.

## 🗂️ Layout

| Path | What |
|---|---|
| `engine/` | hc client (framed JSON-RPC), gate policy, `rinne-hook` (PreToolUse hook binary) |
| `core/` | loop (runner, scorer, tuner walls, holdout), vault, workflows, workspaces/sessions, bots, drafts, `rinne-sessions` (MCP + awareness hooks) |
| `app/src-tauri/` | Tauri commands: sessions, gate server, loops, bots, workflows, setup/connections |
| `app/src/` | React UI: shell (title bar, rail, needs-you footer) and pages |
| `defaults/issue-triage/` | example workflow: 60 invented issues, score code, instructions (`scripts/make-example.py`) |
| `spike/` | feasibility scripts behind tech-spec §13 |

## 🔐 Data and privacy

- Everything lives in `~/Rinne/` (change it with `RINNE_HOME`).
- Secrets are encrypted (AES-256-GCM) in a local vault; its key is `~/Rinne/.vault-key` (owner-only).
- Rinne uses no Keychain and stores no tokens. Claude Code keeps its own login.

## 📚 Docs

- [`tech-spec.md`](tech-spec.md) — architecture and decisions
- [`docs/ui-spec.md`](docs/ui-spec.md) — every screen
- [`docs/m1-results.md`](docs/m1-results.md) — size, memory and reliability checks
- [Design canvas](https://claude.ai/artifact/PSYfZUWgKAi1e9Gn6dETZm)

## ⚖️ License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE.md) (`FSL-1.1-ALv2`). You can use, change and share
Rinne for anything except a competing product or service. Two years after each version comes out, that version is
also available under Apache 2.0. Bundled third-party programs: [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
