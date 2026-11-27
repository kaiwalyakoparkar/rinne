// In-app self-test (only when the app is started with RINNE_SELFTEST=1): drives the real UI by DOM events against
// the real backend, hc and Claude Code, then reports to <RINNE_HOME>/selftest.json and quits. Never accepts a prompt
// on the user's behalf: Claude Code's folder-trust question is only checked for, then cancelled.
import { invoke } from "@tauri-apps/api/core";

type Step = { step: string; ok: boolean; detail: string };
const steps: Step[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = () => document.body.innerText;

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
async function click(label: string | RegExp) {
  const b = await waitFor(`button ${label}`, () => { const x = button(label); return x && !(x as HTMLButtonElement).disabled ? x : null; });
  b.click();
  await sleep(300);
}
async function fill(placeholder: string, value: string) {
  const el = await waitFor(`field ${placeholder}`, () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[placeholder="${placeholder}"]`));
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(150);
}
const terminalText = () => [...document.querySelectorAll(".xterm-rows")].map((r) => (r as HTMLElement).innerText).join("\n");

async function step(name: string, f: () => Promise<string | void>) {
  try {
    const d = await f();
    steps.push({ step: name, ok: true, detail: d ?? "" });
  } catch (e) {
    steps.push({ step: name, ok: false, detail: `${e}\n--- screen ---\n${text().slice(0, 800)}` });
  }
}

export async function selftest() {
  await sleep(1500);
  await step("onboarding shows", async () => { await waitFor("welcome", () => text().includes("Turn good chats into workflows")); });
  await step("onboarding: Claude Code and Python found", async () => {
    await click("Get started");
    await waitFor("Connect your AI", () => text().includes("Connect your AI"));
    await waitFor("checks finished", () => !text().includes("Checking…"), 30000);
    if (!text().includes("Signed in")) throw new Error("Claude Code not reported as signed in");
    if (!text().includes("Ready")) throw new Error("Python 3.10+ not reported ready");
    return "Signed in · Ready";
  });
  await step("onboarding: add the example workflow", async () => {
    await click("Continue");
    await click(/^(Continue|Skip for now)$/);
    await click("Add example");
    await waitFor("Added", () => text().includes("60 sample issues"), 30000);
    await click("Finish");
    await click("Tune the example");
    await waitFor("workflow page", () => text().includes("Rounds, rules and labels"));
    return "issue-triage created and opened";
  });
  await step("harness: labels tab decrypts training labels", async () => {
    await click(/Labels$/);
    await waitFor("labels", () => text().includes("Your labels"));
    const rows = document.querySelectorAll("table.t tbody tr").length;
    if (rows !== 40) throw new Error(`expected 40 training rows, got ${rows}`);
    return `${rows} rows; holdout sealed: ${text().includes("Sealed")}`;
  });
  await step("theme: dark mode toggles", async () => {
    await click("Switch to dark mode");
    if (document.querySelector(".app")?.getAttribute("data-theme") !== "dark") throw new Error("data-theme is not dark");
    await click("Switch to light mode");
  });
  const repo = await invoke<string>("selftest_repo");
  await step("sessions: add a repo", async () => {
    await click("Sessions");
    await fill("/path/to/repo", repo);
    await click("Add repo");
    await waitFor("project", () => text().includes("selftest-repo"));
  });
  await step("sessions: start a real Claude Code session in its own copy", async () => {
    await click(/New session/);
    await fill("upload-bug", "probe-one");
    await fill("Fix #451: crash when the cache folder is missing", "Say hello in one word.");
    await click(/^Start session/);
    const t = await waitFor("Claude Code in the terminal", () => { const s = terminalText(); return /trust|Claude Code|Welcome/i.test(s) ? s : null; }, 90000);
    return t.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6).join(" | ");
  });
  await step("sessions: typing reaches the terminal (Escape cancels the trust question)", async () => {
    const ta = await waitFor("xterm input", () => document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea"));
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    await waitFor("session ends", () => text().includes("This session") || /exit|bye/i.test(terminalText()), 30000);
    return "Escape delivered; session left";
  });
  await step("gate: an outside write waits in the Inbox and Approve releases it", async () => {
    await invoke("selftest_hook");
    await waitFor("Inbox badge", () => document.querySelector('[aria-label="1 waiting"]'), 15000);
    await click(/^Inbox/);
    await click(/Review ›$/);
    await waitFor("approval card", () => text().includes("git push origin rinne/probe"));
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
  await step("connections: agent CLI status", async () => {
    await click("Connections");
    await waitFor("connections", () => text().includes("Agent CLIs") && !text().includes("Checking…"), 30000);
  });
  const ok = steps.every((s) => s.ok);
  await invoke("selftest_report", { report: { ok, steps } });
}
