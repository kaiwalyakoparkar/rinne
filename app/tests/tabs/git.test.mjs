// Git tab: .impeccable/plans/project-tabs/inventory-git.md (GT-*). Layout: a branch map (.impeccable/mocks/decision/
// branch-map.html); the picked branch's files and actions below it; the repos beside them. A list at 820 px or less.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, card, gone, goTab, hidden, inOrder, near, newSessionAsked, notCalled, openTab, preview, sawMsg, selectedTab, setup, shows, until } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags, opts) => openTab("Git", flags, opts);
/** Branch titles as the sample sessions have them (title, else Claude Code's title, else the task, else the name). */
const T = { upload: "Upload crash on missing cache folder", docs: "Update the config docs", retry: "Retry busy-cache uploads", search: "search-index", triage1: "issue-triage: #453 search fails when the file is over 2 GB", merged1: "Issue triage: #452", merged2: "Spike: stream uploads in chunks" };
const ALERT = "src/config/defaults.ts is changed by Upload crash on missing cache folder and Update the config docs.";
const SUM = "1 working · 3 ready to merge · 1 with no changes yet · 2 in main";
/** A branch's label: on the map, or its row in the narrow list (the only buttons with aria-pressed). */
const lane = (page, title) => page.locator("button[aria-pressed]").filter({ hasText: title }).first();
/** Picks a branch; its details show below the map (or under its row). */
async function pick(page, title) {
  await lane(page, title).click();
  await shows(detail(page, title));
}
/** The picked branch's details: a region named by its title. */
const detail = (page, title) => page.getByRole("region", { name: title, exact: true });
const button = (page, title, name) => detail(page, title).getByRole("button", { name, exact: true });
const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent);
const focusIs = (page, text) => until(async () => (await focused(page)) === text, async () => `focus is on "${await focused(page)}", not "${text}"`);
/** Map labels crossed by a line of the drawing, or overlapping another label (none expected). */
const crossings = (page) => page.evaluate(() => {
  const labels = [...document.querySelectorAll(".gt-canvas [data-lane]")].map((e) => ({ n: e.dataset.lane, l: e.offsetLeft, t: e.offsetTop, r: e.offsetLeft + e.offsetWidth, b: e.offsetTop + e.offsetHeight }));
  const hits = new Set();
  for (const p of document.querySelectorAll(".gt-canvas svg path, .gt-canvas svg line")) {
    const len = p.getTotalLength();
    for (let d = 0; d <= len; d += 2) { const { x, y } = p.getPointAtLength(d); for (const r of labels) if (x > r.l && x < r.r && y > r.t && y < r.b) hits.add(`line through ${r.n}`); }
  }
  for (const a of labels) for (const b of labels) if (a !== b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) hits.add(`${a.n} on ${b.n}`);
  return { labels: labels.length, hits: [...hits] };
});

describe("session branches", () => {
  test("GT-03, GT-07, GT-08: every branch on the map with its title, short name, state and counts; no line crosses a label", async () => {
    const page = await open();
    await shows(page.getByRole("heading", { name: "Session branches" }));
    await shows(page.getByText(SUM));
    const map = page.getByRole("region", { name: "Branches" });
    for (const title of Object.values(T)) await shows(map.locator("button[aria-pressed]").filter({ hasText: title }));
    // Oldest fork highest: search-index (18 days), cache-retry (4), issue-triage-1 (2), upload-bug (1 h), docs-fix (10 min).
    const tops = await Promise.all([T.search, T.retry, T.triage1, T.upload, T.docs].map(async (x) => (await lane(page, x).boundingBox()).y));
    assert.deepEqual([...tops].sort((a, b) => a - b), tops, `not oldest first: ${tops}`);
    // Sessions in main hang below main, after every branch still out.
    assert.ok((await lane(page, T.merged1).boundingBox()).y > Math.max(...tops));
    assert.deepEqual(await crossings(page), { labels: 7, hits: [] });
    const text = async (x) => lane(page, x).textContent();
    for (const w of ["upload-bug", "Working", "Shares a file", "2 files changed", "2 commits"]) assert.match(await text(T.upload), new RegExp(w), `upload-bug label: ${w}`);
    for (const w of ["cache-retry", "Ready to merge", "1 file changed", "1 commit"]) assert.match(await text(T.retry), new RegExp(w), `cache-retry label: ${w}`);
    for (const w of ["Finished", "No changes yet"]) assert.match(await text(T.triage1), new RegExp(w));
    assert.match(await text(T.merged1), /In main/);
    assert.match(await text(T.merged2), /In main/);
    // The branch that comes first by what needs you is picked: its branch name, commits and files below the map.
    assert.equal(await lane(page, T.upload).getAttribute("aria-pressed"), "true");
    await shows(detail(page, T.upload).getByTitle("rinne/upload-bug"));
    await shows(detail(page, T.upload).getByText("2 commits not in main yet"));
    await pick(page, T.merged1);
    await hidden(detail(page, T.merged1).getByRole("button", { name: /Review & merge|More for/ }));
  });

  test("GT-08: a session waiting for approval is picked first and says Needs you", async () => {
    const page = await open("waiting=cache-retry");
    assert.match(await lane(page, T.retry).textContent(), /Needs you/);
    await shows(detail(page, T.retry));
    await shows(page.getByText("1 needs you · 1 working · 2 ready to merge · 1 with no changes yet · 2 in main"));
    const narrow = await open("waiting=cache-retry", { width: 760 });
    await inOrder(narrow, [T.retry, T.upload]);
  });

  test("GT-07, GT-08 at 760 px: the map becomes a list by what needs you; the picked row opens its details under it", async () => {
    const page = await open("", { width: 760 });
    await hidden(page.locator(".gt-canvas"));
    await inOrder(page, [T.upload, T.docs, T.retry, T.search, T.triage1, T.merged1, T.merged2]);
    await shows(detail(page, T.upload));
    await pick(page, T.docs);
    await gone(detail(page, T.upload));
    const under = await page.evaluate(([a, b]) => { const t = document.body.textContent; return [t.indexOf(a), t.indexOf("docs/config.md"), t.indexOf(b)]; }, [T.docs, T.retry]);
    assert.deepEqual([...under].sort((a, b) => a - b), under, "the details sit between their row and the next");
    await button(page, T.docs, "Update from main").click();
    await called(page, "session_update", { slug, name: "docs-fix" });
    // The repos come after the branches.
    await inOrder(page, [T.merged2, "Recent commits"]);
  });

  test("GT-09, GT-10, FI-17: a picked branch shows the files it changed; a file opens on the Files tab", async () => {
    const page = await open();
    await shows(detail(page, T.upload).getByRole("button", { name: "src/upload/chunk.ts", exact: true }));
    await shows(detail(page, T.upload).getByRole("button", { name: "src/config/defaults.ts also Update the config docs" }));
    await pick(page, T.retry);
    await gone(page.getByRole("button", { name: "src/upload/chunk.ts", exact: true }));
    await shows(page.getByRole("button", { name: "src/upload/retry.ts", exact: true }));
    await pick(page, T.upload);
    await page.getByRole("button", { name: "src/upload/chunk.ts", exact: true }).click();
    assert.equal(await selectedTab(page).textContent(), "Files");
    await shows(page.getByRole("region", { name: "File src/upload/chunk.ts" }));
    assert.equal(await page.getByLabel("Whose files").inputValue(), "session:upload-bug");
  });

  test("Arrow keys move between branches; only the picked one is in the Tab order", async () => {
    const page = await open();
    await lane(page, T.upload).focus();
    await page.keyboard.press("ArrowDown");
    await shows(detail(page, T.docs));
    assert.equal(await lane(page, T.docs).evaluate((e) => e === document.activeElement), true);
    await page.keyboard.press("End");
    await shows(detail(page, T.merged2));
    await page.keyboard.press("Home");
    await shows(detail(page, T.search));
    assert.equal(await page.locator("button[aria-pressed][tabindex='0']").count(), 1);
  });
});

describe("merge, pull request, update, discard", () => {
  test("GT-16, GT-17, GT-19, GT-04: Review & merge asks first (focus in, Esc and Not yet close); Merge merges and the branch joins main", async () => {
    const page = await open();
    const review = button(page, T.upload, "Review & merge");
    await review.click();
    assert.equal(await review.getAttribute("aria-expanded"), "true");
    await shows(page.getByText("Saves the session's work, puts it on top of the newest main, then adds it to main. Nothing on main is overwritten.", { exact: false }));
    await shows(page.getByText("It is still working; what it changes after this stays on its branch.", { exact: false }));
    await shows(page.getByRole("button", { name: "src/upload/chunk.ts", exact: true })); // the files show with it
    await focusIs(page, "Not yet");
    await page.keyboard.press("Escape");
    await gone(page.getByText("Saves the session's work", { exact: false }));
    await focusIs(page, "Review & merge");
    await review.click();
    await page.getByRole("button", { name: "Not yet" }).click();
    await gone(page.getByText("Saves the session's work", { exact: false }));
    await review.click();
    await page.getByRole("button", { name: "Merge 2 files into main" }).click();
    await called(page, "session_merge", { slug, name: "upload-bug" });
    await shows(detail(page, T.upload).getByRole("status").filter({ hasText: "Merged: 3 commits on main." }));
    await until(async () => /In main/.test(await lane(page, T.upload).textContent()), "upload-bug is not in main");
    await gone(page.getByText(ALERT));
    await shows(page.getByText("3 ready to merge · 1 with no changes yet · 3 in main"));
    assert.deepEqual((await crossings(page)).hits, []);
  });

  test("GT-16, GT-19: a branch with commits but no files merges its commits", async () => {
    const page = await open();
    await pick(page, T.search);
    await button(page, T.search, "Review & merge").click();
    await shows(page.getByText("(committed changes only)", { exact: false }));
    await page.getByRole("button", { name: "Merge 3 commits into main" }).click();
    await called(page, "session_merge", { slug, name: "search-index" });
    await shows(detail(page, T.search).getByRole("status").filter({ hasText: "Merged: 3 commits on main." }));
  });

  test("GT-19: a merge that fails says why on its branch and changes nothing", async () => {
    const page = await open("fail=session_merge");
    await button(page, T.upload, "Review & merge").click();
    await page.getByRole("button", { name: "Merge 2 files into main" }).click();
    await sawMsg(page, "Could not merge upload-bug. session_merge failed in the preview.");
    await shows(detail(page, T.upload).getByRole("alert").filter({ hasText: "Could not merge upload-bug. session_merge failed in the preview." }));
    assert.doesNotMatch(await lane(page, T.upload).textContent(), /In main/);
    await shows(page.getByText(SUM));
  });

  test("GT-18: Open pull request pushes and shows the link on its branch", async () => {
    const page = await open();
    await pick(page, T.retry);
    await button(page, T.retry, "Review & merge").click();
    const pr = page.getByRole("button", { name: "Open pull request" });
    assert.equal(await pr.getAttribute("title"), "Pushes the branch and opens a pull request with the GitHub CLI");
    await pr.click();
    await called(page, "session_pr", { slug, name: "cache-retry" });
    await shows(detail(page, T.retry).getByRole("status").filter({ hasText: "Pull request: https://github.com/you/lantern/pull/42" }));
  });

  test("GT-15, GT-04: Update from main replays the branch and says so on it", async () => {
    const page = await open();
    await pick(page, T.retry);
    const update = button(page, T.retry, "Update from main");
    assert.match(await update.getAttribute("title"), /newest main/);
    await update.click();
    await called(page, "session_update", { slug, name: "cache-retry" });
    await shows(detail(page, T.retry).getByRole("status").filter({ hasText: "Replayed: 1 commit on main." }));
  });

  test("GT-15: the acting branch says Updating…; while it runs every branch's actions wait; a failed update says why", async () => {
    const page = await open("hang=session_update");
    await pick(page, T.retry);
    await button(page, T.retry, "Update from main").click();
    await called(page, "session_update", { slug, name: "cache-retry" });
    await shows(button(page, T.retry, "Updating…"));
    assert.ok(await button(page, T.retry, "Updating…").isDisabled());
    assert.match(await lane(page, T.retry).textContent(), /Updating…/);
    await pick(page, T.upload);
    for (const name of ["Update from main", "Review & merge"]) assert.ok(await button(page, T.upload, name).isDisabled(), `${name} waits`);
    await page.getByRole("button", { name: `More for ${T.upload}` }).click();
    assert.ok(await page.getByRole("menuitem", { name: "Discard…" }).isDisabled(), "Discard waits");
    const bad = await open("fail=session_update");
    await pick(bad, T.retry);
    await button(bad, T.retry, "Update from main").click();
    await sawMsg(bad, "Could not update cache-retry. session_update failed in the preview.");
    await shows(detail(bad, T.retry).getByRole("alert").filter({ hasText: "Could not update cache-retry." }));
  });

  test("GT-11, GT-12, GT-13: Discard is in the branch's ··· menu and asks first; Keep and Esc keep; Delete copy and branch removes it", async () => {
    const page = await open();
    await pick(page, T.retry);
    const more = page.getByRole("button", { name: `More for ${T.retry}` });
    await more.click();
    await page.getByRole("menuitem", { name: "Discard…" }).click();
    const sure = page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy and its branch, with any work not merged into main. It can't be undone." });
    await shows(sure);
    await focusIs(page, "Keep");
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await gone(sure);
    await focusIs(page, `More for ${T.retry}`);
    await more.click();
    await page.getByRole("menuitem", { name: "Discard…" }).click();
    await shows(sure);
    await page.keyboard.press("Escape");
    await gone(sure);
    await focusIs(page, `More for ${T.retry}`);
    await notCalled(page, "session_discard");
    await more.click();
    await page.getByRole("menuitem", { name: "Discard…" }).click();
    await page.getByRole("button", { name: "Delete copy and branch" }).click();
    await called(page, "session_discard", { slug, name: "cache-retry" });
    await sawMsg(page, "discarded cache-retry"); // onDiscarded
    await gone(lane(page, T.retry)); // onChanged: the project is read again
  });

  test("GT-14: Discard asked for from a session's menu picks that branch with its question; another tab clears it", async () => {
    const page = await open("discard=cache-retry");
    const sure = page.getByRole("alert").filter({ hasText: "This deletes cache-retry's own copy" });
    await shows(sure);
    await shows(detail(page, T.retry));
    await focusIs(page, "Keep");
    await goTab(page, "Plan");
    await goTab(page, "Git");
    await shows(page.getByRole("heading", { name: "Session branches" }));
    await hidden(sure);
  });

  test("GT-20: a merged session can become a Harness job", async () => {
    const page = await open();
    await pick(page, T.merged1);
    await button(page, T.merged1, "Make a Harness job from this").click();
    await sawMsg(page, "harness job from triage-1");
  });

  test("Open session (the branch's ··· menu) shows the session to message it", async () => {
    const page = await open();
    await page.getByRole("button", { name: `More for ${T.upload}` }).click();
    await page.getByRole("menuitem", { name: "Open session" }).click();
    await sawMsg(page, "open lantern--upload-bug");
  });
});

describe("overlaps", () => {
  test("GT-01, GT-02: an overlap alert names both sessions by title and asks them to coordinate", async () => {
    const page = await open();
    const alert = page.getByRole("alert").filter({ hasText: ALERT });
    await shows(alert);
    await shows(alert.getByTitle("docs-fix")); // the short name on hover
    await shows(alert.getByText("Whoever merges second is put on top of the newer main first, and may hit a conflict."));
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
  test("GT-21, GT-23, GT-24, FI-17: each repo with its branch, what is not committed in words, files that open on the Files tab", async () => {
    const page = await open();
    const lantern = card(page, "lantern"), harbor = card(page, "harbor");
    assert.equal(await page.getByRole("heading", { name: "lantern" }).getAttribute("title"), "/Users/you/code/lantern");
    await shows(lantern.getByText("main", { exact: true }));
    await shows(lantern.getByText("2 files not committed"));
    await shows(harbor.getByText("dev", { exact: true }));
    await shows(harbor.getByText("Attached", { exact: true }));
    await shows(harbor.getByText("1 file not committed"));
    await shows(lantern.getByRole("button", { name: "New page.html" }));
    await shows(lantern.getByRole("button", { name: "Changed README.md" }));
    assert.equal(await lantern.getByTitle("??", { exact: true }).count(), 1); // git's letters stay in the tooltip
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

  test("One session: one branch off main", async () => {
    const page = await open("empty");
    await preview(page, (pv) => pv.addSession("solo"));
    await shows(lane(page, "solo"));
    assert.match(await lane(page, "solo").textContent(), /Working.*No changes yet/);
    await shows(detail(page, "solo"));
    assert.deepEqual(await crossings(page), { labels: 1, hits: [] });
  });

  test("40 branches: the map scrolls, sessions in main fold to the newest three, no line crosses a label", async () => {
    const page = await open("many");
    await shows(page.getByText("in main", { exact: false }));
    assert.equal((await crossings(page)).labels, 30); // 27 still out + the 3 newest in main
    assert.deepEqual((await crossings(page)).hits, []);
    assert.ok(await page.locator(".gt-mapbox").evaluate((e) => e.scrollHeight > e.clientHeight), "the map scrolls");
    await page.getByRole("button", { name: "Show 10 more in main" }).click();
    assert.deepEqual(await crossings(page), { labels: 40, hits: [] });
    await page.getByRole("button", { name: "Show fewer" }).click();
    assert.equal((await crossings(page)).labels, 30);
    const narrow = await open("many", { width: 900 });
    assert.deepEqual((await crossings(narrow)).hits, []);
  });

  test("Git loading and read error: Reading git… until read; a failed read says why", async () => {
    const page = await open("hang=project_git");
    await shows(page.getByText("Reading git…"));
    const bad = await open("fail=project_git");
    await sawMsg(bad, "Could not read git. project_git failed in the preview.");
    await hidden(bad.getByRole("heading", { name: "lantern" }));
  });
});
