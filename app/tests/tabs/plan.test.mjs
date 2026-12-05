// Plan tab: .impeccable/plans/project-tabs/inventory-plan.md (PL-*). The Tasks panel (TK-*) is on the Overview tab
// (overview.test.mjs) and in the Sessions page's More menu (settings.test.mjs).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, card, control, gone, hidden, newSessionAsked, notCalled, openTab, preview, sawMsg, setup, shows } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags) => openTab("Plan", flags);
const P1 = "Phase 1: Read the code", P2 = "Phase 2: Add the retry";
/** [done, total] of a progress bar. */
const bar = async (loc) => [Number(await loc.getAttribute("aria-valuenow")), Number(await loc.getAttribute("aria-valuemax"))];
const phaseBar = (page, phase) => card(page, phase).getByRole("progressbar");

describe("phases and progress", () => {
  test("PL-01, PL-04, PL-08, PL-09, PL-12: header, overall progress, each phase with its own progress", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Plan", level: 1 }));
    await shows(page.getByText("Phases and their items. Start a phase to give it to a new session."));
    await shows(page.getByRole("heading", { name: P1 }));
    await shows(page.getByRole("heading", { name: P2 }));
    const bars = page.getByRole("progressbar");
    assert.equal(await bars.count(), 3);
    assert.deepEqual(await bar(bars.first()), [1, 3]);
    assert.deepEqual(await bar(phaseBar(page, P1)), [1, 2]);
    assert.deepEqual(await bar(phaseBar(page, P2)), [0, 1]);
    await hidden(page.getByText("Done", { exact: true }));
  });

  test("PL-01: Loading… until the project is read; a failed read says why", async () => {
    const page = await open("hang=project_read");
    await shows(page.getByText("Loading…"));
    const bad = await open("fail=project_read");
    await sawMsg(bad, "Could not read the project. project_read failed in the preview.");
  });

  test("PL-13: a phase lists the sessions started for it, with their state", async () => {
    const page = await open();
    const s = page.getByRole("button", { name: /^Session upload-bug/ });
    await shows(s);
    assert.match(await s.textContent(), /Working/);
    assert.equal(await card(page, P2).getByRole("button", { name: /^Session / }).count(), 0);
    await s.click();
    await sawMsg(page, "open lantern--upload-bug");
  });

  test("PL-13: a session waiting for approval says Needs you", async () => {
    const page = await open("waiting=upload-bug");
    await shows(page.getByRole("button", { name: /^Session upload-bug.*Needs you/ }));
  });
});

describe("Start a phase", () => {
  test("PL-10: Start asks for a new session with the phase and its open items", async () => {
    const page = await open();
    await control(page, P1, "Start").click();
    assert.deepEqual(await newSessionAsked(page), { prompt: `Work on this phase of the project plan: ${P1}\n\nOpen items:\n- List the callers\n\nRead the project's plan.md and tracker.md first. Tick each item in tracker.md when it is really finished.` });
    await control(page, P2, "Start").click();
    assert.match((await newSessionAsked(page)).prompt, /^Work on this phase of the project plan: Phase 2: Add the retry\n\nOpen items:\n- Retry three times\n/);
  });

  test("PL-10: the session the form started is linked to its phase", async () => {
    const page = await open("start=phase-two");
    await control(page, P2, "Start").click();
    await called(page, "project_link", { slug, session: "phase-two", phase: P2 });
    await shows(card(page, P2).getByRole("button", { name: /^Session phase-two/ }));
  });

  test("PL-11: when the form does not say which session it made, the next new session is linked", async () => {
    const page = await open();
    await control(page, P2, "Start").click();
    await newSessionAsked(page);
    await preview(page, (pv) => pv.addSession("late-one"));
    await called(page, "project_link", { slug, session: "late-one", phase: P2 });
    await shows(card(page, P2).getByRole("button", { name: /^Session late-one/ }));
  });
});

describe("items", () => {
  test("PL-14, PL-09: ticking items moves the bars and marks a finished phase Done", async () => {
    const page = await open();
    const box = page.getByRole("checkbox", { name: "List the callers" });
    await box.click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "tick", line: 4, expect: "List the callers", value: "" });
    await shows(page.getByText("Done", { exact: true }));
    assert.deepEqual(await bar(phaseBar(page, P1)), [2, 2]);
    assert.deepEqual(await bar(page.getByRole("progressbar").first()), [2, 3]);
    assert.ok(await box.isChecked());
    await box.click();
    await gone(page.getByText("Done", { exact: true }));
    assert.deepEqual(await bar(phaseBar(page, P1)), [1, 2]);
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

  test("PL-19, PL-18: Add puts an item at the end of its phase; Remove takes it out without asking", async () => {
    const page = await open();
    const input = page.getByRole("textbox", { name: `Add to ${P2}` });
    const add = card(page, P2).getByRole("button", { name: "Add", exact: true });
    assert.ok(await add.isDisabled());
    await input.fill("New step");
    await add.click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "add", line: 6, expect: P2, value: "New step" });
    await shows(page.getByText("New step", { exact: true }));
    assert.equal(await input.inputValue(), "");
    assert.deepEqual(await bar(phaseBar(page, P2)), [0, 2]);
    await page.getByRole("button", { name: "Remove New step" }).click();
    await called(page, "project_list_change", { slug, file: "tracker.md", op: "remove", expect: "New step", value: "" });
    await gone(page.getByText("New step", { exact: true }));
  });

  test("PL-14: a refused change says why", async () => {
    const page = await open("fail=project_list_change");
    await page.getByRole("checkbox", { name: "List the callers" }).click();
    await sawMsg(page, "Could not change the plan. project_list_change failed in the preview.");
  });
});

describe("notes", () => {
  test("PL-02, PL-03, PL-20: Plan text and Tracker text open those notes; Escape closes", async () => {
    const page = await open();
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
