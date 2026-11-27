# M1 Shell — results (2026-11-27)

Mac: arm64, macOS 27.2. `claude` 2.1.332 (Claude Code), `hc` 0.1.22
(sha256 edcd86d71fbdd81da2eca59581da8cff0a0432b1944983e1d078958e8b94818f). Release build of branch `m1-shell`.

## Budget (`scripts/measure.sh`, app open, no session)

| What | Measured | Budget | |
|---|---|---|---|
| DMG | 5.7 MB | 40 MB | pass |
| App bundle | 16.9 MB | — | |
| Own memory, footprint | 78 MB | 150 MB | pass |
| Own memory, RSS (for reference) | 174 MB | — | RSS counts shared WebKit/system libraries in every process |

Footprint breakdown: app 30 MB, WebKit WebContent 23 MB, WebKit GPU 14 MB, WebKit Networking 6.4 MB,
hc server 2.6 MB, `hc connect` 2.2 MB. One Claude Code session adds the `claude` process itself (not in budget).

## Checks

| # | Check | Result | How |
|---|---|---|---|
| 1 | Claude starts when the app is launched by launchd (bare PATH) | **pass after fix** | `zsh -lc` did **not** find `claude` with an empty environment (PATH is set in `.zshrc`). Changed to `zsh -ilc`; session started on the hc server the app launched. |
| 2 | Session survives app quit and reopen | **pass** | Same pid 74012 before quit, after quit, after reopen. |
| 3 | Session survives `kill -9` of the hc server | **pass** (engine level) | Same pid after the kill. UI "Connection lost" → Reconnect: **not yet checked by hand.** |
| 4 | Flood (`yes`) keeps flowing, window responsive | **engine pass**, UI not yet checked | Contract test streams 1 MB past hc's 256 KiB window; fails without CREDIT. |
| 5 | Missing `hc` shows a readable error | unit-level only | Message: "Rinne's terminal engine is missing: <path>". Not yet seen in the window. |
| — | New session, typing in the window | **pass** (built-app self-test below); resize and Ctrl+C by hand still open | |

## Verdict

- **T1 (Tauri)**: holds on size and memory with large margin.
- **T2 (bundled hc sidecar)**: holds. Sessions outlive the app and the server; the app reconnects on next command.
- Final once the hand checks above are done.

## Found on the way

- `hc connect` starts the server if none runs. A channel gets 256 KiB, then waits for CREDIT (kind 1, u32 LE).
- Dev (`tauri dev`) and release share `HC_SESSION=rinne`; whichever starts first owns the server binary.
- Launching the app from inside a Claude Code session leaks `CLAUDE_CODE_CHILD_SESSION` into sessions (transcripts
  off). Not an issue from Finder; worth scrubbing from the session env in M3/M4.

## Built-app self-test (2026-11-27, release build of `m1-shell`)

`RINNE_SELFTEST=1` makes the built app drive its own UI against the real backend, hc and Claude Code
(`app/src/selftest.ts`), then write `<RINNE_HOME>/selftest.json` and quit. Run:
`open -n --env RINNE_HOME=/tmp/rst --env RINNE_SELFTEST=1 target/release/bundle/macos/Rinne.app`

| Step | Result |
|---|---|
| Onboarding shows; Claude Code signed in and Python 3.10+ found | pass |
| Add the example workflow from onboarding; workflow page opens | pass |
| Labels tab decrypts the 40 training labels; holdout sealed | pass |
| Dark mode toggles | pass |
| Add a repo in Sessions | pass |
| New session starts real Claude Code in its own copy; output appears in the app's terminal | pass (the CLI's folder-trust question shown) |
| Typing reaches the terminal (Escape cancels the trust question; session ends) | pass |
| Outside write from the bundled hook waits in the Inbox; Approve releases it; hook receives allow | pass |
| Connections shows agent CLI status | pass |

Not covered by the self-test: pixel rendering (no screen-recording permission here), resizing the window.
