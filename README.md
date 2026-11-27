# Rinne

A macOS app that runs coding agents (Claude Code) in sessions with their own copies of your repo, holds every
outside write for your approval, and tunes saved workflows in measured rounds. Spec: `tech-spec.md`; UI spec:
`docs/ui-spec.md`; design canvas: https://claude.ai/artifact/PSYfZUWgKAi1e9Gn6dETZm

## Build

Needs: Rust (rustup), Node 22 + npm, Xcode command line tools, `hc` 0.1.22 (herdr-core) on PATH,
`claude` (Claude Code), Python 3.10+.

```sh
cd app && npm install
npm run tauri dev                      # builds helper bins (scripts/build-bins.sh), runs the app
npm run tauri build -- --bundles app,dmg   # unsigned DMG in target/release/bundle/dmg/
```

## Test

```sh
cargo test --workspace                 # unit + integration; a fake `claude` plays recorded stream-json
cd app && npm run build                # type-check + bundle the UI
cargo test -p rinne-core --test real_claude -- --ignored --nocapture   # one real loop round (costs model calls)
scripts/measure.sh                     # with the release app open: DMG size + memory footprint
```

## Layout

| Path | What |
|---|---|
| `engine/` | hc client (framed JSON-RPC), gate policy, `rinne-hook` (PreToolUse hook binary) |
| `core/` | loop (runner, scorer, tuner walls, holdout), vault, workflows, workspaces/sessions, bots, drafts, `rinne-sessions` (MCP + awareness hooks) |
| `app/src-tauri/` | Tauri commands: sessions, gate server, loops, bots, workflows, setup/connections |
| `app/src/` | React UI: shell (title bar, rail, needs-you footer) and pages |
| `defaults/issue-triage/` | example workflow: 60 invented issues, score code, instructions (`scripts/make-example.py`) |
| `spike/` | feasibility scripts behind tech-spec §13 |

Data lives in `~/Rinne/` (override with `RINNE_HOME`). The vault key is `~/Rinne/.vault-key` (owner-only). Rinne uses no Keychain and stores no tokens.

## UI preview without the backend

`cd app && npx vite --port 1430`, then open http://localhost:1430/preview.html (add `?onboarding` for the first-run flow). Every command is answered with sample data by Tauri's `mockIPC` (`app/src/preview.tsx`); not part of the app build.

## Built-app self-test

`open -n --env RINNE_HOME=/tmp/rst --env RINNE_SELFTEST=1 target/release/bundle/macos/Rinne.app` — the app clicks through its own UI with the real backend and Claude Code, writes `/tmp/rst/selftest.json`, and quits. Use a fresh, short `RINNE_HOME` (unix socket paths are limited to ~104 bytes).
