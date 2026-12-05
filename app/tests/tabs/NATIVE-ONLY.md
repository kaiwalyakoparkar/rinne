# What the tab suites cannot check

`npm run test:tabs` drives the browser preview, where every backend command is a mock (see the top of
`app/src/preview.tsx`). The suites check what the page shows and which command it sends with which arguments. What
only the real app does with that command is listed here, with one manual check each, to run in the installed Rinne
before and after a redesign of the tabs.

| ID | What only the app does | Manual check |
| --- | --- | --- |
| OV-34 | Files dropped on the Overview tab (Tauri drag and drop; not in a browser) | Drag a file from Finder onto Overview: the card shows "Drop to add", the file lands in Added files. |
| OV-33, OV-36, SH-21 | The macOS file and folder pickers (the suites answer `plugin:dialog|open` themselves) | Click Choose…, Attach… and New project › Choose folder…: the macOS picker opens with its title; Cancel adds nothing. |
| VW-18, ST-19, ST-26 | Finder opening at the file or folder | Click Finder on a file, Open in Finder on Settings, Open folder in Finder in More: Finder shows that item. |
| VW-22, VW-24 | Real pictures and macOS Quick Look thumbnails (the preview sends a 1-pixel picture) | Open a .png and a .pptx: the picture and the first page show. |
| VW-23 | A real PDF in the frame (the preview's PDF is blank) | Open a PDF: its pages show and scroll. |
| VW-05, VW-06 | The file watcher noticing a change on disk | Open a file, change it in another editor: it reloads; with an edit open, the warning shows. |
| FP-01 | A path clicked in a real terminal (xterm's link provider sends `rinne-open-file`) | ⌘-click `src/x.ts:12` in a session's terminal: the file panel opens at line 12. |
| FP-04, FP-05, FP-06, VW-30, ST-10 | Claude Code connected through the editor link | Turn the editor link on, start a session, ask for an edit: the change waits in the panel; Accept writes it, Reject tells Claude Code no; Claude Code knows the selected lines. |
| ST-11 | Sessions writing notes without asking | Turn it on, ask a session to tick an item in tracker.md: no Inbox request; off again, it asks. |
| TK-01 to TK-11, OV-17 to OV-19 | Tasks really running in a terminal (exit codes, output, Stop) | Run a task from .vscode/tasks.json: output streams, Stop ends it, a failing task shows its exit code. |
| GT-15 to GT-19 | Real git: replaying on main, merging, the `gh` pull request | Update from main, Merge and Open pull request on a test repo: git log and GitHub show the result. |
| GT-11 to GT-13, SH-18 | Deleting a session's copy and branch | Discard a test session: its folder and `rinne/<name>` branch are gone. |
| GT-01, GT-02 | Sessions receiving the coordinate message | Ask two overlapping sessions to coordinate: each terminal shows the message. |
| ST-20, ST-27, SH-12 | Removing a project for real (notes to the Trash, copies deleted) | Remove a test project: it leaves the list, its notes are in the Trash, the repo is untouched. |
| ST-13 to ST-18, SH-07 | Schedules firing on time, webhooks | Make a schedule a minute ahead: it starts a session on time; History shows it. |
| SH-05, SH-08, SH-15 | Menu-bar shortcuts ⌘N and ⌘⇧G (⌘\ is checked by the suites) | Press ⌘N and ⌘⇧G with a project open: the new-session form and All live sessions open. |
