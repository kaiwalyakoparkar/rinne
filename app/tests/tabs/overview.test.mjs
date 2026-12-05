// Overview tab: .impeccable/plans/project-tabs/inventory-overview.md (OV-*) and the Tasks panel it holds (TK-*).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, card, control, gone, hidden, near, newSessionAsked, notCalled, openTab, preview, sawMsg, selectedTab, setup, shows, until } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags, opts) => openTab("Overview", flags, opts);
// The board by state: track chips on top ("All tracks 7"), track editing behind "Edit tracks" with a ··· menu per
// track, sessions as cards in four columns headed "Needs you 0", "Working 1", "Finished 4", "In main 2".
const chip = (page, name) => page.getByRole("button", { name, exact: true });
const editTracks = (page) => page.getByRole("button", { name: "Edit tracks" }).click();
/** Picks `item` in the ··· menu of `name` (a track, a session, a folder). */
async function menu(page, name, item) {
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

describe("tracks and their sessions", () => {
  test("OV-13, OV-10, OV-11, OV-12: track chips count their sessions; each card shows title, state, name, age and phase link", async () => {
    const page = await open();
    for (const c of ["All tracks 7", "src/upload/ 3", "Docs 0", "src/search/ 1", "No track 3"]) await shows(chip(page, c));
    assert.equal(await chip(page, "src/upload/ 3").getAttribute("title"), "Works in src/upload");
    await editTracks(page);
    for (const h of ["src/upload/", "Docs", "src/search/"]) await shows(page.getByRole("heading", { name: h, exact: true }));
    await shows(page.getByText("Works in src/upload"));
    await shows(near(page, "Docs", "No sessions yet."));
    const upload = page.getByRole("button", { name: /Upload crash on missing cache folder/ });
    assert.match(await upload.textContent(), /Working.*upload-bug.*1h.*src\/upload\/.*Phase 1: Read the code/);
    await shows(page.getByTitle("Started for Phase 1: Read the code"));
    await shows(page.getByRole("button", { name: /Retry busy-cache uploads.*Ready to merge.*cache-retry.*3d/ })); // stopped, with work not in main
    await shows(page.getByRole("button", { name: /Issue triage: #452.*In main/ })); // merged is listed, discarded is not
  });

  test("OV-13: a track chip shows only that track's sessions; a track with none says so", async () => {
    const page = await open();
    await chip(page, "No track 3").click();
    assert.equal(await chip(page, "No track 3").getAttribute("aria-pressed"), "true");
    await shows(page.getByRole("button", { name: /Update the config docs/ }));
    await hidden(page.getByRole("button", { name: /Upload crash on missing cache folder/ }));
    await chip(page, "Docs 0").click();
    await shows(page.getByText("No sessions in Docs yet."));
    await chip(page, "All tracks 7").click();
    await shows(page.getByRole("button", { name: /Upload crash on missing cache folder/ }));
  });

  test("board: four columns by state, in order; an empty column says so", async () => {
    const page = await open();
    for (const h of ["Needs you 0", "Working 1", "Finished 4", "In main 2"]) await shows(page.getByRole("heading", { name: h, exact: true }));
    await shows(card(page, "Needs you 0").getByText("Nothing needs you."));
    await shows(card(page, "Working 1").getByRole("button", { name: /Upload crash on missing cache folder/ }));
    const done = await card(page, "Finished 4").locator(".ov-title").allTextContents(); // Ready to merge first, then Finished
    assert.equal(done.at(-1), "issue-triage: #453 search fails when the file is over 2 GB");
    await shows(card(page, "In main 2").getByRole("button", { name: /Spike: stream uploads in chunks/ }));
    await hidden(page.getByRole("button", { name: "Open session" })); // nothing waits: no gold button
  });

  test("OV-12: a session waiting for approval says Needs you and gets the one gold Open session", async () => {
    const page = await open("waiting=upload-bug");
    await shows(page.getByRole("button", { name: /Upload crash on missing cache folder.*Needs you/ }));
    const go = card(page, "Needs you 1").getByRole("button", { name: "Open session", exact: true });
    assert.match(await go.getAttribute("class"), /btn--primary/);
    await go.click();
    await sawMsg(page, "open lantern--upload-bug");
    await shows(card(page, "Working 0").getByText("No session is working."));
  });

  test("OV-10: a session card opens that session, also from its ··· menu", async () => {
    const page = await open();
    await page.getByRole("button", { name: /Upload crash on missing cache folder/ }).click();
    await sawMsg(page, "open lantern--upload-bug");
    await menu(page, "docs-fix", "Open session");
    await sawMsg(page, "open lantern--docs-fix");
  });

  test("board: Review in Git on a session ready to merge opens the Git tab", async () => {
    const page = await open();
    await card(page, "Finished 4").getByRole("button", { name: "Review in Git" }).first().click();
    assert.equal(await selectedTab(page).textContent(), "Git");
    // That session's branch is the one picked (Git would pick upload-bug on its own).
    await shows(page.getByRole("button", { pressed: true, name: /Update the config docs/ }));
  });

  test("board: two sessions changing one file stay visible as an alert that leads to Git", async () => {
    const page = await open();
    const alert = page.getByRole("alert").filter({ hasText: "src/config/defaults.ts" });
    await shows(alert);
    assert.match(await alert.textContent(), /is changed by upload-bug and docs-fix\..*may hit a conflict/);
    await alert.getByRole("button", { name: "Review in Git" }).click();
    assert.equal(await selectedTab(page).textContent(), "Git");
  });

  test("board: a long column shows five cards and Show N more", async () => {
    const page = await open();
    for (const n of ["a1", "a2", "a3", "a4", "a5", "a6"]) await preview(page, (pv, x) => pv.addSession(x), n);
    const col = card(page, "Working 7");
    await shows(col);
    await until(async () => (await col.locator(".ov-card").count()) === 5, "the column does not stop at five cards");
    await col.getByRole("button", { name: "Show 2 more" }).click();
    assert.equal(await col.locator(".ov-card").count(), 7);
    await col.getByRole("button", { name: "Show fewer" }).click();
    assert.equal(await col.locator(".ov-card").count(), 5);
  });

  test("board: at 760 px the columns stack in order Needs you, Working, Finished, In main", async () => {
    const page = await open("", { width: 760 });
    const at = [];
    for (const h of ["Needs you 0", "Working 1", "Finished 4", "In main 2"]) at.push(await page.getByRole("heading", { name: h, exact: true }).boundingBox());
    assert.ok(at.every((b, i) => i === 0 || (b.y > at[i - 1].y && Math.abs(b.x - at[0].x) < 2)), JSON.stringify(at));
    await shows(page.getByRole("button", { name: "New session", exact: true }));
  });

  test("OV-09: New session starts in the track whose chip is picked", async () => {
    const page = await open();
    await chip(page, "Docs 0").click();
    await page.getByRole("button", { name: "New session", exact: true }).click();
    assert.deepEqual(await newSessionAsked(page), { track: "Docs" });
    await chip(page, "No track 3").click();
    await page.getByRole("button", { name: "New session", exact: true }).click();
    assert.deepEqual(await newSessionAsked(page), { track: "" });
  });

  test("OV-01, OV-02, OV-03, OV-04: New track makes a track; Cancel and Escape close the form", async () => {
    const page = await open();
    await editTracks(page);
    await page.getByRole("button", { name: "New track" }).click();
    const make = page.getByRole("button", { name: "Make track" });
    assert.ok(await make.isDisabled(), "Make track waits for a name");
    await page.getByLabel("Track name").fill("Uploads");
    await page.getByLabel("Folder in the repo (optional)").fill("src/x");
    await make.click();
    await called(page, "project_track", { slug, from: "", to: "Uploads", folder: "src/x" });
    await shows(page.getByRole("heading", { name: "Uploads", exact: true }));
    await shows(chip(page, "Uploads 0"));
    await gone(page.getByLabel("Track name"));
    await page.getByRole("button", { name: "New track" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await gone(page.getByLabel("Track name"));
    await page.getByRole("button", { name: "New track" }).click();
    await page.getByLabel("Track name").press("Escape");
    await gone(page.getByLabel("Track name"));
  });

  test("OV-03: a refused track keeps the form open and says why", async () => {
    const page = await open();
    await editTracks(page);
    await page.getByRole("button", { name: "New track" }).click();
    await page.getByLabel("Track name").fill("Docs");
    await page.getByRole("button", { name: "Make track" }).click();
    await sawMsg(page, "Could not save the track. There is a track named Docs already.");
    await shows(page.getByLabel("Track name"));
  });

  test("OV-05, OV-03: Edit renames a track", async () => {
    const page = await open();
    await editTracks(page);
    await menu(page, "Docs", "Edit");
    const name = page.getByLabel("Track name");
    assert.equal(await name.inputValue(), "Docs");
    await name.fill("Docs2");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await called(page, "project_track", { slug, from: "Docs", to: "Docs2", folder: "" });
    await shows(page.getByRole("heading", { name: "Docs2", exact: true }));
  });

  test("OV-06, OV-07, OV-08: Delete asks first; Keep keeps, Delete removes the track", async () => {
    const page = await open();
    await editTracks(page);
    await menu(page, "Docs", "Delete");
    await shows(page.getByText("Delete the track? Its sessions stay."));
    await page.getByRole("menuitem", { name: "Keep" }).click();
    await gone(page.getByText("Delete the track? Its sessions stay."));
    await notCalled(page, "project_track");
    await menu(page, "Docs", "Delete");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await called(page, "project_track", { slug, from: "Docs", to: "", folder: "" });
    await gone(page.getByRole("heading", { name: "Docs", exact: true }));
    await gone(chip(page, "Docs 0"));
  });
});

describe("tasks (.vscode/tasks.json)", () => {
  test("OV-14, OV-15, OV-16, OV-19, TK-01, TK-02, TK-03, TK-04, TK-05, TK-06, TK-08, TK-09, TK-10, TK-11: Run shows the exact command first, then runs and shows its output", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Tasks" }));
    await shows(page.getByText("From .vscode/tasks.json. They run in your own repo folder, only when you click."));
    await shows(page.getByTitle("npm 'run' 'test'"));
    await shows(page.getByText("It uses ${input:x}, which only VS Code can fill in."));
    await hidden(near(page, "deploy", "It uses ${input:x}, which only VS Code can fill in.").getByRole("button", { name: "Run" }));
    await control(page, "test", "Run").click();
    await called(page, "task_run", { slug, label: "test", accepted: null });
    const ask = page.getByRole("alert").filter({ hasText: "Run this command?" });
    await shows(ask);
    assert.match(await ask.textContent(), /npm 'run' 'test'\s*in \/Users\/you\/code\/lantern/);
    await ask.getByRole("button", { name: "Cancel" }).click();
    await gone(ask);
    await control(page, "test", "Run").click();
    await ask.getByRole("button", { name: "Run it" }).click();
    await called(page, "task_run", { slug, label: "test", accepted: "npm 'run' 'test'\n\nin /Users/you/code/lantern" });
    await gone(ask);
    await shows(page.getByText("Exit 1", { exact: true }));
    await called(page, "task_output", { slug, label: "test" });
    await shows(page.getByText("1 failing"));
    const hide = page.getByRole("button", { name: "Hide output" });
    assert.equal(await hide.getAttribute("aria-expanded"), "true");
    await hide.click();
    await gone(page.getByText("1 failing"));
    assert.equal(await page.getByRole("button", { name: "Output", exact: true }).getAttribute("aria-expanded"), "false");
  });

  test("OV-17, OV-18, OV-19, TK-03, TK-04, TK-07, TK-07b: a running task restarts, stops, and shows its live terminal", async () => {
    const page = await open("tasks=running");
    await shows(page.getByText("Running", { exact: true }));
    await control(page, "test", "Restart").click();
    await called(page, "task_run", { slug, label: "test", accepted: null });
    await hidden(page.getByText("Run this command?"));
    const hide = page.getByRole("button", { name: "Hide output" }); // a run opens its output
    await shows(hide);
    assert.equal(await hide.getAttribute("aria-expanded"), "true");
    const term = page.getByRole("textbox", { name: "Terminal input" }); // the embedded terminal (xterm)
    await term.waitFor({ state: "attached" });
    await hide.click();
    await term.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Output", exact: true }).click();
    await term.waitFor({ state: "attached" });
    await control(page, "test", "Stop").click();
    await called(page, "task_stop", { slug, label: "test" });
    await shows(page.getByText("Stopped", { exact: true }));
  });

  test("OV-14, TK-03, TK-11: a task that failed shows Exit 1 and what it printed", async () => {
    const page = await open("tasks=failed");
    await shows(page.getByText("Exit 1", { exact: true }));
    await page.getByRole("button", { name: "Output", exact: true }).click();
    await called(page, "task_output", { slug, label: "test" });
    await shows(page.getByText("1 failing"));
  });

  test("OV-14, TK-12: a tasks list that cannot be read shows the error", async () => {
    const page = await open("fail=task_list");
    await shows(page.getByRole("alert").filter({ hasText: "task_list failed in the preview." }));
  });

  test("TK-13: no tasks.json, no Tasks card", async () => {
    const page = await open("tasks=none");
    await shows(page.getByRole("heading", { name: "Todos" }));
    await hidden(page.getByRole("heading", { name: "Tasks" }));
  });

  test("OV-15: a run that fails says why", async () => {
    const page = await open("fail=task_run");
    await control(page, "test", "Run").click();
    await sawMsg(page, "Could not run test. task_run failed in the preview.");
  });
});

describe("plan, brief and memory", () => {
  test("OV-20: the plan card shows progress over all phases", async () => {
    const page = await open();
    const bar = page.getByRole("progressbar");
    await shows(bar);
    assert.deepEqual([await bar.getAttribute("aria-valuenow"), await bar.getAttribute("aria-valuemax")], ["1", "3"]);
    await shows(page.getByText("1/3", { exact: true }));
  });

  test("OV-21, OV-24: Brief opens the brief in an editor that saves it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Brief", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "brief.md" });
    await shows(dialog.getByText("We build lanterns."));
    await called(page, "project_open", { slug, at: "notes", rel: "brief.md" });
    await page.keyboard.press("Escape");
    await gone(dialog);
    await page.getByRole("button", { name: "Brief", exact: true }).click();
    await dialog.getByRole("button", { name: "Edit" }).click();
    const text = dialog.getByRole("textbox");
    await text.fill("# Brief\n\nWe build lamps.\n");
    await dialog.getByRole("button", { name: /^Save/ }).click();
    await called(page, "project_note_save", { slug, file: "brief.md", base: "# Brief\n\nWe build lanterns.\n", text: "# Brief\n\nWe build lamps.\n", force: false });
    await shows(dialog.getByRole("button", { name: "Edit" }));
    await dialog.getByRole("button", { name: "Close" }).click();
    await gone(dialog);
  });

  test("OV-22, OV-23: Memory (none yet) offers to make memory.md", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Memory (none yet)" }).click();
    const dialog = page.getByRole("dialog", { name: "memory.md" });
    await shows(dialog.getByText("memory.md is not there yet. Every session of this project is told about it once it is."));
    await dialog.getByRole("button", { name: "Make memory.md" }).click();
    await called(page, "project_note_save", { slug, file: "memory.md", base: null, text: "# Memory\n", force: false });
    await shows(dialog.getByRole("button", { name: "Edit" }));
    await dialog.getByRole("button", { name: "Close" }).click();
    await shows(page.getByRole("button", { name: "Memory", exact: true }));
  });
});

describe("todos", () => {
  test("OV-25, OV-26, OV-31: ticking a todo counts it done and strikes it through", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Todos 1 open" }));
    await page.getByRole("checkbox", { name: "Ask about the 2 GB limit" }).click();
    await called(page, "project_list_change", { slug, file: "todos.md", op: "tick", line: 2, expect: "Ask about the 2 GB limit", value: "" });
    await shows(page.getByRole("heading", { name: "Todos 0 open" }));
    assert.ok(await page.getByRole("checkbox", { name: "Ask about the 2 GB limit" }).isChecked());
    const style = await page.getByText("Ask about the 2 GB limit", { exact: true }).evaluate((e) => getComputedStyle(e).textDecorationLine);
    assert.equal(style, "line-through");
  });

  test("OV-27, OV-28: Edit changes a todo; Escape and a blank text change nothing", async () => {
    const page = await open();
    const todo = "Ask about the 2 GB limit";
    await page.getByText(todo, { exact: true }).hover({ position: { x: 4, y: 4 } }); // its start: Edit and Remove show over its end
    await control(page, todo, "Edit").click();
    const input = page.getByRole("textbox", { name: "Edit item" });
    assert.equal(await input.inputValue(), todo);
    await input.press("Escape");
    await gone(input);
    await control(page, todo, "Edit").click();
    await input.fill("   ");
    await input.press("Enter");
    await shows(input);
    await notCalled(page, "project_list_change");
    await input.fill("Ask about the 4 GB limit");
    await input.press("Enter");
    await called(page, "project_list_change", { slug, file: "todos.md", op: "edit", line: 2, expect: todo, value: "Ask about the 4 GB limit" });
    await shows(page.getByText("Ask about the 4 GB limit", { exact: true }));
  });

  test("OV-29: Remove deletes a todo without asking", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Remove Ask about the 2 GB limit" }).click();
    await called(page, "project_list_change", { slug, file: "todos.md", op: "remove", line: 2, expect: "Ask about the 2 GB limit", value: "" });
    await gone(page.getByText("Ask about the 2 GB limit", { exact: true }));
  });

  test("OV-30: Add a todo (Add waits for text, the box clears after)", async () => {
    const page = await open();
    const input = page.getByRole("textbox", { name: "Add a todo" });
    const add = page.getByRole("button", { name: "Add", exact: true });
    assert.ok(await add.isDisabled());
    await input.fill("   ");
    assert.ok(await add.isDisabled());
    await input.fill("Ship it");
    await add.click();
    await called(page, "project_list_change", { slug, file: "todos.md", op: "add", line: null, expect: "", value: "Ship it" });
    await shows(page.getByText("Ship it", { exact: true }));
    assert.equal(await input.inputValue(), "");
  });

  test("OV-30: a refused change keeps the text and says why", async () => {
    const page = await open("fail=project_list_change");
    const input = page.getByRole("textbox", { name: "Add a todo" });
    await input.fill("Ship it");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await sawMsg(page, "Could not change the todos. project_list_change failed in the preview.");
    assert.equal(await input.inputValue(), "Ship it");
  });
});

describe("files and folders", () => {
  test("OV-32, FI-17: a recent file opens on the Files tab, in the copy it changed in", async () => {
    const page = await open();
    await shows(page.getByRole("button", { name: /src\/upload\/chunk\.ts.*upload-bug · 10m/ }));
    await shows(page.getByRole("button", { name: /README\.md.*repo · 1h/ }));
    await page.getByTitle("session:upload-bug · src/upload/chunk.ts").click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File src/upload/chunk.ts" }));
    assert.equal(await page.getByLabel("Whose files").inputValue(), "session:upload-bug");
  });

  test("OV-35: an added file opens on the Files tab, from the project's notes", async () => {
    const page = await open();
    await page.getByRole("button", { name: "spec.pdf", exact: true }).click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File added-files/spec.pdf" }));
    assert.equal(await page.getByLabel("Whose files").inputValue(), "notes");
  });

  test("OV-33: Choose… copies the picked file into the project", async () => {
    const page = await open();
    await shows(page.getByText("Drop files on this page, or choose them. Sessions can read the copies."));
    await page.getByRole("button", { name: "Choose…" }).click();
    const pick = await called(page, "plugin:dialog|open");
    assert.equal(pick.options.directory, false);
    await called(page, "project_add_file", { slug, path: "/Users/you/Downloads/notes.txt" });
    await shows(page.getByRole("button", { name: "notes.txt", exact: true }));
  });

  test("OV-33: a cancelled picker adds nothing; a refused file says why", async () => {
    const page = await open("pick=");
    await page.getByRole("button", { name: "Choose…" }).click();
    await called(page, "plugin:dialog|open");
    await page.waitForTimeout(300);
    await notCalled(page, "project_add_file");
    await page.evaluate(() => { window.__preview.pick = "/Users/you/code/lantern/.env"; });
    await page.getByRole("button", { name: "Choose…" }).click();
    await sawMsg(page, "Could not add .env. .env usually holds passwords, so it is not added.");
  });

  test("OV-36, OV-37, OV-38, OV-39: attach a folder, see its git state, remove folders", async () => {
    const page = await open();
    await shows(page.getByText("dev · 1 not committed"));
    await shows(page.getByTitle("Has changes that are not committed"));
    await shows(page.getByTitle("/Users/you/code/harbor"));
    await page.getByRole("button", { name: "Attach…" }).click();
    const pick = await called(page, "plugin:dialog|open");
    assert.equal(pick.options.directory, true);
    await called(page, "project_attach", { slug, path: "/Users/you/code/shared-lib" });
    await shows(page.getByTitle("/Users/you/code/shared-lib"));
    await menu(page, "harbor", "Remove"); // in the ··· menu, which says first that the folder itself stays
    await shows(page.getByText("Remove harbor from this project? The folder itself stays."));
    await notCalled(page, "project_unattach");
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
    await called(page, "project_unattach", { slug, path: "/Users/you/code/harbor" });
    await gone(page.getByTitle("/Users/you/code/harbor"));
    await shows(page.getByTitle("/Users/you/code/shared-lib"));
    await menu(page, "shared-lib", "Remove");
    await shows(page.getByText("Remove shared-lib from this project? The folder itself stays."));
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
    await shows(page.getByText("Other folders new sessions may read. Changes there wait for your approval."));
  });

  test("OV-36, OV-37: a refused folder says why; a folder that is not a repo says so", async () => {
    const page = await open("pick=/Users/you/code/lantern");
    await page.getByRole("button", { name: "Attach…" }).click();
    await sawMsg(page, "Could not attach the folder. That is the project's own repo.");
    await page.evaluate(() => { window.__preview.pick = "/Users/you/code/plain-notes"; });
    await page.getByRole("button", { name: "Attach…" }).click();
    await called(page, "project_attach", { slug, path: "/Users/you/code/plain-notes" });
    await shows(page.getByText("Not a git repository"));
  });
});

describe("states", () => {
  test("OV states: an empty project explains each card and offers one New session", async () => {
    const page = await open("empty");
    await shows(page.getByRole("heading", { name: "No sessions yet", exact: true }));
    await shows(page.getByText(/^A session is Claude Code working in its own copy of the repo/));
    await hidden(page.getByRole("heading", { name: "Working 0" })); // no empty board
    await hidden(page.getByRole("group", { name: "Tracks" })); // no chips without tracks
    const go = page.getByRole("button", { name: "New session", exact: true });
    assert.equal(await go.count(), 1);
    await go.click();
    assert.deepEqual(await newSessionAsked(page), { track: "" });
    await shows(page.getByText("No plan yet. Make one on the Plan tab."));
    await shows(page.getByRole("heading", { name: "Todos 0 open" }));
    await shows(page.getByText("No changed files."));
    await shows(page.getByRole("button", { name: "Brief (none yet)" }));
    await shows(page.getByText("Other folders new sessions may read. Changes there wait for your approval."));
    await hidden(page.getByRole("heading", { name: "Tasks" }));
    await hidden(page.getByRole("progressbar"));
  });

  test("OV loading and read error: Loading… until the project is read; a failed read says why", async () => {
    const page = await open("hang=project_read");
    await shows(page.getByText("Loading…"));
    const bad = await open("fail=project_read");
    await sawMsg(bad, "Could not read the project. project_read failed in the preview.");
    await shows(bad.getByText("Loading…"));
  });
});
