// Files tab: .impeccable/plans/project-tabs/inventory-files.md (FI-* sidebar, VW-* viewer, FP-* file panel).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { called, gone, hidden, inView, notCalled, openTab, preview, resetCalls, sawMsg, setup, shows, until } from "./helper.mjs";

setup();
const slug = "lantern";
const open = (flags, opts) => openTab("Files", flags, opts);
const tree = (page) => page.getByRole("tree", { name: "File tree" });
const item = (page, name) => tree(page).getByRole("treeitem", { name, exact: true });
const side = (page) => page.getByRole("complementary", { name: "Files" });
const viewer = (page, rel) => page.getByRole("region", { name: `File ${rel}` });
/** Opens a file at the top of the tree (or one found by name). */
async function openFile(page, rel) {
  if (rel.includes("/")) { await page.getByRole("searchbox", { name: "Search file names" }).fill(rel); await tree(page).getByRole("treeitem", { name: rel }).click(); await page.getByRole("searchbox", { name: "Search file names" }).fill(""); }
  else await item(page, rel).click();
  await shows(viewer(page, rel));
  return viewer(page, rel);
}
const EMPTY = "Pick a file on the left to read or edit it. A session’s copy shows that session’s work; Your folder is your own.";
/** The viewer's ··· menu: opens it and picks `name`. */
async function menu(v, name) {
  await v.getByRole("button", { name: /^More for / }).click();
  await v.getByRole("menuitem", { name, exact: true }).click();
}
/** Line 120 of src/upload/chunk.ts in the sample data. */
const LINE120 = `const line109 = "${"x".repeat(19)}";`;

describe("sidebar", () => {
  test("FI-01, FI-19: Whose files lists the repo, active session copies, the notes and attached folders", async () => {
    const page = await open();
    await shows(page.getByText(EMPTY));
    const places = page.getByRole("combobox", { name: "Whose files" });
    const options = await places.locator("option").allTextContents();
    assert.deepEqual(options, ["Your folder · main", "upload-bug’s copy", "docs-fix’s copy", "issue-triage-1’s copy", "cache-retry’s copy", "search-index’s copy", "Project notes", "Attached · harbor"]);
    await openFile(page, "README.md");
    await places.selectOption({ label: "Project notes" });
    await called(page, "project_tree", { slug, at: "notes", rel: "" });
    await shows(page.getByText(EMPTY));
    await places.selectOption({ label: "docs-fix’s copy" });
    await called(page, "project_tree", { slug, at: "session:docs-fix", rel: "" });
  });

  test("FI-18, FI-04, FI-12: folders first; a folder opens and closes and shows its Rename and Trash", async () => {
    const page = await open();
    const items = tree(page).getByRole("treeitem");
    await shows(items.first());
    assert.equal(await items.first().textContent(), "src");
    const src = item(page, "src");
    assert.equal(await src.getAttribute("aria-expanded"), "false");
    await src.click();
    await called(page, "project_tree", { slug, at: "repo", rel: "src" });
    assert.equal(await src.getAttribute("aria-expanded"), "true");
    await shows(tree(page).getByRole("group").getByRole("treeitem", { name: "upload", exact: true }));
    await shows(page.getByText("src/", { exact: true }));
    await shows(page.getByRole("button", { name: "Rename", exact: true }));
    await shows(page.getByRole("button", { name: "Trash", exact: true }));
    await src.click();
    assert.equal(await src.getAttribute("aria-expanded"), "false");
    await gone(tree(page).getByRole("treeitem", { name: "upload", exact: true }));
  });

  test("FI-18: Loading… while a folder is read; a folder that cannot be read shows why", async () => {
    const page = await open("hang=project_tree");
    await shows(tree(page).getByText("Loading…"));
    const bad = await open("fail=project_tree");
    await shows(tree(bad).getByText("project_tree failed in the preview."));
  });

  test("FI-05, VW-01, VW-21: a file opens with its name, path and size, line numbers and its text", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    await called(page, "project_open", { slug, at: "repo", rel: "README.md" });
    assert.equal(await item(page, "README.md").getAttribute("aria-selected"), "true");
    await shows(v.getByText(/^README\.md · \d+ B$/));
    await shows(v.getByText("Why: uploads fail when the cache is", { exact: false }));
    await shows(v.getByRole("generic", { name: "Text of README.md" }).or(v.getByLabel("Text of README.md")));
  });

  test("FI-02, FI-03: search by name; no match says so; clearing brings the tree back", async () => {
    const page = await open();
    const search = page.getByRole("searchbox", { name: "Search file names" });
    await search.fill("chunk");
    await called(page, "project_find", { slug, at: "repo", q: "chunk" });
    await tree(page).getByRole("treeitem", { name: "src/upload/chunk.ts" }).click();
    await shows(viewer(page, "src/upload/chunk.ts"));
    await search.fill("zzz");
    await shows(page.getByText("No file name matches."));
    await search.fill("");
    await shows(item(page, "src"));
  });

  test("FI-02: a search that fails says why", async () => {
    const page = await open("fail=project_find");
    await page.getByRole("searchbox", { name: "Search file names" }).fill("chunk");
    await sawMsg(page, "Could not search the files. project_find failed in the preview.");
  });

  test("FI-06: Reload the list reads the folders again", async () => {
    const page = await open();
    await shows(item(page, "src"));
    await resetCalls(page);
    await page.getByRole("button", { name: "Reload the list" }).click();
    await called(page, "project_tree", { slug, at: "repo", rel: "" });
  });

  test("FI-16: the file list divider moves with the arrow keys and resets on double-click", async () => {
    const page = await open();
    const grip = page.getByRole("separator", { name: "Resize the file list" });
    assert.equal(await grip.getAttribute("aria-valuenow"), "260");
    await grip.focus();
    await grip.press("ArrowRight");
    assert.equal(await grip.getAttribute("aria-valuenow"), "276");
    await grip.press("ArrowLeft");
    await grip.press("ArrowLeft");
    assert.equal(await grip.getAttribute("aria-valuenow"), "244");
    await grip.dblclick();
    assert.equal(await grip.getAttribute("aria-valuenow"), "260");
  });

  test("FI-07, FI-08, FI-11: New file makes an empty file and opens it; in a chosen folder it goes there", async () => {
    const page = await open();
    const newFile = page.getByRole("button", { name: "New file" });
    await newFile.click();
    assert.equal(await newFile.getAttribute("aria-expanded"), "true");
    const name = page.getByRole("textbox", { name: "Name of the new file" });
    assert.ok(await page.getByRole("button", { name: "Make file" }).isDisabled());
    await name.press("Escape");
    await gone(name);
    await newFile.click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await gone(name);
    await newFile.click();
    await name.fill("notes.txt");
    await page.getByRole("button", { name: "Make file" }).click();
    await called(page, "project_save", { slug, at: "repo", rel: "notes.txt", base: null, text: "", force: false });
    await shows(viewer(page, "notes.txt"));
    await shows(item(page, "notes.txt"));
    await item(page, "src").click();
    await newFile.click();
    assert.equal(await name.getAttribute("placeholder"), "src/name");
    await name.fill("retry.ts");
    await name.press("Enter");
    await called(page, "project_save", { slug, at: "repo", rel: "src/retry.ts", base: null, text: "", force: false });
    await shows(viewer(page, "src/retry.ts"));
  });

  test("FI-08: a file that cannot be made says why", async () => {
    const page = await open("fail=project_save");
    await page.getByRole("button", { name: "New file" }).click();
    await page.getByRole("textbox", { name: "Name of the new file" }).fill("notes.txt");
    await page.getByRole("button", { name: "Make file" }).click();
    await sawMsg(page, "Could not make the file. project_save failed in the preview.");
  });

  test("FI-09, FI-10, FI-18: New folder makes a folder, which is Empty", async () => {
    const page = await open();
    await page.getByRole("button", { name: "New folder" }).click();
    await page.getByRole("textbox", { name: "Name of the new folder" }).fill("docs");
    await page.getByRole("button", { name: "Make folder" }).click();
    await called(page, "project_new_folder", { slug, at: "repo", rel: "docs" });
    await item(page, "docs").click();
    await shows(tree(page).getByText("Empty", { exact: true }));
  });

  test("FI-12, FI-13, FI-15: rename a folder (the file open inside it closes); Cancel and Escape close the form", async () => {
    const page = await open();
    await item(page, "src").click();
    await item(page, "upload").click();
    await item(page, "chunk.ts").click();
    await shows(viewer(page, "src/upload/chunk.ts"));
    await item(page, "src").click();
    const rename = side(page).getByRole("button", { name: "Rename", exact: true }).first(); // the folder's; the form's comes after
    await rename.click();
    assert.equal(await rename.getAttribute("aria-expanded"), "true");
    const input = page.getByRole("textbox", { name: "New folder name" });
    assert.equal(await input.inputValue(), "src");
    await input.press("Escape");
    await gone(input);
    await rename.click();
    const submit = side(page).locator("form").getByRole("button", { name: "Rename", exact: true });
    assert.ok(await submit.isDisabled(), "Rename waits for a new name");
    await input.fill("source");
    await submit.click();
    await called(page, "project_rename", { slug, at: "repo", from: "src", to: "source" });
    await shows(item(page, "source"));
    await gone(item(page, "src"));
    await shows(page.getByText(EMPTY));
  });

  test("FI-14, FI-15: Trash a folder after saying what goes", async () => {
    const page = await open();
    await item(page, "src").click();
    await page.getByRole("button", { name: "Trash", exact: true }).click();
    await shows(page.getByText("Move src and everything in it to the Trash? You can put it back from there."));
    await page.getByRole("button", { name: "Cancel" }).click();
    await gone(page.getByText("Move src and everything in it to the Trash?", { exact: false }));
    await page.getByRole("button", { name: "Trash", exact: true }).click();
    await page.getByRole("button", { name: "Move to Trash" }).click();
    await called(page, "project_trash", { slug, at: "repo", rel: "src" });
    await gone(item(page, "src"));
  });
});

describe("viewer", () => {
  test("VW-02, VW-29, VW-03: Edit, change, Save (and ⌘S) writes the file", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    const before = (await page.evaluate(() => window.__calls.find((c) => c.cmd === "project_open"))).args;
    assert.equal(before.rel, "README.md");
    await v.getByRole("button", { name: "Edit" }).click();
    const text = v.getByRole("textbox");
    const old = await text.inputValue();
    await shows(v.getByTitle("Not saved"));
    await shows(item(page, "README.md •"));
    const save = v.getByRole("button", { name: /^Save/ });
    assert.ok(await save.isDisabled(), "nothing to save yet");
    await text.fill(`${old}Hello\n`);
    await save.click();
    await called(page, "project_save", { slug, at: "repo", rel: "README.md", base: old, text: `${old}Hello\n`, force: false });
    await shows(v.getByRole("button", { name: "Edit" }));
    await hidden(v.getByTitle("Not saved"));
    await v.getByRole("button", { name: "Edit" }).click();
    await text.fill(`${old}Hello again\n`);
    await text.press("Meta+s");
    await called(page, "project_save", { slug, at: "repo", rel: "README.md", base: `${old}Hello\n`, text: `${old}Hello again\n`, force: false });
  });

  test("VW-03: a save that fails says why and keeps the edit", async () => {
    const page = await open("fail=project_save");
    const v = await openFile(page, "README.md");
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("textbox").fill("x");
    await v.getByRole("button", { name: /^Save/ }).click();
    await sawMsg(page, "Could not save README.md. project_save failed in the preview.");
    await shows(v.getByTitle("Not saved"));
  });

  test("VW-04: Discard drops the edit", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("textbox").fill("gone");
    await v.getByRole("button", { name: "Discard" }).click();
    await shows(v.getByRole("button", { name: "Edit" }));
    await shows(v.getByText("Why: uploads fail when the cache is", { exact: false }));
    await notCalled(page, "project_save");
  });

  test("VW-02, FI-05: an edit is kept while you look at another file", async () => {
    const page = await open();
    let v = await openFile(page, "README.md");
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("textbox").fill("draft text");
    await openFile(page, "brief.md");
    await shows(item(page, "README.md •"));
    await item(page, "README.md •").click();
    v = viewer(page, "README.md");
    assert.equal(await v.getByRole("textbox").inputValue(), "draft text");
  });

  test("VW-06, VW-05: a change on disk reloads the file; with an edit open it warns, then reloads or replaces", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    await preview(page, (pv) => pv.disk("README.md", "# Changed by a session\n"));
    await shows(v.getByText("# Changed by a session"), 6000); // VW-06: no edit open, it just reloads
    const warn = v.getByRole("alert").filter({ hasText: "README.md changed on disk since you started editing. Your edit is not saved yet." });
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("textbox").fill("mine\n");
    await preview(page, (pv) => pv.disk("README.md", "# Theirs\n"));
    await shows(warn, 6000);
    await warn.getByRole("button", { name: "Replace it with mine" }).click();
    await called(page, "project_save", { slug, at: "repo", rel: "README.md", text: "mine\n", force: true });
    await gone(warn);
    await shows(v.getByRole("button", { name: "Edit" }));
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("textbox").fill("mine again\n");
    await preview(page, (pv) => pv.disk("README.md", "# Theirs again\n"));
    await v.getByRole("button", { name: /^Save/ }).click(); // saved on top of a newer file: refused, the same warning
    await shows(warn, 6000);
    await warn.getByRole("button", { name: "Reload, drop my edit" }).click();
    await gone(warn);
    await shows(v.getByText("# Theirs again"));
    await shows(v.getByRole("button", { name: "Edit" }));
  });

  test("VW-06: &ondisk, a session keeps writing README.md and the open file follows", async () => {
    const page = await open("ondisk");
    const v = await openFile(page, "README.md");
    await shows(v.getByText("Edited by a session.").first(), 9000);
  });

  test("VW-08, VW-26: Markdown has Text, Preview and Changes; Preview renders it", async () => {
    const page = await open();
    const v = await openFile(page, "brief.md");
    const tabs = v.getByRole("tablist", { name: "View" }).getByRole("tab");
    assert.deepEqual(await tabs.allTextContents(), ["Text", "Preview", "Side by side", "Inline"]);
    await v.getByRole("tab", { name: "Preview" }).click();
    await shows(v.getByRole("heading", { name: "Brief" }));
  });

  test("VW-08: notes have no Changes tab", async () => {
    const page = await open();
    await page.getByRole("combobox", { name: "Whose files" }).selectOption({ label: "Project notes" });
    const v = await openFile(page, "plan.md");
    assert.deepEqual(await v.getByRole("tablist", { name: "View" }).getByRole("tab").allTextContents(), ["Text", "Preview"]);
  });

  test("VW-27: HTML preview runs no scripts and loads nothing from the web", async () => {
    const page = await open();
    const v = await openFile(page, "page.html");
    await v.getByRole("tab", { name: "Preview" }).click();
    const frame = page.frameLocator('iframe[title="Preview of page.html"]');
    await shows(frame.getByText("Hello"));
    await shows(frame.getByText("A page"));
    assert.equal(await frame.getByText("SCRIPT RAN").count(), 0);
    assert.equal(await v.locator("iframe").getAttribute("sandbox"), "");
  });

  test("VW-28: JSON shows as a tree; broken JSON says where and jumps there", async () => {
    const page = await open();
    let v = await openFile(page, "data.json");
    await v.getByRole("tab", { name: "Tree" }).click();
    await shows(v.getByText("3 items"));
    v = await openFile(page, "broken.json");
    await v.getByRole("tab", { name: "Tree" }).click();
    await shows(v.getByRole("alert").filter({ hasText: /^Line 3, column \d+: / }));
    await v.getByRole("button", { name: "Show line 3" }).click();
    assert.equal(await v.getByRole("tab", { name: "Text" }).getAttribute("aria-selected"), "true");
  });

  test("VW-09, VW-10: Changes compares with the branch point, inline or side by side", async () => {
    const page = await open();
    const v = await openFile(page, "src/upload/chunk.ts");
    await v.getByRole("tab", { name: "Inline" }).click();
    await called(page, "project_diff", { slug, at: "repo", rel: "src/upload/chunk.ts" });
    await shows(v.getByText("Compared with where it branched from main.", { exact: false }));
    await shows(v.getByText("export const wait = 200;").first());
    const how = v.getByRole("tablist", { name: "View" });
    await how.getByRole("tab", { name: "Side by side" }).click();
    assert.equal(await how.getByRole("tab", { name: "Side by side" }).getAttribute("aria-selected"), "true");
    await how.getByRole("tab", { name: "Inline" }).click();
    assert.equal(await how.getByRole("tab", { name: "Inline" }).getAttribute("aria-selected"), "true");
    await v.getByRole("tab", { name: "Text" }).click();
    await v.getByRole("button", { name: "Edit" }).click();
    await v.getByRole("tab", { name: "Inline" }).click();
    await shows(v.getByText("Your unsaved edit is not in this.", { exact: false }));
  });

  test("VW-10: a comparison that fails says why and goes back to Text", async () => {
    const page = await open("fail=project_diff");
    const v = await openFile(page, "README.md");
    await v.getByRole("tab", { name: "Inline" }).click();
    await sawMsg(page, "Could not compare the file. project_diff failed in the preview.");
    assert.equal(await v.getByRole("tab", { name: "Text" }).getAttribute("aria-selected"), "true");
  });

  test("VW-11: Wrap on / off, kept after a reload", async () => {
    const page = await open();
    let v = await openFile(page, "README.md");
    const wrap = v.getByRole("button", { name: "Wrap on" });
    assert.equal(await wrap.getAttribute("aria-pressed"), "true");
    await wrap.click();
    assert.equal(await v.getByRole("button", { name: "Wrap off" }).getAttribute("aria-pressed"), "false");
    await page.reload();
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    v = await openFile(page, "README.md");
    await shows(v.getByRole("button", { name: "Wrap off" }));
  });

  test("VW-12: Go to line marks the line and brings it into view; Go waits for a number", async () => {
    const page = await open();
    const v = await openFile(page, "src/upload/chunk.ts");
    await v.getByRole("button", { name: "Go to line" }).click();
    const n = v.getByRole("textbox", { name: "Line number" });
    const go = v.getByRole("button", { name: "Go", exact: true });
    assert.ok(await go.isDisabled());
    for (const bad of ["0", "abc"]) { await n.fill(bad); assert.ok(await go.isDisabled(), `Go with ${bad}`); }
    assert.equal(await inView(v.getByText(LINE120, { exact: true })), false);
    await n.fill("120");
    await go.click();
    await until(() => inView(v.getByText(LINE120, { exact: true })), "line 120 is not in view");
    await v.getByRole("button", { name: "Go to line" }).click();
    await v.getByRole("textbox", { name: "Line number" }).press("Escape");
    await gone(v.getByRole("textbox", { name: "Line number" }));
  });

  test("VW-13, VW-14: Find counts matches, steps both ways and wraps; Escape closes", async () => {
    const page = await open();
    const v = await openFile(page, "src/upload/chunk.ts");
    await v.getByText("// Sends a file in chunks.").click();
    await page.keyboard.press("Meta+f");
    const find = v.getByRole("search", { name: "Find in chunk.ts" });
    await shows(find);
    const box = find.getByRole("textbox", { name: "Text to find" });
    const count = find.getByRole("status");
    await box.fill("retries");
    await until(async () => (await count.textContent()) === "1 of 2", "1 of 2");
    await box.press("Enter");
    await until(async () => (await count.textContent()) === "2 of 2", "2 of 2");
    await box.press("Enter");
    await until(async () => (await count.textContent()) === "1 of 2", "wraps to 1 of 2");
    await box.press("Shift+Enter");
    await until(async () => (await count.textContent()) === "2 of 2", "back to 2 of 2");
    await find.getByRole("button", { name: "Next match" }).click();
    await until(async () => (await count.textContent()) === "1 of 2", "next");
    await find.getByRole("button", { name: "Previous match" }).click();
    await until(async () => (await count.textContent()) === "2 of 2", "previous");
    await box.press("Meta+g");
    await until(async () => (await count.textContent()) === "1 of 2", "⌘G");
    await box.fill("qqqq");
    await until(async () => (await count.textContent()) === "No match", "No match");
    assert.ok(await find.getByRole("button", { name: "Next match" }).isDisabled());
    await box.press("Escape");
    await gone(find);
    await v.getByRole("button", { name: "Find", exact: true }).click();
    await shows(find);
    await find.getByRole("button", { name: "Close find" }).click();
    await gone(find);
  });

  test("VW-15: Copy puts the text on the clipboard", async () => {
    const page = await open();
    const v = await openFile(page, "brief.md");
    await v.getByRole("button", { name: "Copy" }).click();
    await shows(v.getByRole("button", { name: "Copied" }));
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "# Brief\n\nWe build lanterns.\n");
    await shows(v.getByRole("button", { name: "Copy" }), 3000);
  });

  test("VW-16: Rename a file (Rename waits for a new name; Escape closes)", async () => {
    const page = await open();
    const v = await openFile(page, "brief.md");
    await menu(v, "Rename");
    const input = v.getByRole("textbox", { name: "New name" });
    assert.equal(await input.inputValue(), "brief.md");
    const submit = v.locator("form").getByRole("button", { name: "Rename" });
    assert.ok(await submit.isDisabled());
    await input.press("Escape");
    await gone(input);
    await menu(v, "Rename");
    await input.fill("brief2.md");
    await submit.click();
    await called(page, "project_rename", { slug, at: "repo", from: "brief.md", to: "brief2.md" });
    await shows(viewer(page, "brief2.md"));
    await shows(item(page, "brief2.md"));
  });

  test("VW-17: Trash a file after saying where it goes", async () => {
    const page = await open();
    const v = await openFile(page, "brief.md");
    await menu(v, "Trash");
    await shows(v.getByText("Move brief.md to the Trash? You can put it back from there."));
    await v.getByRole("menuitem", { name: "Keep" }).click();
    await gone(v.getByText("Move brief.md to the Trash?", { exact: false }));
    await notCalled(page, "project_trash");
    await menu(v, "Trash");
    await v.getByRole("menuitem", { name: "Move to Trash" }).click();
    await called(page, "project_trash", { slug, at: "repo", rel: "brief.md" });
    await shows(page.getByText(EMPTY));
    await gone(item(page, "brief.md"));
  });

  test("VW-16, VW-17: a refused rename or Trash says why", async () => {
    const page = await open("fail=project_rename,project_trash");
    const v = await openFile(page, "brief.md");
    await menu(v, "Rename");
    await v.getByRole("textbox", { name: "New name" }).fill("b.md");
    await v.getByRole("textbox", { name: "New name" }).press("Enter");
    await sawMsg(page, "Could not rename brief.md. project_rename failed in the preview.");
    await menu(v, "Trash");
    await v.getByRole("menuitem", { name: "Move to Trash" }).click();
    await sawMsg(page, "Could not move brief.md to the Trash. project_trash failed in the preview.");
  });

  test("VW-18: Finder shows the file in Finder (an error says why)", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    await menu(v, "Show in Finder");
    await called(page, "project_finder", { slug, at: "repo", rel: "README.md" });
    const bad = await open("fail=project_finder");
    await menu(await openFile(bad, "README.md"), "Show in Finder");
    await sawMsg(bad, "project_finder failed in the preview.");
  });

  test("VW-19, VW-20: Loading… while the file is read; an unreadable file says why and offers Try again", async () => {
    const slow = await open("hang=project_open");
    await item(slow, "README.md").click();
    await shows(viewer(slow, "README.md").getByText("Loading…"));
    const page = await open("fail=project_open");
    await item(page, "README.md").click();
    const v = viewer(page, "README.md");
    await shows(v.getByText("project_open failed in the preview."));
    await preview(page, (pv) => pv.fails.delete("project_open"));
    await v.getByRole("button", { name: "Try again" }).click();
    await shows(v.getByText("Why: uploads fail when the cache is", { exact: false }));
  });

  test("VW-22, VW-24: pictures show as images; Quick Look files say what they are; neither can be edited", async () => {
    const page = await open();
    let v = await openFile(page, "shot.png");
    await shows(v.getByRole("img", { name: "shot.png" }));
    await hidden(v.getByRole("button", { name: "Edit" }));
    await hidden(v.getByRole("tab", { name: "Text" }));
    v = await openFile(page, "deck.pptx");
    await shows(v.getByRole("img", { name: "deck.pptx" }));
    await shows(v.getByText("A picture of the first page, made by macOS Quick Look. Open the file in its app for the rest."));
  });

  test("VW-23, VW-25: a PDF shows in a frame; a file with no preview says so", async () => {
    const page = await open();
    let v = await openFile(page, "manual.pdf");
    await shows(v.locator('iframe[title="manual.pdf"]'));
    v = await openFile(page, "data.bin");
    await shows(v.getByText("This type of file has no preview. Open it, or show it in Finder."));
    await hidden(v.getByRole("button", { name: "Edit" }));
  });

  test("VW-30: the editor link hears which file is open and what is selected", async () => {
    const page = await open();
    const v = await openFile(page, "README.md");
    await called(page, "ide_selection", { slug, at: "repo", rel: "README.md", sel: null, text: "" });
    await v.getByRole("button", { name: "Edit" }).click();
    const text = v.getByRole("textbox");
    await text.evaluate((t) => { t.focus(); t.setSelectionRange(0, 7); });
    await text.press("Shift+ArrowRight");
    await called(page, "ide_selection", { slug, at: "repo", rel: "README.md", sel: [0, 0, 0, 8], text: "# Retry " });
  });
});

describe("your folder next to a session's copy", () => {
  test("a session's copy marks its changed files, counts them on folders, and opens one side by side", async () => {
    const page = await open();
    await page.getByRole("combobox", { name: "Whose files" }).selectOption({ label: "upload-bug’s copy" });
    await shows(side(page).getByText("2 files changed", { exact: false }));
    await shows(tree(page).getByRole("treeitem", { name: "src 2 changed", exact: true }));
    await tree(page).getByRole("treeitem", { name: "src 2 changed" }).click();
    await tree(page).getByRole("treeitem", { name: "upload 1 changed" }).click();
    await tree(page).getByRole("treeitem", { name: "chunk.ts changed", exact: true }).click();
    const v = viewer(page, "src/upload/chunk.ts");
    await called(page, "project_diff", { slug, at: "session:upload-bug", rel: "src/upload/chunk.ts" });
    assert.equal(await v.getByRole("tab", { name: "Side by side" }).getAttribute("aria-selected"), "true");
    await shows(v.getByRole("columnheader", { name: "Your folder" }));
    await shows(v.getByRole("columnheader", { name: "upload-bug’s copy" }));
    await shows(v.getByText("2 lines changed"));
    await v.getByRole("button", { name: "Open in Git" }).click();
    assert.equal(await page.getByRole("tab", { name: "Git", exact: true }).getAttribute("aria-selected"), "true");
  });

  test("a file another session changed says so; its name opens that session's copy", async () => {
    const page = await open();
    const v = await openFile(page, "src/upload/chunk.ts");
    assert.equal(await v.getByRole("tab", { name: "Text" }).getAttribute("aria-selected"), "true"); // your folder opens as text
    await shows(v.getByText("Also changed by", { exact: false }));
    await v.getByRole("button", { name: "upload-bug" }).click();
    assert.equal(await page.getByRole("combobox", { name: "Whose files" }).inputValue(), "session:upload-bug");
    await called(page, "project_open", { slug, at: "session:upload-bug", rel: "src/upload/chunk.ts" });
    await shows(viewer(page, "src/upload/chunk.ts").getByRole("columnheader", { name: "upload-bug’s copy" }));
  });

  test("with no file open: each session's changed files with its state, then what you opened; one click opens", async () => {
    const page = await open();
    const up = page.getByRole("group", { name: "upload-bug’s copy" });
    await shows(up.getByText("Working", { exact: true }));
    await shows(page.getByRole("group", { name: "docs-fix’s copy" }).getByText("Ready to merge", { exact: true }));
    await up.getByRole("button", { name: "src/upload/chunk.ts" }).click();
    await called(page, "project_open", { slug, at: "session:upload-bug", rel: "src/upload/chunk.ts" });
    assert.equal(await page.getByRole("combobox", { name: "Whose files" }).inputValue(), "session:upload-bug");
    assert.equal(await tree(page).getByRole("treeitem", { name: "chunk.ts changed" }).getAttribute("aria-selected"), "true");
    await page.getByRole("combobox", { name: "Whose files" }).selectOption({ label: "Your folder · main" });
    const recent = page.getByRole("region", { name: "Recently opened" });
    await shows(recent.getByText("upload-bug’s copy"));
    await resetCalls(page);
    await recent.getByRole("button", { name: /chunk\.ts/ }).click();
    await called(page, "project_open", { slug, at: "session:upload-bug", rel: "src/upload/chunk.ts" });
  });

  test("an empty project's landing teaches and offers the search", async () => {
    const page = await open("empty");
    await shows(page.getByText(EMPTY));
    await page.getByRole("button", { name: "Search file names" }).click();
    await until(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Search file names"), "the search box has no focus");
  });

  test("search says when it stopped at 200 names", async () => {
    const page = await open();
    await page.evaluate(async () => { for (let i = 0; i < 210; i++) await window.__TAURI_INTERNALS__.invoke("project_save", { slug: "lantern", at: "repo", rel: `many/f${i}.txt`, base: null, text: "", force: false }); });
    const search = page.getByRole("searchbox", { name: "Search file names" });
    await search.fill("chunk");
    await shows(tree(page).getByRole("treeitem", { name: "src/upload/chunk.ts" }));
    await hidden(page.getByText("Only the first 200 matches are shown.", { exact: false }));
    await search.fill("many/");
    await shows(page.getByText("Only the first 200 matches are shown. Type more of the name."));
  });

  test("≤820 px: the tree is a drawer; picking a file closes it; changes show inline", async () => {
    const page = await open("", { width: 760 });
    const toggle = page.getByRole("button", { name: "Files", exact: true });
    await hidden(side(page));
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await shows(side(page));
    await page.keyboard.press("Escape");
    await gone(side(page));
    await toggle.click();
    await page.getByRole("combobox", { name: "Whose files" }).selectOption({ label: "upload-bug’s copy" });
    await page.getByRole("searchbox", { name: "Search file names" }).fill("chunk");
    await tree(page).getByRole("treeitem", { name: "src/upload/chunk.ts" }).click();
    await gone(side(page));
    const v = viewer(page, "src/upload/chunk.ts");
    assert.deepEqual(await v.getByRole("tablist", { name: "View" }).getByRole("tab").allTextContents(), ["Text", "Changes"]);
    assert.equal(await v.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected"), "true");
    await hidden(v.getByRole("columnheader"));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing runs off the side");
  });
});

describe("file panel beside the terminal", () => {
  test("FP-01, FP-02, VW-07: a path clicked in a terminal opens beside it at that line; Close closes it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Click a path" }).click();
    await called(page, "project_locate", { term: "lantern--upload-bug", text: "src/upload/chunk.ts" });
    const panel = page.getByRole("complementary", { name: "File from the terminal" });
    await shows(panel.getByRole("region", { name: "File src/upload/chunk.ts" }));
    await until(() => inView(panel.getByText(LINE120, { exact: true })), "line 120 is not in view");
    await panel.getByRole("button", { name: "Close file" }).click();
    await gone(panel);
  });

  test("FP-01: a path that is not a file of the project says so", async () => {
    const page = await open();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("rinne-open-file", { detail: { term: "lantern--upload-bug", text: "nope.ts" } })));
    await sawMsg(page, "nope.ts is not a file of this project.");
  });

  test("FP-03: the panel divider moves with the arrow keys and resets on double-click", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Click a path" }).click();
    const grip = page.getByRole("separator", { name: "Resize the file panel" });
    assert.equal(await grip.getAttribute("aria-valuenow"), "520");
    await grip.focus();
    await grip.press("ArrowLeft");
    assert.equal(await grip.getAttribute("aria-valuenow"), "536");
    await grip.dblclick();
    assert.equal(await grip.getAttribute("aria-valuenow"), "520");
  });

  test("FP-07: rename in the panel follows the file; Trash closes it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Click a path" }).click();
    const panel = page.getByRole("complementary", { name: "File from the terminal" });
    await menu(panel, "Rename");
    await panel.getByRole("textbox", { name: "New name" }).fill("chunk2.ts");
    await panel.getByRole("textbox", { name: "New name" }).press("Enter");
    await called(page, "project_rename", { slug, at: "repo", from: "src/upload/chunk.ts", to: "src/upload/chunk2.ts" });
    await shows(panel.getByRole("region", { name: "File src/upload/chunk2.ts" }));
    await menu(panel, "Trash");
    await panel.getByRole("menuitem", { name: "Move to Trash" }).click();
    await called(page, "project_trash", { slug, at: "repo", rel: "src/upload/chunk2.ts" });
    await gone(panel);
  });

  test("FP-04, FP-05: a change Claude Code proposes waits first; Accept saves it", async () => {
    const page = await open("ide");
    const panel = page.getByRole("complementary", { name: "Proposed change" });
    await shows(panel.getByText("Change to chunk.ts"));
    await shows(panel.getByText("Claude Code in upload-bug · src/upload/chunk.ts", { exact: false }));
    await shows(panel.getByText("Accept saves it in upload-bug’s own copy. Reject tells Claude Code no."));
    await page.getByRole("button", { name: "Click a path" }).click();
    await called(page, "project_locate");
    await shows(panel); // the proposed change still comes first
    await panel.getByRole("button", { name: "Accept" }).click();
    await called(page, "ide_answer", { id: 1, accept: true });
    await gone(panel);
    await shows(page.getByRole("complementary", { name: "File from the terminal" }));
  });

  test("FP-06: Reject tells Claude Code no; a failed answer says why", async () => {
    const page = await open("ide");
    await page.getByRole("button", { name: "Reject" }).click();
    await called(page, "ide_answer", { id: 1, accept: false });
    await gone(page.getByRole("complementary", { name: "Proposed change" }));
    const bad = await open("ide&fail=ide_answer");
    await bad.getByRole("button", { name: "Accept" }).click();
    await sawMsg(bad, "Could not save the change to chunk.ts. ide_answer failed in the preview.");
    await bad.getByRole("button", { name: "Reject" }).click();
    await sawMsg(bad, "Could not answer Claude Code. ide_answer failed in the preview.");
  });
});
