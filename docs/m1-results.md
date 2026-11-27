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
| 3 | Session survives `kill -9` of the hc server | **pass** | Same pid after the kill. In the built app: "Lost the terminal" shows, Reconnect resumes the stream (self-test). |
| 4 | Flood (`yes`) keeps flowing, window responsive | **pass** | Contract test streams 1 MB past hc's 256 KiB window. In the built app a 30 MB flood: longest UI pause 127 ms, tab switch 304 ms (self-test). |
| 5 | Missing `hc` shows a readable error | unit-level only | Message: "Rinne's terminal engine is missing: <path>". Not yet seen in the window. |
| — | New session, typing in the window | **pass** (built-app self-test below: typing, window resize → terminal resize, Ctrl+C) | |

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
(`app/src/selftest.ts`), save pictures of each screen (rendered inside its own webview) to `<RINNE_HOME>/shots/`,
write `<RINNE_HOME>/selftest.json` and quit. It never accepts a prompt for the user (Claude Code's folder-trust
question is checked, then cancelled) and never signs in, pushes or posts. Run with a fresh, short home:
`open -n --env RINNE_HOME=/tmp/rst --env RINNE_SELFTEST=1 target/release/bundle/macos/Rinne.app`

All 19 steps pass:

| Step | Result |
|---|---|
| Onboarding shows; Claude Code signed in, Python 3.10+ found | pass |
| GitHub CLI status; add the example workflow; its page opens | pass |
| Labels tab decrypts the 40 training labels | pass |
| Dark mode toggles | pass |
| New workflow from the UI (8 cases, score code) | pass |
| Real loop round with "ask me first": tuner's proposal shown with its diff; Veto reverts it untested | pass |
| Final check: roll back to v1 | pass |
| Add a repo; new session starts real Claude Code in its own copy, shown in the app's terminal | pass |
| Resizing the window resizes the terminal in hc (92×34 → 58×20) | pass |
| Open in Terminal writes a script that attaches Terminal.app to the same live session through hc | pass |
| Ctrl+C typed in the app's terminal reaches Claude Code (it quits) | pass |
| Resume a stopped session | pass |
| Window stays responsive while a session floods 30 MB of output (longest pause 127 ms) | pass |
| Kill -9 of the hc server: "Lost the terminal" shows; Reconnect resumes the session's stream | pass |
| Outside write from the bundled hook waits in the Inbox; Approve releases it; hook receives allow | pass |
| New bot: created and started; its page is a chat (thread + composer), not a raw terminal; Stop | pass |
| Connections: agent CLIs, GitHub, tools | pass |
| Home | pass |

Bugs the self-test found and fixed: terminal names colliding across Rinne homes (one hc instance per home now);
Connections checks taking over 30 s (login PATH read once); Pause shown while a bot was still starting (its Ctrl+C ended the run; Pause now shows only while it works); the lost-connection overlay was unreadable in a narrow pane (now a card with a clear Reconnect).
