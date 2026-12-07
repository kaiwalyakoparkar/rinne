# Security

Rinne runs coding agents on your Mac and stands between them and anything outside their own copy of your repo, so
security bugs matter here more than most.

## Reporting a problem

Please **don't open a public issue** for a security problem. Email **kaiwalyakoparkar@gmail.com** with:

- what an attacker can do, and what they need first (a repo the user clones, a web page, a message, local access…)
- steps to reproduce, or a proof of concept
- your Rinne and macOS versions

You'll get a reply within a week. Once a fix is out, you'll be credited in the release notes unless you'd rather not be.

## What counts

In scope, for example:

- an agent writing outside its own copy, reading a secret path, or sending data out **without** the user approving it
  in Rinne's Inbox
- anything that lets a cloned repo, a web page in Rinne's browser, a GitHub issue, a webhook call or another session
  run code or approve a request
- the update or install path accepting a build that isn't Rinne's

Out of scope: another program already running as the same macOS user (it can do anything Rinne can), and anything the
user approved themselves.

## Supported versions

Only the latest release gets fixes. Rinne updates itself, so that is the version most people run.
