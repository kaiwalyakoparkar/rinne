// Plan tab: .impeccable/plans/project-tabs/inventory-plan.md (PL-*). The Tasks panel (TK-*) is on the Overview tab
// (overview.test.mjs) and in the Sessions page's More menu (settings.test.mjs).
// Layout: the plan as one document (each phase a heading with its state word, its sessions and its checklist) and an
// outline beside it ("n of m items done" with the one progress bar, the phases with their counts, the two files).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, card, control, gone, hidden, newSessionAsked, notCalled, openTab, preview, row, sawMsg, setup, shows } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags, opts) => openTab("Plan", flags, opts);
const P1 = "Phase 1: Read the code", P2 = "Phase 2: Add the retry";
/** [done, total] of a progress bar. */
const bar = async (loc) => [Number(await loc.getAttribute("aria-valuenow")), Number(await loc.getAttribute("aria-valuemax"))];
/** The outline's entry for a phase (its short name, "Phase N:" left out). */
const entry = (page, short) => page.getByRole("navigation", { name: "Phases" }).getByRole("button", { name: new RegExp(short) });
/** [done, total] of a phase, as its outline entry shows it ("1/2"). */
const count = async (page, short) => (await entry(page, short).textContent()).match(/(\d+)\/(\d+)$/).slice(1).map(Number);
/** A phase's session row: its Open button is named after the session. */
const openSession = (scope, name) => scope.getByRole("button", { name: `Open session ${name}`, exact: true });
const sessionRow = (page, name) => row(page, name, `Open session ${name}`);

describe("phases and progress", () => {
  test("PL-01, PL-04, PL-08, PL-09, PL-12: header, overall progress, each phase with its state and count", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Plan", level: 1 }));
    await shows(page.getByText("0 of 2 phases done · 1 in progress"));
    await shows(page.getByRole("heading", { name: P1 }));
    await shows(page.getByRole("heading", { name: P2 }));
    const bars = page.getByRole("progressbar");
    assert.equal(await bars.count(), 1, "one progress bar for the whole plan");
    assert.deepEqual(await bar(bars.first()), [1, 3]);
    await shows(page.getByText("1 of 3 items done"));
    assert.deepEqual(await count(page, "Read the code"), [1, 2]);
    assert.deepEqual(await count(page, "Add the retry"), [0, 1]);
    await shows(card(page, P1).getByText("In progress", { exact: true }));
    await shows(card(page, P1).getByText("1 of 2", { exact: true }));
    await shows(card(page, P2).getByText("Not started", { exact: true }));
    await hidden(page.getByText("Done", { exact: true }));
  });

  test("PL-01: Loading… until the project is read; a failed read says why", async () => {
    const page = await open("hang=project_read");
    await shows(page.getByText("Loading…"));
    const bad = await open("fail=project_read");
    await sawMsg(bad, "Could not read the project. project_read failed in the preview.");
  });

  test("PL-13: a phase shows the session started for it on one line, with its state", async () => {
    const page = await open();
    const s = openSession(card(page, P1), "upload-bug");
    await shows(s);
    assert.match(await sessionRow(page, "upload-bug").textContent(), /Session.*Upload crash on missing cache folder.*Working/);
    assert.equal(await card(page, P2).getByRole("button", { name: /^Open session / }).count(), 0);
    await s.click();
    await sawMsg(page, "open lantern--upload-bug");
  });

  test("PL-13: a session waiting for approval says Needs you, on its row and in the header", async () => {
    const page = await open("waiting=upload-bug");
    await shows(openSession(page, "upload-bug"));
    assert.match(await sessionRow(page, "upload-bug").textContent(), /Needs you/);
    await shows(page.getByText("1 needs you · 0 of 2 phases done · 1 in progress"));
  });

  test("the outline goes to a phase: a click moves the focus to its heading", async () => {
    const page = await open();
    await entry(page, "Add the retry").click();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), P2);
  });

  test("narrow window: one column, the summary above the document", async () => {
    const page = await open("", { width: 760, height: 900 });
    const sum = page.getByRole("progressbar");
    await shows(sum);
    await shows(page.getByRole("button", { name: "Tracker text" }));
    await hidden(page.getByRole("navigation", { name: "Phases" }));
    const [a, b] = [await sum.boundingBox(), await page.getByRole("heading", { name: P1 }).boundingBox()];
    assert.ok(a.y + a.height < b.y, "the summary is above the first phase");
    assert.ok(Math.abs((await page.getByRole("heading", { name: P2 }).boundingBox()).x - b.x) < 1, "phases in one column");
  });
});

describe("Start a phase", () => {
  test("PL-10: Start asks for a new session with the phase and its open items", async () => {
    const page = await open();
    await control(page, P1, "Start another").click();
    assert.deepEqual(await newSessionAsked(page), { prompt: `Work on this phase of the project plan: ${P1}\n\nOpen items:\n- List the callers\n\nRead the project's plan.md and tracker.md first. Tick each item in tracker.md when it is really finished.` });
    await control(page, P2, "Start phase").click();
    assert.match((await newSessionAsked(page)).prompt, /^Work on this phase of the project plan: Phase 2: Add the retry\n\nOpen items:\n- Retry three times\n/);
  });

  test("PL-10: the session the form started is linked to its phase", async () => {
    const page = await open("start=phase-two");
    await control(page, P2, "Start phase").click();
    await called(page, "project_link", { slug, session: "phase-two", phase: P2 });
    await shows(openSession(card(page, P2), "phase-two"));
  });

  test("PL-11: when the form does not say which session it made, the next new session is linked", async () => {
    const page = await open();
    await control(page, P2, "Start phase").click();
    await newSessionAsked(page);
    await preview(page, (pv) => pv.addSession("late-one"));
    await called(page, "project_link", { slug, session: "late-one", phase: P2 });
    await shows(openSession(card(page, P2), "late-one"));
  });

  test("PL-10: a link that fails says why, inside its phase too", async () => {
    const page = await open("start=phase-two&fail=project_link");
    await control(page, P2, "Start phase").click();
    await sawMsg(page, "Could not link the session to its phase. project_link failed in the preview.");
    await shows(card(page, P2).getByRole("alert").getByText("project_link failed in the preview."));
  });
});

describe("items", () => {
  test("PL-14, PL-09: ticking items moves the counts and marks a finished phase Done; it stays open", async () => {
    const page = await open();
    const box = page.getByRole("checkbox", { name: "List the callers" });
    await box.click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "tick", line: 4, expect: "List the callers", value: "" });
    await shows(page.getByText("Done", { exact: true }));
    assert.deepEqual(await count(page, "Read the code"), [2, 2]);
    assert.deepEqual(await bar(page.getByRole("progressbar").first()), [2, 3]);
    assert.ok(await box.isChecked());
    await box.click();
    await gone(page.getByText("Done", { exact: true }));
    assert.deepEqual(await count(page, "Read the code"), [1, 2]);
  });

  test("a finished phase folds to one line and opens again", async () => {
    const page = await open();
    await page.getByRole("checkbox", { name: "Retry three times" }).click();
    await shows(card(page, P2).getByText("Done", { exact: true }));
    const fold = card(page, P2).getByRole("button", { name: P2, exact: true });
    assert.equal(await fold.getAttribute("aria-expanded"), "true");
    await fold.click();
    assert.equal(await fold.getAttribute("aria-expanded"), "false");
    await gone(page.getByRole("checkbox", { name: "Retry three times" }));
    await hidden(card(page, P2).getByRole("button", { name: "Add item" }));
    await fold.click();
    await shows(page.getByRole("checkbox", { name: "Retry three times" }));
  });

  test("PL-15, PL-16, PL-17: Edit changes an item; Escape and a blank text change nothing", async () => {
    const page = await open();
    const item = "Retry three times";
    await page.getByText(item, { exact: true }).hover();
    await control(page, item, "Edit").click();
    const input = page.getByRole("textbox", { name: "Edit item" });
    assert.equal(await input.inputValue(), item);
    await input.press("Escape");
    await gone(input);
    await control(page, item, "Edit").click();
    await input.fill("");
    await input.press("Enter");
    await shows(input);
    await notCalled(page, "project_list_change");
    await input.fill("Retry five times");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "edit", line: 7, expect: item, value: "Retry five times" });
    await shows(page.getByText("Retry five times", { exact: true }));
  });

  test("PL-19, PL-18: Add item opens the field; Add puts an item at the end of its phase; Remove takes it out without asking", async () => {
    const page = await open();
    const input = page.getByRole("textbox", { name: `Add to ${P2}` });
    await hidden(input);
    await card(page, P2).getByRole("button", { name: "Add item" }).click();
    await shows(input);
    assert.ok(await input.evaluate((e) => e === document.activeElement), "the field has the focus");
    const add = card(page, P2).getByRole("button", { name: "Add", exact: true });
    assert.ok(await add.isDisabled());
    await input.fill("New step");
    await add.click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "add", line: 6, expect: P2, value: "New step" });
    await shows(page.getByText("New step", { exact: true }));
    assert.equal(await input.inputValue(), "");
    assert.deepEqual(await count(page, "Add the retry"), [0, 2]);
    await page.getByRole("button", { name: "Remove New step" }).click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "remove", expect: "New step", value: "" });
    await gone(page.getByText("New step", { exact: true }));
  });

  test("PL-19: Escape closes the add field and gives the focus back to Add item", async () => {
    const page = await open();
    const opener = card(page, P1).getByRole("button", { name: "Add item" });
    await opener.click();
    const input = page.getByRole("textbox", { name: `Add to ${P1}` });
    await shows(input);
    await input.press("Escape");
    await gone(input);
    assert.ok(await opener.evaluate((e) => e === document.activeElement));
    await notCalled(page, "project_list_change");
  });

  test("PL-14: a refused change says why, inside its phase too", async () => {
    const page = await open("fail=project_list_change");
    await page.getByRole("checkbox", { name: "List the callers" }).click();
    await sawMsg(page, "Could not change the plan. project_list_change failed in the preview.");
    await shows(card(page, P1).getByRole("alert").getByText("Could not change the plan. project_list_change failed in the preview."));
    await hidden(card(page, P2).getByRole("alert"));
  });
});

describe("notes", () => {
  test("PL-02, PL-03, PL-20: Plan text and Tracker text open those notes; Escape closes", async () => {
    const page = await open();
    await shows(page.getByText("The files behind this page"));
    await page.getByRole("button", { name: "Plan text" }).click();
    const plan = page.getByRole("dialog", { name: "plan.md" });
    await shows(plan.getByText("Why: uploads fail when the cache is"));
    await called(page, "project_open", { slug, at: "notes", rel: "plan.md" });
    await page.keyboard.press("Escape");
    await gone(plan);
    await page.getByRole("button", { name: "Tracker text" }).click();
    const tracker = page.getByRole("dialog", { name: "tracker.md" });
    await shows(tracker.getByText("# Tracker"));
    await tracker.getByRole("button", { name: "Close" }).click();
    await gone(tracker);
  });

  test("PL-05, PL-06, PL-07, PL-20: with no phases, open the tracker (made on first use) or ask a session", async () => {
    const page = await open("empty");
    await shows(page.getByRole("heading", { name: "No phases yet" }));
    await shows(page.getByText("No plan yet"));
    await hidden(page.getByRole("progressbar"));
    await page.getByRole("button", { name: "Ask a session" }).click();
    const asked = await newSessionAsked(page);
    assert.match(asked.prompt, /^Write a plan for this project in \/Users\/you\/Rinne\/workspaces\/lantern\/project\/plan\.md, then \/Users\/you\/Rinne\/workspaces\/lantern\/project\/tracker\.md/);
    await page.getByRole("button", { name: "Open the tracker" }).click();
    const dialog = page.getByRole("dialog", { name: "tracker.md" });
    await shows(dialog.getByText("tracker.md is not there yet. Every session of this project is told about it once it is."));
    await dialog.getByRole("button", { name: "Make tracker.md" }).click();
    await called(page, "project_note_save", { slug, file: "tracker.md", base: null, text: "# Tracker\n\n## Phase 1: \n- [ ] \n", force: false });
    await shows(dialog.getByRole("button", { name: "Edit" }));
  });

  test("PL-20: a note that cannot be made says why", async () => {
    const page = await open("empty&fail=project_note_save");
    await page.getByRole("button", { name: "Open the tracker" }).click();
    await page.getByRole("button", { name: "Make tracker.md" }).click();
    await sawMsg(page, "Could not make tracker.md. project_note_save failed in the preview.");
  });
});
