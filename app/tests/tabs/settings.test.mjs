// Settings tab and the project page around the tabs: .impeccable/plans/project-tabs/inventory-settings-shell.md
// (ST-* settings and the project's More menu, SH-* the shell of the Sessions page, TK-14 Tasks from the menu).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { banner, called, callsOf, card, gone, goTab, hidden, notCalled, openShell, openTab, sawMsg, selectedTab, setup, shows, until } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags) => openTab("Settings", flags);
const section = (page, name) => card(page, name);
// The project's state is a word on a chip in the State row (before the redesign it was a card's heading).
const state = (page, word) => section(page, "State").getByText(word, { exact: true });
const schedule = (page, name) => page.locator(".sc-row", { has: page.getByText(name, { exact: true }) });
const menu = async (page, item) => { await page.getByRole("button", { name: "More", exact: true }).click(); await page.getByRole("menuitem", { name: item }).click(); };
const projects = (page) => page.getByRole("complementary", { name: "Projects" });
const WIDE = { width: 1500, height: 900 }; // below 1440 the projects list folds to icons

describe("settings", () => {
  test("ST-01: the name in Rinne saves; Save waits for a change", async () => {
    const page = await open();
    const name = page.getByRole("textbox", { name: "Project name in Rinne" });
    const save = section(page, "Name").getByRole("button", { name: "Save" });
    assert.equal(await name.inputValue(), "Lantern");
    assert.equal(await name.getAttribute("placeholder"), slug);
    assert.ok(await save.isDisabled());
    await name.fill("Lantern lights");
    await save.click();
    await called(page, "project_label", { slug, label: "Lantern lights" });
    await until(() => save.isDisabled(), "Save waits again");
    await shows(section(page, "Name").getByRole("status").filter({ hasText: "Saved" })); // said where it was changed
    assert.equal(await name.inputValue(), "Lantern lights");
    await name.fill("");
    await name.press("Enter");
    await called(page, "project_label", { slug, label: "" });
  });

  test("ST-01: a refused name says why", async () => {
    const page = await open("fail=project_label");
    await page.getByRole("textbox", { name: "Project name in Rinne" }).fill("X");
    await page.getByRole("textbox", { name: "Project name in Rinne" }).press("Enter");
    await sawMsg(page, "Could not rename the project. project_label failed in the preview.");
  });

  test("ST-02, ST-03: snooze for an hour, then Wake now", async () => {
    const page = await open();
    const t0 = Date.now();
    await page.getByRole("button", { name: "1 hour" }).click();
    const { until: at } = await called(page, "project_snooze", { slug });
    assert.ok(at >= t0 + 3600e3 - 5000 && at <= Date.now() + 3600e3 + 5000, `snoozed until ${at}`);
    await shows(state(page, "Snoozed"));
    await shows(page.getByText(/^Hidden from the active projects until .+\. Its sessions keep running\.$/));
    await hidden(page.getByRole("button", { name: "3 hours" }));
    await page.getByRole("button", { name: "Wake now" }).click();
    await called(page, "project_snooze", { slug, until: 0 });
    await shows(state(page, "Active"));
  });

  test("ST-02: Tomorrow 9:00 and Next Monday 9:00 are at 9:00", async () => {
    const page = await open();
    for (const name of ["Tomorrow 9:00", "Next Monday 9:00"]) {
      await page.getByRole("button", { name }).click();
      const at = (await callsOf(page, "project_snooze")).at(-1).until;
      const d = await page.evaluate((ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getDay()]; }, at);
      assert.deepEqual(d.slice(0, 2), [9, 0], name);
      if (name.startsWith("Next Monday")) assert.equal(d[2], 1);
      await page.getByRole("button", { name: "Wake now" }).click();
      await shows(state(page, "Active"));
    }
  });

  test("ST-05: snooze until a time you pick; a time gone by is refused", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Until…" }).click(); // the time field opens on demand
    const until = page.getByLabel("Until");
    const snooze = page.getByRole("button", { name: "Snooze", exact: true });
    await until.fill("2020-01-01T09:00");
    assert.ok(await snooze.isDisabled());
    await shows(page.getByText("Pick a time that is still to come."));
    await until.fill("2030-01-01T09:00");
    await snooze.click();
    const want = await page.evaluate(() => new Date("2030-01-01T09:00").getTime());
    await called(page, "project_snooze", { slug, until: want });
    await shows(state(page, "Snoozed"));
  });

  test("ST-04: Mark done, then Mark active", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Mark done" }).click();
    await called(page, "project_done", { slug, done: true });
    await shows(state(page, "Done"));
    await shows(page.getByText("It is out of the active projects until you mark it active."));
    await hidden(page.getByRole("button", { name: "1 hour" }));
    await page.getByRole("button", { name: "Mark active" }).click();
    await called(page, "project_done", { slug, done: false });
    await shows(state(page, "Active"));
  });

  test("ST-06: the five notes open; one not made yet says so", async () => {
    const page = await open();
    await shows(page.getByText("/Users/you/Rinne/workspaces/lantern/project", { exact: true }));
    await page.getByRole("button", { name: "brief.md", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "brief.md" });
    await shows(dialog.getByText("We build lanterns."));
    await called(page, "project_open", { slug, at: "notes", rel: "brief.md" });
    await dialog.getByRole("button", { name: "Close" }).click();
    await gone(dialog);
    await page.getByRole("button", { name: "memory.md (none yet)" }).click();
    await shows(page.getByRole("dialog", { name: "memory.md" }).getByText("memory.md is not there yet. Every session of this project is told about it once it is."));
  });

  test("ST-07: a template adds only the notes the project does not have", async () => {
    const full = await open();
    await shows(full.getByRole("button", { name: "Nothing to add" }));
    assert.ok(await full.getByRole("button", { name: "Nothing to add" }).isDisabled());
    const page = await open("empty");
    const add = page.getByRole("button", { name: "Add brief.md, plan.md, todos.md" });
    await add.click();
    await called(page, "template_apply", { slug, name: "Starter" });
    await shows(section(page, "Templates").getByRole("status").filter({ hasText: "Added brief.md, plan.md, todos.md." }));
    await shows(page.getByRole("button", { name: "brief.md", exact: true }));
    await page.getByRole("combobox", { name: "Template" }).selectOption({ label: "Web app · brief.md, todos.md" });
    await shows(page.getByRole("button", { name: "Nothing to add" }));
  });

  test("ST-07: a template that cannot be used says why", async () => {
    const page = await open("empty&fail=template_apply");
    await page.getByRole("button", { name: "Add brief.md, plan.md, todos.md" }).click();
    await sawMsg(page, "Could not use the template. template_apply failed in the preview.");
  });

  test("ST-08: Save as template keeps this project's notes as a template", async () => {
    const page = await open();
    const name = page.getByRole("textbox", { name: "New template name" });
    const save = page.getByRole("button", { name: "Save as template" });
    assert.ok(await save.isDisabled());
    await name.fill("Mine");
    await save.click();
    await called(page, "template_save", { slug, name: "Mine" });
    await shows(page.getByRole("status").filter({ hasText: "Saved “Mine” with brief.md, plan.md, tracker.md, todos.md." }));
    assert.equal(await name.inputValue(), "");
    await shows(page.getByRole("button", { name: "Remove template Mine" }));
    const empty = await open("empty");
    await empty.getByRole("textbox", { name: "New template name" }).fill("Mine");
    const none = empty.getByRole("button", { name: "Save as template" });
    assert.ok(await none.isDisabled());
    assert.equal(await none.getAttribute("title"), "This project has no notes yet");
  });

  test("ST-09: Remove a template asks first; Keep keeps it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Remove template Web app" }).click();
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await shows(page.getByRole("button", { name: "Remove template Web app" }));
    await notCalled(page, "template_trash");
    await page.getByRole("button", { name: "Remove template Web app" }).click();
    await section(page, "Templates").getByRole("button", { name: "Move to Trash" }).click();
    await called(page, "template_trash", { name: "Web app" });
    await gone(page.getByText("Web app · brief.md, todos.md", { exact: true }));
    assert.deepEqual(await page.getByRole("combobox", { name: "Template" }).locator("option").allTextContents(), ["Starter (built in) · brief.md, plan.md, todos.md"]);
  });

  test("ST-10, ST-11: the editor link and notes without asking switch on and off", async () => {
    const page = await open();
    const ide = page.getByRole("checkbox", { name: "Let Claude Code use Rinne as its editor" });
    const free = page.getByRole("checkbox", { name: "Let sessions update plan, tracker, todos and memory without asking" });
    assert.equal(await ide.isChecked(), false);
    await ide.click();
    await called(page, "project_ide", { slug, on: true });
    await until(() => ide.isChecked(), "editor link on");
    assert.equal(await free.isChecked(), false);
    await free.click();
    await called(page, "project_free_notes", { slug, on: true });
    await until(() => free.isChecked(), "notes without asking on");
    await free.click();
    await called(page, "project_free_notes", { slug, on: false });
    await until(async () => !(await free.isChecked()), "notes without asking off");
  });

  test("ST-10: a setting that cannot change says why", async () => {
    const page = await open("fail=project_ide");
    await page.getByRole("checkbox", { name: "Let Claude Code use Rinne as its editor" }).click();
    await sawMsg(page, "Could not change the setting. project_ide failed in the preview.");
  });

  test("ST-14: a schedule's switch turns it off and on", async () => {
    const page = await open();
    await shows(section(page, "Schedules").getByText("2 of 2 on", { exact: true }));
    await page.getByRole("switch", { name: "Watch the build is on" }).click();
    await until(async () => (await callsOf(page, "schedule_save")).some((a) => a.schedule.id === "s2" && a.schedule.on === false), "schedule_save with on: false");
    await shows(page.getByRole("switch", { name: "Watch the build is off" }));
    await shows(section(page, "Schedules").getByText("1 of 2 on", { exact: true }));
    await page.getByRole("switch", { name: "Watch the build is off" }).click();
    await shows(page.getByRole("switch", { name: "Watch the build is on" }));
  });

  test("ST-15: Run now starts it and says how it went", async () => {
    const page = await open();
    const row = schedule(page, "Watch the build");
    await row.getByRole("button", { name: "Run now" }).click();
    await called(page, "schedule_run", { id: "s2" });
    await shows(row.getByRole("status").filter({ hasText: /^Started\./ }));
  });

  test("ST-15: Starting… while it starts; a run that fails says why", async () => {
    const page = await open("hang=schedule_run");
    const row = schedule(page, "Watch the build");
    await row.getByRole("button", { name: "Run now" }).click();
    await shows(row.getByRole("button", { name: "Starting…" }));
    assert.ok(await row.getByRole("button", { name: "Starting…" }).isDisabled());
    const bad = await open("fail=schedule_run");
    await schedule(bad, "Watch the build").getByRole("button", { name: "Run now" }).click();
    await sawMsg(bad, "Could not run Watch the build. schedule_run failed in the preview.");
  });

  test("ST-16: History shows the runs, kept runs are counted", async () => {
    const page = await open();
    const row = schedule(page, "Morning issue check");
    await shows(row.getByText("2 older runs were kept"));
    const history = row.getByRole("button", { name: "History" });
    await history.click();
    assert.equal(await history.getAttribute("aria-expanded"), "true");
    await called(page, "schedule_history", { id: "s1" });
    await shows(row.getByRole("table"));
    await shows(row.getByText("Rinne was closed or the Mac was asleep at that time."));
    await history.click();
    await gone(row.getByRole("table"));
  });

  test("ST-17: Edit opens the schedule; Save keeps the change", async () => {
    const page = await open();
    await schedule(page, "Watch the build").getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit schedule" });
    const task = dialog.getByRole("textbox", { name: "What it asks, in full" });
    assert.equal(await task.inputValue(), "Check CI.");
    await task.fill("Check CI and say what broke.");
    await dialog.getByRole("button", { name: /^Save/ }).click();
    await until(async () => (await callsOf(page, "schedule_save")).some((a) => a.schedule.id === "s2" && a.schedule.prompt === "Check CI and say what broke."), "schedule_save with the new prompt");
    await gone(dialog);
  });

  test("ST-13: New schedule for this project; with none, it says so", async () => {
    const page = await open();
    await section(page, "Schedules").getByRole("button", { name: "New schedule" }).click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    const create = dialog.getByRole("button", { name: /^Create schedule/ });
    assert.ok(await create.isDisabled(), "waits for a task");
    await dialog.getByRole("textbox", { name: "What it asks, in full" }).fill("Sum up yesterday's commits.");
    await create.click();
    await until(async () => (await callsOf(page, "schedule_save")).some((a) => a.schedule.prompt === "Sum up yesterday's commits." && a.schedule.target.kind === "project" && a.schedule.target.slug === slug), "schedule_save for lantern");
    await gone(dialog);
    const empty = await open("empty");
    await shows(empty.getByText("No schedules yet. Make one to run a prompt here at set times."));
    await empty.getByRole("button", { name: "New schedule" }).click();
    await empty.getByRole("dialog", { name: "New schedule" }).getByRole("button", { name: "Close" }).click();
    await gone(empty.getByRole("dialog", { name: "New schedule" }));
  });

  test("ST-18: Delete asks first (it names the webhook); Keep it keeps it; Delete schedule deletes", async () => {
    const page = await open();
    const hook = schedule(page, "Morning issue check");
    await hook.getByRole("button", { name: "Delete" }).click();
    await shows(hook.getByRole("alert").filter({ hasText: "Delete Morning issue check? It stops running and its webhook address stops working." }));
    await hook.getByRole("button", { name: "Keep it" }).click();
    await gone(hook.getByRole("alert"));
    const row = schedule(page, "Watch the build");
    await row.getByRole("button", { name: "Delete" }).click();
    await shows(row.getByRole("alert").filter({ hasText: "Delete Watch the build? It stops running. Sessions it started stay, and so does its history in the calendar." }));
    await row.getByRole("button", { name: "Delete schedule" }).click();
    await called(page, "schedule_delete", { id: "s2" });
    await gone(page.getByText("Watch the build", { exact: true }));
  });

  test("ST-19: Open in Finder shows the repo folder", async () => {
    const page = await open();
    await shows(section(page, "Folder").getByText("/Users/you/code/lantern"));
    await page.getByRole("button", { name: "Open in Finder" }).click();
    await called(page, "project_finder", { slug, at: "repo", rel: "" });
  });

  test("ST-20: Remove project asks first; with active sessions it is refused; Keep it keeps it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Remove project…" }).click();
    await page.getByRole("button", { name: "Keep it" }).click();
    await shows(page.getByRole("button", { name: "Remove project…" }));
    await notCalled(page, "project_remove");
    await page.getByRole("button", { name: "Remove project…" }).click();
    await page.getByRole("button", { name: "Remove lantern" }).click();
    await called(page, "project_remove", { slug });
    await sawMsg(page, "Could not remove the project. Still active here: ");
    const empty = await open("empty");
    await empty.getByRole("button", { name: "Remove project…" }).click();
    await empty.getByRole("button", { name: "Remove lantern" }).click();
    await sawMsg(empty, "removed lantern"); // onRemoved
  });

  test("ST-01..ST-20: Loading… until the project is read", async () => {
    const page = await open("hang=project_read");
    await shows(page.getByText("Loading…"));
  });
});

describe("the project page around the tabs", () => {
  test("SH-01, SH-02, SH-03: a tab opens; its tab again or Back to sessions goes back to the sessions", async () => {
    const page = await openShell();
    const tabs = page.getByRole("tablist", { name: "Project" }).getByRole("tab");
    assert.deepEqual(await tabs.allTextContents(), ["Overview", "Plan", "Files", "Git", "Settings"]);
    assert.ok(await tabs.first().getAttribute("title"), "a tab says what it holds");
    await goTab(page, "Plan");
    await shows(page.getByRole("heading", { name: "Plan", level: 1 }));
    await hidden(page.getByRole("region", { name: "Sessions" }));
    await page.getByRole("tab", { name: "Plan" }).click();
    await shows(page.getByRole("region", { name: "Sessions" }));
    assert.equal(await page.getByRole("tablist", { name: "Project" }).getByRole("tab", { selected: true }).count(), 0);
    await goTab(page, "Git");
    await page.getByRole("button", { name: /Back to sessions$/ }).click();
    await shows(page.getByRole("region", { name: "Sessions" }));
    await hidden(page.getByRole("button", { name: /Back to sessions$/ }));
  });

  test("SH-04, SH-19: the header names the picked project; a project in the list picks it and leaves a tab", async () => {
    const page = await openShell();
    assert.equal(await page.getByRole("banner").getByText("Lantern", { exact: true }).getAttribute("title"), "/Users/you/code/lantern · main");
    assert.equal(await projects(page).getByRole("button", { name: "Lantern" }).getAttribute("aria-current"), "true");
    await goTab(page, "Settings");
    await projects(page).getByRole("button", { name: "harbor" }).click();
    assert.equal(await projects(page).getByRole("button", { name: "harbor" }).getAttribute("aria-current"), "true");
    await shows(page.getByRole("banner").getByText("harbor", { exact: true }));
    await shows(page.getByRole("region", { name: "Sessions" }));
  });

  test("SH-05: New session opens the new-session form for this project", async () => {
    const page = await openShell();
    await page.getByRole("button", { name: "New session ⌘N" }).click();
    const form = page.getByRole("dialog", { name: "New session in lantern" });
    const start = form.getByRole("button", { name: "Start session" });
    assert.ok(await start.isDisabled());
    await form.getByRole("textbox", { name: "Name" }).fill("my-task");
    await start.click();
    await called(page, "session_new", { name: "my-task" });
  });

  test("SH-06, SH-10: More lists what you can do with the project", async () => {
    const page = await openShell();
    const more = page.getByRole("button", { name: "More", exact: true });
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await page.getByRole("menu").getByRole("menuitem").allTextContents(), ["Schedules", "All live sessions ⌘⇧G", "Tasks", "Rename", "Snooze ▸", "Mark done", "Open folder in Finder", "Remove project"]);
    assert.equal(await page.getByRole("menuitem", { name: "Schedules" }).getAttribute("title"), "Start sessions in lantern at set times");
    await page.getByRole("menuitem", { name: "Snooze ▸" }).click();
    assert.deepEqual((await page.getByRole("menu").getByRole("menuitem").allTextContents()).slice(4, 9).map((s) => s.trim()), ["Snooze until ▾", "1 hour", "3 hours", "Tomorrow 9:00", "Next Monday 9:00"]);
  });

  test("SH-07, SH-13: Schedules makes a schedule for this project and leaves a note you can dismiss", async () => {
    const page = await openShell();
    await menu(page, "Schedules");
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await dialog.getByRole("textbox", { name: "What it asks, in full" }).fill("Look at new issues.");
    await dialog.getByRole("button", { name: /^Create schedule/ }).click();
    await until(async () => (await callsOf(page, "schedule_save")).some((a) => a.schedule.target.slug === slug && a.schedule.prompt === "Look at new issues."), "schedule_save for lantern");
    await shows(page.getByText("Schedule saved. See and change it on the Schedules page."));
    await page.getByRole("button", { name: "Dismiss note" }).click();
    await gone(page.getByText("Schedule saved. See and change it on the Schedules page."));
  });

  test("SH-08: All live sessions opens the live sessions overlay", async () => {
    const page = await openShell();
    await menu(page, "All live sessions ⌘⇧G");
    const dialog = page.getByRole("dialog", { name: "All live sessions" });
    await shows(dialog.getByRole("button", { name: /^Upload crash on missing cache folder/ }));
    await dialog.getByRole("button", { name: "Close" }).click();
    await gone(dialog);
  });

  test("SH-09, TK-14: Tasks opens the repo's tasks", async () => {
    const page = await openShell();
    await menu(page, "Tasks");
    const dialog = page.getByRole("dialog", { name: "Tasks of Lantern" });
    // With tasks the dialog says where they come from; the line for a repo without tasks.json is not shown.
    await shows(dialog.getByText("From .vscode/tasks.json. They run in your own repo folder, only when you click."));
    await called(page, "task_list", { slug });
    await shows(dialog.getByRole("button", { name: "Run" }));
    await page.keyboard.press("Escape");
    await gone(dialog);
  });

  test("ST-21, SH-11: Rename names the project in Rinne; its folder name clears the name", async () => {
    const page = await openShell();
    await menu(page, "Rename");
    const dialog = page.getByRole("dialog", { name: "Rename Lantern" });
    const name = dialog.getByRole("textbox", { name: "Name" });
    assert.equal(await name.inputValue(), "Lantern");
    await shows(dialog.getByText("Only what Rinne shows. The folder and its branches keep theirs. Empty = the folder’s name."));
    await name.fill("Lamp");
    await dialog.getByRole("button", { name: "Save" }).click();
    await called(page, "project_label", { slug, label: "Lamp" });
    await shows(page.getByRole("banner").getByText("Lamp", { exact: true }));
    await menu(page, "Rename");
    await page.getByRole("dialog", { name: "Rename Lamp" }).getByRole("textbox", { name: "Name" }).fill("lantern");
    await page.getByRole("dialog", { name: "Rename Lamp" }).getByRole("button", { name: "Save" }).click();
    await called(page, "project_label", { slug, label: "" });
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await gone(page.getByRole("dialog"));
  });

  test("ST-23, ST-24, ST-22: Snooze from the menu moves the project to Snoozed; Wake now brings it back", async () => {
    const page = await openShell("", WIDE);
    await shows(projects(page).getByRole("button", { name: "▸ Snoozed · 1" }));
    await menu(page, "Snooze ▸");
    await page.getByRole("menuitem", { name: "1 hour" }).click();
    const { until: at } = await called(page, "project_snooze", { slug });
    assert.ok(at > Date.now() + 3500e3);
    await shows(projects(page).getByRole("button", { name: "▸ Snoozed · 2" }));
    await menu(page, "Wake now");
    await called(page, "project_snooze", { slug, until: 0 });
    await shows(projects(page).getByRole("button", { name: "▸ Snoozed · 1" }));
  });

  test("ST-25: Mark done from the menu, then Mark active", async () => {
    const page = await openShell("", WIDE);
    await menu(page, "Mark done");
    await called(page, "project_done", { slug, done: true });
    await shows(projects(page).getByRole("button", { name: /^▸ Done · \d+$/ }));
    await menu(page, "Mark active");
    await called(page, "project_done", { slug, done: false });
  });

  test("ST-26: Open folder in Finder", async () => {
    const page = await openShell();
    await menu(page, "Open folder in Finder");
    await called(page, "project_finder", { slug, at: "repo", rel: "" });
  });

  test("ST-27, SH-12: Remove project asks first; refused while sessions are active; another project goes", async () => {
    const page = await openShell();
    await menu(page, "Remove project");
    const ask = page.getByRole("alert").filter({ hasText: "Remove Lantern from Rinne?" });
    await shows(ask);
    await ask.getByRole("button", { name: "Keep it" }).click();
    await gone(ask);
    await menu(page, "Remove project");
    await ask.getByRole("button", { name: "Remove from Rinne" }).click();
    await called(page, "project_remove", { slug });
    await shows(banner(page).filter({ hasText: "Could not remove the project. Still active here: " }));
    await projects(page).getByRole("button", { name: "harbor" }).click();
    await menu(page, "Remove project");
    await page.getByRole("alert").filter({ hasText: "Remove harbor from Rinne?" }).getByRole("button", { name: "Remove from Rinne" }).click();
    await called(page, "project_remove", { slug: "harbor" });
    await gone(projects(page).getByRole("button", { name: "harbor" }));
  });

  test("SH-14: Changed elsewhere names the files two sessions change; See files opens Git", async () => {
    const page = await openShell();
    await shows(page.getByText("src/config/defaults.ts · upload-bug, docs-fix"));
    await page.getByRole("button", { name: "See files" }).click();
    assert.equal(await selectedTab(page).textContent(), "Git");
    await shows(page.getByRole("heading", { name: "Session branches" }));
  });

  test("SH-15: Hide sessions list and ⌘\\ hide and show the list", async () => {
    const page = await openShell();
    const hide = page.getByRole("button", { name: "Hide sessions list" });
    assert.equal(await hide.getAttribute("title"), "Hide sessions list · ⌘\\");
    await hide.click();
    await hidden(page.getByRole("region", { name: "Sessions" }));
    assert.equal(await page.getByRole("button", { name: "Show sessions list" }).getAttribute("aria-expanded"), "false");
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Meta+Backslash");
    await shows(page.getByRole("region", { name: "Sessions" }));
    await goTab(page, "Overview");
    await hidden(page.getByRole("button", { name: "Hide sessions list" }));
  });

  test("SH-16: a path clicked in a terminal opens in the file panel beside the sessions", async () => {
    const page = await openShell();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("rinne-open-file", { detail: { term: "lantern--upload-bug", text: "src/upload/chunk.ts", line: 120 } })));
    const panel = page.getByRole("complementary", { name: "File from the terminal" });
    await shows(panel.getByRole("region", { name: "File src/upload/chunk.ts" }));
    await panel.getByRole("button", { name: "Close file" }).click();
    await gone(panel);
  });

  test("SH-17: a file on the Git tab opens on the Files tab", async () => {
    const page = await openShell();
    await goTab(page, "Git");
    await card(page, "lantern").getByRole("button", { name: /README\.md/ }).click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File README.md" }));
  });

  test("SH-18: Discard… on a session's menu opens its question on the Git tab", async () => {
    const page = await openShell();
    await page.getByRole("button", { name: /^Retry busy-cache uploads/ }).hover(); // the row's ⋯ shows on hover
    await page.getByRole("button", { name: "More for cache-retry" }).click();
    await page.getByRole("menuitem", { name: "Discard…" }).click();
    assert.equal(await selectedTab(page).textContent(), "Git");
    const ask = page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy and its branch" });
    await shows(ask);
    await page.getByRole("button", { name: "Delete copy and branch" }).click();
    await called(page, "session_discard", { slug, name: "cache-retry" });
  });

  test("ST-12: All schedules opens the Schedules page", async () => {
    const page = await openShell();
    await goTab(page, "Settings");
    await page.getByRole("button", { name: "All schedules" }).click();
    await shows(page.getByRole("heading", { name: "Schedules", level: 1 }));
  });

  test("SH-20: search the projects; fold the list; New project opens the form", async () => {
    const page = await openShell("", WIDE);
    await page.getByRole("textbox", { name: "Search projects" }).fill("harb");
    await shows(projects(page).getByRole("button", { name: /^harbor/ }));
    await hidden(projects(page).getByRole("button", { name: /^Lantern/ }));
    await page.getByRole("textbox", { name: "Search projects" }).fill("");
    await projects(page).getByRole("button", { name: "Hide projects" }).click();
    await hidden(page.getByRole("textbox", { name: "Search projects" }));
    await projects(page).getByRole("button", { name: "Show projects" }).click();
    await shows(page.getByRole("textbox", { name: "Search projects" }));
    await projects(page).getByRole("button", { name: "New project" }).click();
    await shows(page.getByRole("button", { name: "Choose folder…" }));
  });

  test("SH-21: New project from a git folder (typed, with starter notes)", async () => {
    const page = await openShell();
    await projects(page).getByRole("button", { name: "New project" }).click();
    await page.getByRole("combobox", { name: "Starter notes" }).selectOption("Starter");
    await page.getByPlaceholder("/path/to/repo").fill("/Users/you/code/shared-lib");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await called(page, "workspace_add", { repo: "/Users/you/code/shared-lib" });
    await called(page, "template_apply", { slug: "shared-lib", name: "Starter" });
    await shows(projects(page).getByRole("button", { name: /^shared-lib/ }));
    assert.equal(await projects(page).getByRole("button", { name: /^shared-lib/ }).getAttribute("aria-current"), "true");
  });

  test("SH-21: Choose folder… on a folder without git offers Set up git here", async () => {
    const page = await openShell("pick=/Users/you/code/plain-notes");
    await projects(page).getByRole("button", { name: "New project" }).click();
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await called(page, "plugin:dialog|open");
    await called(page, "workspace_add", { repo: "/Users/you/code/plain-notes" });
    await shows(page.getByText("That folder isn’t a git repository"));
    await page.getByRole("button", { name: "Set up git here" }).click();
    await called(page, "workspace_init", { path: "/Users/you/code/plain-notes" });
    await shows(projects(page).getByRole("button", { name: /^plain-notes/ }));
  });

  test("SH-21: with no projects, Choose a repo folder… adds one", async () => {
    const page = await openShell("empty&pick=/Users/you/code/shared-lib");
    await page.getByRole("button", { name: "Choose a repo folder…" }).click();
    await called(page, "workspace_add", { repo: "/Users/you/code/shared-lib" });
  });

  test("SH-22: the sessions list divider moves with the arrow keys and resets on double-click", async () => {
    const page = await openShell();
    const grip = page.getByRole("separator", { name: "Resize sessions list" });
    const v0 = Number(await grip.getAttribute("aria-valuenow"));
    await grip.focus();
    await grip.press("ArrowRight");
    assert.ok(Number(await grip.getAttribute("aria-valuenow")) > v0);
    await grip.dblclick();
    assert.equal(Number(await grip.getAttribute("aria-valuenow")), v0);
  });
});
