# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri 2 desktop app for macOS: the UI is a React webview inside a native window.)

## Users
- Developers running several Claude Code agents on their own Mac (sessions, bots, schedules, flows) who want the
  agents to work on their own while they approve every write outside an agent's own copy.
- Also less technical people (for example product managers or marketers) who use the same agents and bots and must
  be able to set things up without knowing developer terms.

## Product Purpose
Rinne runs and supervises Claude Code agents on the user's Mac: each session gets its own git copy and a terminal
that stays alive, every outside write waits in the Inbox for approval, bots chat and work in channels, schedules and
flows start work at set times, and the Harness improves a repeated job in measured rounds. Success: the user trusts
the agents to run and always knows what needs them.

## Positioning
A local, approval-first home for Claude Code: it uses the user's own Claude Code and its sign-ins, keeps no passwords
or tokens of its own, and puts a human approval in front of every outside write.

## Operating Context
- Agents are Claude Code processes started by Rinne; they load the tools (MCP servers) the user set up in Claude Code
  itself: claude.ai connectors (Slack, Gmail, Drive…), plugin servers and the user's own servers.
- Connecting a service is done in Claude (claude.ai connector settings, or Claude Code's /mcp and `claude mcp add`),
  not by Rinne. Rinne shows what Claude has, helps the user get to the place in Claude that fixes or adds a
  connection, and decides which connections Rinne's own sessions and bots may use.
- The user returns to Connections to: fix what is broken or needs sign-in, choose what agents may use, check that all
  is fine, and start connecting a new service (in Claude).

## Capabilities and Constraints
- Reads Claude Code's tool list with `claude mcp list` (about 20 s; cached); only a host or program name is shown,
  never full addresses or arguments (they can carry keys).
- A per-tool switch blocks a tool in Rinne's sessions and bots only (a permission deny rule), not in Claude Code.
- Sign-in for plugin/own servers happens in Claude Code's /mcp screen, which Rinne can open in an embedded terminal;
  claude.ai connectors sign in on claude.ai in the browser.
- Also shown: Claude Code itself (required), GitHub CLI (optional, pull requests), Python 3.10+ (optional, Harness
  checks), each repo's CLAUDE.md, and which Harness jobs agents may run.
- Rinne also has its own small list of extra servers (connections.json) from earlier versions; whether it stays is an
  open decision, given that connections belong to Claude.
- UI text is translated (en, de, fr, es, hi, ja); words must be plain, no engine jargon.

## Brand Commitments
- Name: Rinne (輪廻). Existing app shell, tokens and components (app/src/styles/tokens.css, base.css) define the
  established visual world; the Claude Code and GitHub marks are used for those two items.
- Voice: plain words, short sentences, explains itself to a newcomer.

## Evidence on Hand
- The user's real setup on this Mac: ~43 Claude Code tools (claude.ai connectors, plugins, own servers), typically
  ~16 needing sign-in and ~2 failing. No invented services or counts in the product.

## Product Principles
1. Show what needs the user first; everything else is calm.
2. Every problem shown has its fix one click away, on the same screen.
3. Claude owns connections; Rinne reflects them truthfully and controls only what its own agents may use.
4. Plain words for a non-developer, with the technical detail available on demand.
5. Never handle or display secrets.
