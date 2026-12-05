// Git tab: .impeccable/plans/project-tabs/inventory-git.md (GT-*).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, card, control, gone, goTab, hidden, inOrder, near, newSessionAsked, notCalled, openTab, sawMsg, selectedTab, setup, shows, until } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags) => openTab("Git", flags);
/** Row titles as the sample sessions have them (title, else Claude Code's title, else the task, else the name). */
const T = { upload: "Upload crash on missing cache folder", docs: "Update the config docs", retry: "Retry busy-cache uploads", search: "search-index", triage1: "issue-triage: #453 search fails when the file is over 2 GB", merged1: "Issue triage: #452", merged2: "Spike: stream uploads in chunks" };
const ALERT = "src/config/defaults.ts is changed by upload-bug and docs-fix.";
/** The note after an action (merge, update, pull request). */
const note = (page) => page.getByRole("status").filter({ hasNotText: "Sent to both sessions." });
const ORDER = Object.values(T);
/** The text of one session row: from its title up to the next row's title (or the repo cards). */
const rowText = (page, title) => page.evaluate(([t, all]) => {
  const s = document.body.textContent, a = s.indexOf(t);
  if (a < 0) return "";
  return s.slice(a, Math.min(...[...all, "Recent commits", "Reading git…"].map((x) => s.indexOf(x, a + t.length)).filter((i) => i > a), s.length));
}, [title, ORDER]);
/** Waits until the row of `title` shows `text`. */
const rowHas = (page, title, text) => until(async () => (await rowText(page, title)).includes(text), async () => `row "${title}" has no "${text}": ${await rowText(page, title)}`);

describe("session branches", () => {
  test("GT-03, GT-07, GT-08: rows by what needs you, with branch, commits ahead, changes and chips", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Session branches" }));
    await shows(page.getByText("4 ready to merge · 1 with no changes yet · 2 in main"));
    await inOrder(page, [T.upload, T.docs, T.retry, T.search, T.triage1, T.merged1, T.merged2]);
    await shows(page.getByTitle("rinne/upload-bug"));
    await rowHas(page, T.upload, "2 commits ahead");
    await rowHas(page, T.retry, "1 commit ahead");
    await rowHas(page, T.upload, "Overlaps docs-fix");
    await rowHas(page, T.docs, "Overlaps upload-bug");
    await rowHas(page, T.triage1, "No changes yet");
    await rowHas(page, T.merged1, "In main");
    await rowHas(page, T.merged2, "In main");
    assert.doesNotMatch(await rowText(page, T.merged1), /Discard|Review & merge/);
  });

  test("GT-08: a session waiting for approval comes first and says Needs you", async () => {
    const page = await open("waiting=cache-retry");
    await inOrder(page, [T.retry, T.upload]);
    await rowHas(page, T.retry, "Needs you");
  });

  test("GT-09, GT-10, FI-17: the file count opens the session's changed files; a file opens on the Files tab", async () => {
    const page = await open();
    const files = control(page, T.upload, "2 files");
    assert.equal(await files.getAttribute("aria-expanded"), "false");
    await files.click();
    assert.equal(await files.getAttribute("aria-expanded"), "true");
    await shows(page.getByRole("button", { name: "src/upload/chunk.ts", exact: true }));
    await shows(page.getByRole("button", { name: "src/config/defaults.ts also docs-fix" }));
    await files.click();
    await gone(page.getByRole("button", { name: "src/upload/chunk.ts", exact: true }));
    await files.click();
    await page.getByRole("button", { name: "src/upload/chunk.ts", exact: true }).click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File src/upload/chunk.ts" }));
    assert.equal(await page.getByLabel("Whose files").inputValue(), "session:upload-bug");
  });
});

describe("merge, pull request, update, discard", () => {
  test("GT-16, GT-17, GT-19, GT-04: Review & merge asks first; Merge merges and the row moves to In main", async () => {
    const page = await open();
    const review = control(page, T.upload, "Review & merge");
    await review.click();
    assert.equal(await review.getAttribute("aria-expanded"), "true");
    await shows(page.getByText("Merging commits the session's work, replays it on main and fast-forwards. It never forces."));
    await shows(page.getByRole("button", { name: "src/upload/chunk.ts", exact: true })); // the files show with it
    await page.getByRole("button", { name: "Not yet" }).click();
    await gone(page.getByText("Merging commits the session's work", { exact: false }));
    await review.click();
    await page.getByRole("button", { name: "Merge 2 files into main" }).click();
    await called(page, "session_merge", { slug, name: "upload-bug" });
    await shows(note(page).filter({ hasText: "Merged: 3 commits on main." }));
    await rowHas(page, T.upload, "In main");
    await gone(page.getByText(ALERT));
    await shows(page.getByText("3 ready to merge · 1 with no changes yet · 3 in main"));
  });

  test("GT-16, GT-19: a branch with commits but no files merges its commits", async () => {
    const page = await open();
    await control(page, T.search, "Review & merge").click();
    await shows(page.getByText("(committed changes only)", { exact: false }));
    await page.getByRole("button", { name: "Merge 3 commits into main" }).click();
    await called(page, "session_merge", { slug, name: "search-index" });
    await shows(note(page).filter({ hasText: "Merged: 3 commits on main." }));
  });

  test("GT-19: a merge that fails says why and changes nothing", async () => {
    const page = await open("fail=session_merge");
    await control(page, T.upload, "Review & merge").click();
    await page.getByRole("button", { name: "Merge 2 files into main" }).click();
    await sawMsg(page, "Could not merge upload-bug. session_merge failed in the preview.");
    assert.doesNotMatch(await rowText(page, T.upload), /In main/);
    await shows(page.getByText("4 ready to merge · 1 with no changes yet · 2 in main"));
  });

  test("GT-18: Open pull request pushes and shows the link", async () => {
    const page = await open();
    await control(page, T.retry, "Review & merge").click();
    const pr = page.getByRole("button", { name: "Open pull request" });
    assert.equal(await pr.getAttribute("title"), "Pushes the branch and opens a pull request with the GitHub CLI");
    await pr.click();
    await called(page, "session_pr", { slug, name: "cache-retry" });
    await shows(note(page).filter({ hasText: "Pull request: https://github.com/you/lantern/pull/42" }));
  });

  test("GT-15, GT-04: Update from main replays the branch and says so", async () => {
    const page = await open();
    await control(page, T.retry, "Update from main").click();
    await called(page, "session_update", { slug, name: "cache-retry" });
    await shows(note(page).filter({ hasText: "Replayed: 1 commit on main." }));
  });

  test("GT-15: while an action runs the row actions wait; a failed update says why", async () => {
    const page = await open("hang=session_update");
    await control(page, T.retry, "Update from main").click();
    await called(page, "session_update", { slug, name: "cache-retry" });
    for (const name of ["Discard", "Update from main", "Review & merge"]) assert.ok(await control(page, T.upload, name).isDisabled(), `${name} waits`);
    const bad = await open("fail=session_update");
    await control(bad, T.retry, "Update from main").click();
    await sawMsg(bad, "Could not update cache-retry. session_update failed in the preview.");
  });

  test("GT-11, GT-12, GT-13: Discard asks first; Keep keeps; Delete copy and branch removes the row", async () => {
    const page = await open();
    const discard = control(page, T.retry, "Discard");
    await discard.click();
    assert.equal(await discard.getAttribute("aria-expanded"), "true");
    const sure = page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy and its branch, with any work not merged into main. It can't be undone." });
    await shows(sure);
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await gone(sure);
    await notCalled(page, "session_discard");
    await discard.click();
    await page.getByRole("button", { name: "Delete copy and branch" }).click();
    await called(page, "session_discard", { slug, name: "cache-retry" });
    await sawMsg(page, "discarded cache-retry"); // onDiscarded
    await gone(page.getByText(T.retry, { exact: true })); // onChanged: the project is read again
  });

  test("GT-14: Discard asked for from a session's menu opens that row's question; another tab clears it", async () => {
    const page = await open("discard=cache-retry");
    await shows(page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy" }));
    await goTab(page, "Plan");
    await goTab(page, "Git");
    await shows(page.getByRole("heading", { name: "Session branches" }));
    await hidden(page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy" }));
  });

  test("GT-20: a merged session can become a Harness job", async () => {
    const page = await open();
    await control(page, T.merged1, "Make a Harness job from this").click();
    await sawMsg(page, "harness job from triage-1");
  });
});

describe("overlaps", () => {
  test("GT-01, GT-02: an overlap alert asks both sessions to coordinate", async () => {
    const page = await open();
    const alert = page.getByRole("alert").filter({ hasText: ALERT });
    await shows(alert);
    await shows(alert.getByText("Whoever merges second is replayed on main first, and may hit a conflict."));
    await alert.getByRole("button", { name: "Ask them to coordinate" }).click();
    await called(page, "session_message", { slug, to: "upload-bug", text: "docs-fix also changed src/config/defaults.ts. Agree with them (message_session) who edits it, before you change it further." });
    await called(page, "session_message", { slug, to: "docs-fix", text: "upload-bug also changed src/config/defaults.ts. Agree with them (message_session) who edits it, before you change it further." });
    await shows(alert.getByRole("status").filter({ hasText: "Sent to both sessions." }));
    await hidden(alert.getByRole("button", { name: "Ask them to coordinate" }));
  });

  test("GT-02: a message that cannot be sent says why and keeps the button", async () => {
    const page = await open("fail=session_message");
    await page.getByRole("button", { name: "Ask them to coordinate" }).click();
    await sawMsg(page, "Could not send the message. session_message failed in the preview.");
    await shows(page.getByRole("button", { name: "Ask them to coordinate" }));
  });
});

describe("repos", () => {
  test("GT-21, GT-23, GT-24, FI-17: each repo with its branch, what is not committed, files that open on the Files tab", async () => {
    const page = await open();
    const lantern = card(page, "lantern"), harbor = card(page, "harbor");
    assert.equal(await page.getByRole("heading", { name: "lantern" }).getAttribute("title"), "/Users/you/code/lantern");
    await shows(lantern.getByText("main", { exact: true }));
    await shows(lantern.getByText("2 files not committed"));
    await shows(harbor.getByText("dev", { exact: true }));
    await shows(harbor.getByText("Attached", { exact: true }));
    await shows(harbor.getByText("1 file not committed"));
    await shows(lantern.getByRole("button", { name: "?? page.html" }));
    await lantern.getByRole("button", { name: /README\.md/ }).click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File README.md" }));
    assert.equal(await page.getByLabel("Whose files").inputValue(), "repo");
  });

  test("GT-25, GT-26: five recent commits, Show more and Show fewer; none yet", async () => {
    const page = await open();
    const lantern = card(page, "lantern");
    await shows(lantern.getByRole("heading", { name: "Recent commits" }));
    await shows(lantern.getByText("a1b2c4", { exact: true }));
    await hidden(lantern.getByText("a1b2c5", { exact: true }));
    assert.equal(await lantern.getByTitle("Commit number 0: change the uploader so it waits before it tries again · You").count(), 1);
    await lantern.getByRole("button", { name: "Show 3 more" }).click();
    await shows(lantern.getByText("a1b2c7", { exact: true }));
    await lantern.getByRole("button", { name: "Show fewer" }).click();
    await gone(lantern.getByText("a1b2c7", { exact: true }));
    await shows(card(page, "harbor").getByText("No commits yet."));
    await hidden(card(page, "harbor").getByRole("button", { name: /^Show/ }));
  });

  test("GT-27: Branches opens to the branches, the checked-out one marked", async () => {
    const page = await open();
    const lantern = card(page, "lantern");
    await hidden(lantern.getByText("rinne/upload-bug", { exact: true }));
    await lantern.getByText("Branches").click();
    await shows(lantern.getByText("rinne/upload-bug", { exact: true }));
    await shows(near(lantern, "main", "Checked out"));
    await hidden(card(page, "harbor").getByText("Branches"));
  });

  test("GT-22: a folder that is not a git repository says so", async () => {
    const page = await openTab("Overview", "pick=/Users/you/code/plain-notes");
    await page.getByRole("button", { name: "Attach…" }).click();
    await called(page, "project_attach", { slug, path: "/Users/you/code/plain-notes" });
    await goTab(page, "Git");
    await shows(card(page, "plain-notes").getByText("This folder is not a git repository, or it is not there any more."));
  });
});

describe("states", () => {
  test("GT-05, GT-06: a project with no sessions explains branches and offers New session", async () => {
    const page = await open("empty");
    await shows(page.getByText("No sessions yet."));
    await shows(page.getByText("Each session works on its own branch. What it changes shows here, ready to merge into main."));
    await page.getByRole("button", { name: "New session" }).click();
    assert.deepEqual(await newSessionAsked(page), {});
  });

  test("Git loading and read error: Reading git… until read; a failed read says why", async () => {
    const page = await open("hang=project_git");
    await shows(page.getByText("Reading git…"));
    const bad = await open("fail=project_git");
    await sawMsg(bad, "Could not read git. project_git failed in the preview.");
    await hidden(bad.getByRole("heading", { name: "lantern" }));
  });
});
