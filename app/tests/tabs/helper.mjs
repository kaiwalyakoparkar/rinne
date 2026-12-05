// Shared by the project tab suites (npm run test:tabs). Every "where is it on the page" decision that is not a
// visible word lives here, so a redesign of the tabs updates this one file.
// The preview's query flags and its call log (window.__calls) are documented at the top of app/src/preview.tsx.
import { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";

export const BASE = (process.env.PREVIEW_URL ?? "http://localhost:1420").replace(/\/$/, "");
let browser;
const contexts = new Set();
const pages = new Set();

/** Call once per suite: one browser per file, a fresh page (so fresh sample data) per test. A test fails if the page
 * threw an error nobody caught. */
export function setup() {
  before(async () => { browser = await chromium.launch(); });
  afterEach(async () => {
    const errors = [...pages].flatMap((p) => p.errors);
    pages.clear();
    for (const c of contexts) await c.close();
    contexts.clear();
    assert.deepEqual(errors, [], "the page threw");
  });
  after(async () => { await browser?.close(); });
}

async function load(url, { width = 1288, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, permissions: ["clipboard-read", "clipboard-write"] });
  contexts.add(ctx);
  ctx.setDefaultTimeout(5000);
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  pages.add(page);
  await page.goto(url);
  return page;
}

/** The project page of "lantern" (preview.html?project) on `tab`. `flags`: preview.tsx query flags, like "empty" or
 * "fail=task_list&waiting=upload-bug". `opts.width` / `opts.height`: the window. */
export async function openTab(tab, flags = "", opts) {
  const page = await load(`${BASE}/preview.html?project${flags ? `&${flags}` : ""}`, opts);
  await goTab(page, tab);
  return page;
}

/** The whole app (preview.html) on the Sessions page with the first project ("Lantern") picked. */
export async function openShell(flags = "", opts) {
  const page = await load(`${BASE}/preview.html${flags ? `?${flags}` : ""}`, opts);
  await page.getByRole("navigation", { name: "Main" }).first().getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByRole("tablist", { name: "Project" }).or(page.getByRole("button", { name: "Choose a repo folder…" })).waitFor();
  return page;
}

/** Shows that tab (a click on the tab already shown would leave it in the real app, so that one is not clicked). */
export async function goTab(page, name) {
  const tab = page.getByRole("tab", { name, exact: true });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await until(async () => (await tab.getAttribute("aria-selected")) === "true", `tab ${name} is not selected`);
}
export const selectedTab = (page) => page.getByRole("tab", { selected: true }).first();

/** The preview's message line: what onError, onOpenSession, onNewSession and the other tab callbacks said last. */
export const msg = (page) => page.locator("#msg");
export async function sawMsg(page, text) {
  await until(async () => (await msg(page).textContent()).includes(text), () => `message line has no "${text}"`);
}
/** The options of the last New session request: `new session {…}` on the message line. */
export async function newSessionAsked(page) {
  await sawMsg(page, "new session ");
  return JSON.parse((await msg(page).textContent()).slice("new session ".length));
}
/** The app's error banner (the whole app, not ?project). */
export const banner = (page) => page.getByRole("alert").filter({ has: page.getByRole("button", { name: "Dismiss" }) });

/** Every call of `cmd` so far, with its arguments. */
export const callsOf = (page, cmd) => page.evaluate((c) => window.__calls.filter((x) => x.cmd === c).map((x) => x.args), cmd);
export const resetCalls = (page) => page.evaluate(() => window.__resetCalls());
/** Waits until `cmd` ran with arguments holding every key of `args` with an equal value. Returns those arguments. */
export async function called(page, cmd, args = {}, timeout = 5000) {
  let hit;
  await until(async () => (hit = (await callsOf(page, cmd)).find((a) => Object.entries(args).every(([k, v]) => isDeepStrictEqual(a?.[k], v)))), async () => `${cmd} did not run with ${JSON.stringify(args)}. It ran with: ${JSON.stringify(await callsOf(page, cmd)).slice(0, 1200)}`, timeout);
  return hit;
}
export async function notCalled(page, cmd, args = {}) {
  const hit = (await callsOf(page, cmd)).find((a) => Object.entries(args).every(([k, v]) => isDeepStrictEqual(a?.[k], v)));
  assert.equal(hit, undefined, `${cmd} should not have run with ${JSON.stringify(args)}`);
}
/** Runs `f` in the page with the preview's controls (window.__preview: pick, fails, hangs, disk, addSession). */
export const preview = (page, f, arg) => page.evaluate(`(${f})(window.__preview, ${JSON.stringify(arg ?? null)})`);

/** Waits until it is visible (the first match). */
export const shows = (loc, timeout = 5000) => loc.first().waitFor({ state: "visible", timeout });
/** Waits until nothing it matches is visible. */
export const gone = (loc, timeout = 5000) => until(async () => (await loc.filter({ visible: true }).count()) === 0, "still visible", timeout);
export const hidden = async (loc) => assert.equal(await loc.filter({ visible: true }).count(), 0, "should not be visible");

/** The smallest part of the page that holds the text `text` and a control named `name`: a row, or a card's header.
 * Click `row(page, "Docs", "Edit").getByRole("button", { name: "Edit" })`, or use `control()` for that. */
export function row(scope, text, name, role = "button") {
  const page = scope.page?.() ?? scope;
  return scope.locator("*", { has: page.getByText(text, { exact: true }) }).filter({ has: page.getByRole(role, { name, exact: true }) }).last();
}
/** The control named `name` on the row that shows `text`. */
export const control = (scope, text, name, role = "button") => row(scope, text, name, role).getByRole(role, { name, exact: true });
/** The card, section or list item that has the heading `name` (a Plan phase, an Overview track, a Git repo). */
export function card(scope, name) {
  const page = scope.page?.() ?? scope;
  return scope.locator("section, article, li, [role=group], [role=listitem], [role=region]", { has: page.getByRole("heading", { name, exact: true }) }).last();
}
/** The smallest part of the page that holds both texts (strings match a whole text exactly). */
export function near(scope, text, other) {
  const page = scope.page?.() ?? scope;
  return scope.locator("*", { has: page.getByText(text, { exact: true }) }).filter({ has: page.getByText(other, { exact: true }) }).last();
}

/** True when the texts first appear in this order in the page. */
export async function inOrder(page, texts) {
  const at = await page.evaluate((ts) => ts.map((t) => document.body.textContent.indexOf(t)), texts);
  assert.ok(at.every((n) => n >= 0), `missing: ${texts.filter((_, i) => at[i] < 0).join(", ")}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, `not in this order: ${texts.join(" | ")}`);
}
/** Whether the element is (at least partly) inside the window. */
export const inView = (loc) => loc.first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; });

/** Polls `f` until it returns something truthy; fails with `why` (a string, or a function making one) after `timeout`. */
export async function until(f, why = "timed out", timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) assert.fail(typeof why === "function" ? await why() : why);
    await new Promise((r) => setTimeout(r, 100));
  }
}
