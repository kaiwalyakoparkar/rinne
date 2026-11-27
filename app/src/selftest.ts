// In-app self-test (only when the app is started with RINNE_SELFTEST=1): drives the real UI by DOM events against
// the real backend, hc and Claude Code, saves pictures of each screen, then reports to <RINNE_HOME>/selftest.json and
// quits. Never accepts a prompt on the user's behalf: Claude Code's folder-trust question is only checked for, then
// cancelled (Ctrl+C or Escape). Never signs in, pushes or posts anything.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { toPng } from "html-to-image";

type Step = { step: string; ok: boolean; detail: string };
const steps: Step[] = [];
const shots: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = () => document.body.innerText;
const SCORE = "def score(output, label):\n    ok = output.strip() == label\n    return {'score': 1.0 if ok else 0.0, 'failed': [] if ok else ['exact match']}\n";

async function waitFor<T>(what: string, f: () => T | null | undefined | false, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = f();
    if (v) return v as T;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function button(label: string | RegExp): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("button, a, [role=tab], [role=switch]")];
  return all.find((b) => (typeof label === "string" ? b.innerText.trim() === label || b.getAttribute("aria-label") === label : label.test(b.innerText.trim()))) ?? null;
}
async function click(label: string | RegExp, ms = 20000) {
  const b = await waitFor(`button ${label}`, () => { const x = button(label); return x && !(x as HTMLButtonElement).disabled ? x : null; }, ms);
  b.click();
  await sleep(300);
}
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
async function fill(placeholder: string, value: string) {
  const el = await waitFor(`field ${placeholder}`, () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[placeholder="${placeholder}"]`));
  setValue(el, value);
  await sleep(150);
}
/** The input inside the <label> whose text starts with `label`. */
async function fillLabel(label: string, value: string) {
  const el = await waitFor(`field ${label}`, () => [...document.querySelectorAll("label")].find((l) => l.innerText.trim().startsWith(label))?.querySelector<HTMLInputElement>("input"));
  setValue(el, value);
  await sleep(150);
}
const terminalText = () => [...document.querySelectorAll(".xterm-rows")].map((r) => (r as HTMLElement).innerText).join("\n");
function key(k: string, opts: KeyboardEventInit = {}) {
  const ta = document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
  if (!ta) throw new Error("no terminal input");
  ta.focus();
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...opts }));
}
async function shot(name: string) {
  try {
    const url = await toPng(document.body, { pixelRatio: 1, cacheBust: true });
    shots.push(await invoke<string>("selftest_save_png", { name, dataUrl: url }));
  } catch (e) {
    shots.push(`${name}: picture failed: ${e}`);
  }
}

async function step(name: string, f: () => Promise<string | void>) {
  try {
    const d = await f();
    steps.push({ step: name, ok: true, detail: d ?? "" });
  } catch (e) {
    steps.push({ step: name, ok: false, detail: `${e}\n--- screen ---\n${text().slice(0, 900)}` });
  }
}

export async function selftest() {
  await sleep(1500);
  await step("onboarding shows", async () => { await waitFor("welcome", () => text().includes("Turn good chats into workflows")); await shot("01-welcome"); });
  await step("onboarding: Claude Code and Python found", async () => {
    await click("Get started");
    await waitFor("checks finished", () => text().includes("Connect your AI") && !text().includes("Checking…"), 30000);
    if (!text().includes("Signed in")) throw new Error("Claude Code not reported as signed in");
    if (!text().includes("Ready")) throw new Error("Python 3.10+ not reported ready");
    await shot("02-connect-ai");
    return "Signed in · Ready";
  });
  await step("onboarding: GitHub status and add the example workflow", async () => {
    await click("Continue");
    await waitFor("GitHub row", () => text().includes("GitHub CLI") && !text().includes("Checking…"), 30000);
    const gh = text().includes("Logged in") ? "GitHub signed in" : text().includes("Not installed") ? "gh not installed" : "gh not signed in";
    await shot("03-add-tools");
    await click(/^(Continue|Skip for now)$/);
    await click("Add example");
    await waitFor("Added", () => text().includes("60 sample issues"), 180000);
    await click("Finish");
    await click("Tune the example");
    await waitFor("workflow page", () => text().includes("Rounds, rules and labels"));
    return `${gh}; issue-triage created`;
  });
  await step("harness: labels tab decrypts training labels", async () => {
    await click(/Labels$/);
    await waitFor("labels", () => text().includes("Your labels"));
    const rows = document.querySelectorAll("table.t tbody tr").length;
    if (rows !== 40) throw new Error(`expected 40 training rows, got ${rows}`);
    await shot("04-labels");
    return `${rows} rows`;
  });
  await step("theme: dark mode toggles", async () => {
    await click("Switch to dark mode");
    if (document.querySelector(".app")?.getAttribute("data-theme") !== "dark") throw new Error("data-theme is not dark");
    await shot("05-dark");
    await click("Switch to light mode");
  });

  // A small real loop: create a workflow from the UI, run one round asking first, veto, roll back to v1.
  await step("harness: new workflow from the UI", async () => {
    const cases = await invoke<string>("selftest_cases");
    await click("New workflow");
    await fill("issue-triage", "echo-probe");
    await fill("You label GitHub issues for this repository. Choose every label from the allowed list that applies.", "Repeat the last word of the input exactly as written, nothing else.");
    await fill("/path/to/cases.jsonl", cases);
    await fillLabel("Holdout", "2");
    const code = await waitFor("score code", () => document.querySelector<HTMLTextAreaElement>("textarea.mono"));
    setValue(code, SCORE);
    await click("Create workflow");
    await waitFor("workflow page", () => text().includes("Rounds, rules and labels"));
  });
  await step("harness: real loop round asks first; Veto reverts it untested", async () => {
    await fillLabel("Rounds", "1");
    await fillLabel("Runs per case", "1");
    const ask = await waitFor("ask box", () => [...document.querySelectorAll("label")].find((l) => l.innerText.includes("Ask me before testing"))?.querySelector<HTMLInputElement>("input"));
    ask.click();
    await click(/^Run baseline and rounds/);
    await waitFor("proposal card", () => text().includes("The tuner proposes one change"), 300000);
    await shot("06-proposal");
    await click("Veto");
    await waitFor("vetoed round", () => text().includes("Vetoed") && !text().includes("Running ·"), 120000);
    await shot("07-rounds");
    return "baseline ran, proposal shown, vetoed";
  });
  await step("harness: versions roll back to v1", async () => {
    await click(/Final check$/);
    await click("Use v1");
    await waitFor("now using", () => text().includes("Now using v1."));
    await shot("08-final");
  });

  const repo = await invoke<string>("selftest_repo");
  const term = "selftest-repo--probe-one";
  await step("sessions: add a repo", async () => {
    await click("Sessions");
    await fill("/path/to/repo", repo);
    await click("Add");
    await waitFor("project", () => text().includes("selftest-repo"));
  });
  await step("sessions: real Claude Code session in its own copy shows in the app's terminal", async () => {
    await click(/New session/);
    await fill("upload-bug", "probe-one");
    await fill("Fix #451: crash when the cache folder is missing", "Say hello in one word.");
    await click(/^Start session/);
    const t = await waitFor("Claude Code in the terminal", () => { const s = terminalText(); return /trust|Claude Code|Welcome/i.test(s) ? s : null; }, 90000);
    await shot("09-session");
    return t.split("\n").map((l) => l.trim()).filter(Boolean).slice(1, 4).join(" | ");
  });
  await step("sessions: resizing the window resizes the terminal", async () => {
    const before = await invoke<[number, number]>("selftest_term_size", { term });
    await getCurrentWindow().setSize(new LogicalSize(980, 680));
    await sleep(1500);
    const after = await invoke<[number, number]>("selftest_term_size", { term });
    await getCurrentWindow().setSize(new LogicalSize(1280, 860));
    await sleep(800);
    if (before[0] === after[0] && before[1] === after[1]) throw new Error(`terminal stayed ${before}`);
    return `${before.join("×")} → ${after.join("×")}`;
  });
  await step("sessions: a session opens in its own window (for another monitor)", async () => {
    await click("Open in window");
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const v = await invoke<string[]>("selftest_views");
      const pop = v.find((k) => k.startsWith("term-") && k.endsWith(`|${term}`));
      if (pop && v.includes(`main|${term}`)) return `main and ${pop.split("|")[0]} both attached`;
      await sleep(300);
    }
    throw new Error(`views: ${(await invoke<string[]>("selftest_views")).join(", ")}`);
  });
  await step("sessions: Ctrl+C reaches Claude Code", async () => {
    key("c", { ctrlKey: true, code: "KeyC", keyCode: 67 } as KeyboardEventInit);
    await sleep(400);
    key("c", { ctrlKey: true, code: "KeyC", keyCode: 67 } as KeyboardEventInit);
    await waitFor("session ends", () => text().includes("This session"), 30000);
    return "Claude Code quit on Ctrl+C";
  });
  await step("sessions: Resume a stopped session", async () => {
    await click("Resume");
    await waitFor("Claude Code again", () => /trust|Claude Code|Welcome/i.test(terminalText()), 90000);
    key("Escape", { code: "Escape", keyCode: 27 } as KeyboardEventInit);
    await waitFor("session ends again", () => text().includes("This session"), 30000);
  });
  await step("sessions: the window stays responsive while a session floods output", async () => {
    await invoke<string>("selftest_flood_session");
    await click("Overview");
    await click("Open sessions");
    await click("flood", 30000);
    await waitFor("flood output", () => terminalText().includes("RINNE-FLOOD"), 30000);
    let last = performance.now(), worst = 0;
    const t = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 100);
    const t0 = performance.now();
    await click("Overview");
    await waitFor("overview", () => text().includes("TRACKS") || text().includes("Tracks"));
    const tab = performance.now() - t0;
    await click("Open sessions");
    await sleep(4000);
    clearInterval(t);
    await shot("10a-flood");
    if (worst > 1000) throw new Error(`UI froze for ${Math.round(worst)} ms`);
    if (tab > 2000) throw new Error(`switching tabs took ${Math.round(tab)} ms`);
    return `longest pause ${Math.round(worst)} ms; tab switch ${Math.round(tab)} ms`;
  });
  await step("sessions: connection lost shows, and Reconnect brings the session back", async () => {
    const pid = await invoke<number>("selftest_kill_hc");
    await waitFor("lost screen", () => text().includes("Lost the terminal"), 20000);
    await shot("10b-lost");
    await click("Reconnect");
    await waitFor("reconnected", () => !text().includes("Lost the terminal") && /RINNE-FLOOD|FLOOD-DONE/.test(terminalText()), 30000);
    return `killed hc ${pid}; reconnected`;
  });
  await step("gate: an outside write waits in the Inbox and Approve releases it", async () => {
    await invoke("selftest_hook");
    await waitFor("Inbox badge", () => document.querySelector('[aria-label="1 waiting"]'), 15000);
    await click(/^Inbox/);
    await click(/Review ›$/);
    await waitFor("approval card", () => text().includes("git push origin rinne/probe"));
    await shot("10-approval");
    await click("Approve");
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      const a = await invoke<string | null>("selftest_read_hook_answer");
      if (a) {
        if (!a.includes('"allow"')) throw new Error(`hook got ${a}`);
        return "hook answered allow";
      }
      await sleep(300);
    }
    throw new Error("hook never got an answer");
  });
  await step("bots: create and start a bot; Pause and Stop it", async () => {
    await click("New bot");
    await fill("e.g. Triage bot", "Probe bot");
    await fill("/path/to/repo", repo);
    await fill("e.g. When I ask, read new issues and suggest labels and a priority.", "Say hello in one word.");
    await click(/^Create and start/);
    await waitFor("bot running", () => button("Pause") || button("Stop"), 60000);
    await waitFor("bot terminal", () => /trust|Claude Code|Welcome/i.test(terminalText()), 90000);
    await shot("11-bot");
    if (button("Pause")) await click("Pause");
    await click("Stop");
    await waitFor("bot stopped", () => button(/^(Restart|Start)$/), 30000);
    if (document.querySelector(".banner")) throw new Error(`error shown: ${document.querySelector(".banner")!.textContent}`);
    return "started, paused, stopped";
  });
  await step("connections: agents, GitHub and tools", async () => {
    await click("Connections");
    await waitFor("connections", () => text().includes("Agent CLIs") && text().includes("GitHub CLI") && !text().includes("Checking…"), 30000);
    await shot("12-connections");
  });
  await step("home", async () => { await click("Home"); await waitFor("home", () => text().includes("What do you need?")); await shot("13-home"); });

  const ok = steps.every((s) => s.ok);
  await invoke("selftest_report", { report: { ok, steps, shots } });
}
