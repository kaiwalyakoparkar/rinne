// In-app self-test (only when the app is started with RINNE_SELFTEST=1): drives the real UI by DOM events against
// the real backend, hc and Claude Code, saves pictures of each screen, then reports to <RINNE_HOME>/selftest.json and
// quits. Claude Code's folder-trust question is answered Yes only for the bot's copy of the throwaway self-test repo
// (by clicking Rinne's own "Trust and continue" card); the session steps only check the card shows, then cancel.
// Never signs in, pushes or posts anything.
import { pickAnswer } from "./pick";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { toPng } from "html-to-image";
import { liveTerms } from "./pages/SessionView";

type Step = { step: string; ok: boolean; detail: string };
const steps: Step[] = [];
const shots: string[] = [];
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
async function click(label: string | RegExp, ms = 20000) {
  const b = await waitFor(`button ${label}`, () => { const x = button(label); return x && !(x as HTMLButtonElement).disabled ? x : null; }, ms);
  b.click();
  await sleep(300);
}
/** Opens a Harness job's Details (the expert tabs), if it is not open. */
async function openDetails() {
  const b = await waitFor("Details", () => document.getElementById("hx-det-h"));
  if (b.getAttribute("aria-expanded") !== "true") { b.click(); await sleep(300); }
}
/** The sessions list can be hidden (⌘\\): show it before a step that uses it. */
async function showSessionsList() {
  if (button("Show sessions list")) await click("Show sessions list");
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
/** What each open terminal shows, from its buffer, not its drawn rows: those wait for animation frames, which stop
 * while the window is covered by another app (that made "flood output" and "reconnected" time out). */
const terminalText = () => [...liveTerms].map((t) => { const b = t.buffer.active; return Array.from({ length: t.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? "").join("\n"); }).join("\n");
function key(k: string, opts: KeyboardEventInit = {}) {
  const ta = document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
  if (!ta) throw new Error("no terminal input");
  ta.focus();
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...opts }));
}
/** Fails after `ms` instead of waiting forever, so a stuck call becomes a failed step and the report still gets written. */
function within<T>(what: string, p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`timed out after ${Math.round(ms / 1000)} s: ${what}`)), ms))]);
}
async function shot(name: string) {
  try {
    const url = await within(`picture ${name}`, toPng(document.body, { pixelRatio: 1, cacheBust: true }), 20000);
    shots.push(await invoke<string>("selftest_save_png", { name, dataUrl: url }));
  } catch (e) {
    shots.push(`${name}: picture failed: ${e}`);
  }
}

/** New bot: its name, the self-test repo, a one-line job; Create and start. */
async function newBot(name: string, repo: string) {
  await click("New bot");
  await fill("Name your bot", name);
  await fill("or paste its path", repo);
  setValue(await waitFor("its first message", () => document.querySelector<HTMLTextAreaElement>("textarea.bs-bubble")), "Say hello in one word.");
  await sleep(150);
  await click(/^Create and start/);
}
/** RINNE_SELFTEST_ONLY: run only the steps whose name matches (set onboarded in settings.json to skip the welcome). */
let only: RegExp | null = null;
async function step(name: string, f: () => Promise<string | void>, ms = 420000) {
  if (only && !only.test(name)) return;
  try {
    const d = await within(`step "${name}"`, f(), ms);
    steps.push({ step: name, ok: true, detail: d ?? "" });
  } catch (e) {
    steps.push({ step: name, ok: false, detail: `${e}\n--- screen ---\n${text().slice(0, 900)}` });
  }
}

export async function selftest() {
  // The content security policy (tauri.conf.json) must not block anything Rinne itself does.
  const blocked: string[] = [];
  document.addEventListener("securitypolicyviolation", (e) => blocked.push(`${e.violatedDirective}: ${e.blockedURI || "inline"} (${e.sourceFile}:${e.lineNumber})`));
  only = await invoke<string | null>("selftest_only").then((p) => (p ? new RegExp(p) : null), () => null);
  await sleep(1500);
  await step("onboarding shows", async () => { await waitFor("welcome", () => text().includes("Work with Claude Code, and teach it the jobs you repeat")); await shot("01-welcome"); });
  await step("onboarding: Claude Code and Python found", async () => {
    await click("Get started");
    await waitFor("checks finished", () => text().includes("Connect your AI") && !text().includes("Checking…"), 30000);
    if (!text().includes("Signed in")) throw new Error("Claude Code not reported as signed in");
    if (!text().includes("Ready")) throw new Error("Python 3.10+ not reported ready");
    await shot("02-connect-ai");
    return "Signed in · Ready";
  });
  await step("onboarding: GitHub status; the example is the 20 sample issues, not practised yet; Start practising asks how much", async () => {
    await click("Continue");
    await waitFor("GitHub row", () => text().includes("GitHub CLI") && !text().includes("Checking…"), 30000);
    const gh = text().includes("Logged in") ? "GitHub signed in" : text().includes("Not installed") ? "gh not installed" : "gh not signed in";
    await shot("03-add-tools");
    await click(/^(Continue|Skip for now)$/);
    await click("Add example");
    await waitFor("Added", () => text().includes("16 to practise on"), 60000);
    await click("Finish");
    await click("Open the example");
    await waitFor("its job page", () => document.querySelector(".hx-hero h1")?.textContent === "Tag issues");
    if (!text().includes("Not practised yet") || !button("Start practising")) throw new Error("a job that never practised should say so and offer Start practising");
    if (/\b0 %/.test(document.querySelector(".hx-hero")!.textContent ?? "")) throw new Error("shows 0 % for a job that never practised");
    // Start practising asks how much first, with the cost; Escape closes it and nothing starts.
    await click("Start practising");
    const dlg = await waitFor("How much should it practise? dialog", () => document.querySelector<HTMLElement>('[role=dialog][aria-labelledby="hx-pd-h"]'));
    const cost = await waitFor("its cost", () => dlg.textContent?.match(/About \d+ Claude runs[^.]*\./)?.[0], 15000);
    const picked = [...dlg.querySelectorAll<HTMLLabelElement>("label.hx-pick")].find((l) => l.querySelector<HTMLInputElement>("input[type=radio]")?.checked)?.querySelector("b")?.textContent;
    if (picked !== "Normal") throw new Error(`the job's own choice (Normal) is not picked: ${picked}`);
    if (!dlg.contains(document.activeElement)) throw new Error("focus is not in the dialog");
    await shot("03b-hx-how-much");
    dlg.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("Escape closes it", () => !document.querySelector('[role=dialog][aria-labelledby="hx-pd-h"]'), 3000);
    if ((await invoke<{ running: boolean }[]>("workflow_list")).some((w) => w.running)) throw new Error("Escape started a practice");
    return `${gh}; Tag issues: not practised yet; Start practising asks first: ${picked}, ${cost} Escape closed it`;
  });
  await step("harness: Details' tabs open; the right-answers tab decrypts them", async () => {
    await openDetails();
    await click(/Labels$/);
    await waitFor("right answers", () => text().includes("Your labels"));
    const rows = document.querySelectorAll("table.t tbody tr").length;
    if (rows !== 16) throw new Error(`expected 16 practice examples, got ${rows}`);
    await shot("04-labels");
    return `${rows} rows`;
  });
  await step("theme: dark mode toggles", async () => {
    await click("Switch to dark mode");
    if (document.querySelector(".app")?.getAttribute("data-theme") !== "dark") throw new Error("data-theme is not dark");
    await shot("05-dark");
    await click("Switch to light mode");
  });

  // A small real practice: the 4 questions on the sample issues, Quick try with Ask me on, skip the coach's idea from
  // the Inbox, then Details on the same job (it saw the run; versions roll back).
  const JOB = "Tag issues 2";
  let job = "";
  const railItem = () => document.querySelector<HTMLElement>(`.rail-item[title="${JOB}"]`);
  await step("harness: the 4 questions on the sample issues", async () => {
    await click("Harness");
    await click("New job");
    const pick = await waitFor("starting point Tag issues", () => [...document.querySelectorAll<HTMLLabelElement>("label.hx-pick")].find((l) => l.innerText.trim().startsWith("Tag issues"))?.querySelector<HTMLInputElement>("input"));
    pick.click();
    const name = await waitFor("name filled in", () => [...document.querySelectorAll("label")].find((l) => l.innerText.trim().startsWith("Name"))?.querySelector<HTMLInputElement>("input"));
    await waitFor(`the name ${JOB} (Tag issues is taken)`, () => name.value === JOB, 5000);
    await click("Next");
    await waitFor("20 examples", () => /20 examples/.test(text()));
    await click("Next");
    await waitFor("question 3", () => text().includes("How should an answer be judged?"));
    await click("Next");
    await waitFor("question 4", () => text().includes("How much should it practise?"));
    const quick = await waitFor("Quick try", () => [...document.querySelectorAll<HTMLLabelElement>("label.hx-pick")].find((l) => l.innerText.trim().startsWith("Quick try"))?.querySelector<HTMLInputElement>("input"));
    quick.click();
    const ask = await waitFor("Ask me box", () => [...document.querySelectorAll("label")].find((l) => l.innerText.includes("Ask me before each change"))?.querySelector<HTMLInputElement>("input"));
    if (!ask.checked) ask.click();
    await shot("06-hx-setup");
    await click("Start practising");
    await waitFor("the new job's page", () => document.querySelector(".hx-hero h1")?.textContent === JOB);
    job = (await invoke<{ name: string; title: string }[]>("workflow_list")).find((w) => w.title === JOB)?.name ?? "";
    if (!job) throw new Error(`${JOB} is not in the list`);
    return `job ${job} practising`;
  });
  await step("harness: Ask me: the idea shows on the page, counts as needs you, Details sees the run", async () => {
    await waitFor("Keep trying it / Skip this idea", () => button("Skip this idea") && button("Keep trying it"), 900000);
    if (!text().includes("It waits for you")) throw new Error("the story does not say it waits");
    await shot("07-hx-idea");
    const badge = () => Number(document.querySelector('[aria-label$=" need you"], [aria-label$=" needs you"]')?.textContent ?? 0);
    await waitFor("Inbox badge counts the idea", () => badge() >= 1, 5000);
    await waitFor("rail marks the job", () => railItem()?.querySelector(".chip")?.textContent === "1", 5000);
    await waitFor("Needs you footer lists the idea", () => [...document.querySelectorAll("footer")].some((f) => f.textContent?.includes(`${JOB} has an idea waiting for your answer`)), 5000);
    await openDetails();
    // innerText follows CSS: the card's eyebrow is upper case on screen.
    await waitFor("Details shows the run", () => text().includes("Running ·") && /round 1 · needs you/i.test(text()), 10000);
    if (text().includes("Not run yet")) throw new Error("Details does not see the practice");
    const again = await invoke("loop_start", { name: job, settings: { rounds: 1, repeats: 1, parallel: 1, model: "haiku", tuner_model: "sonnet", review: false } }).then(() => "started", (e) => String(e));
    if (!/already running/.test(again)) throw new Error(`a second run was not refused: ${again}`);
    await shot("08-hx-details-running");
    return `badge ${badge()}; second start refused: ${again}`;
  }, 960000);
  await step("harness: Skip this idea from the Inbox; the story ends", async () => {
    await click(/^Inbox/);
    await waitFor("idea card in the Inbox", () => text().includes(`${JOB}: the coach suggests a change`));
    await shot("08b-hx-inbox-idea");
    await click("Skip this idea");
    await waitFor("idea gone from the Inbox", () => !text().includes(`${JOB}: the coach suggests a change`), 10000);
    railItem()!.click();
    await waitFor("story ended", () => text().includes("What happened last time") && text().includes("You skipped this idea."), 300000);
    await waitFor("a result now", () => /of 16 right|\d+ %/.test(document.querySelector(".hx-big")?.textContent ?? ""), 10000);
    await shot("08c-hx-story-done");
    return `result ${document.querySelector(".hx-big")?.textContent}`;
  });
  await step("harness: Details after the run: right answers decrypt, versions roll back to v1", async () => {
    await openDetails();
    await click(/Labels$/);
    await waitFor("right answers", () => text().includes("Your labels"));
    const rows = document.querySelectorAll("table.t tbody tr").length;
    if (rows !== 16) throw new Error(`expected 16 practice examples, got ${rows}`);
    await click(/Final check$/);
    await click("Use v1");
    await waitFor("now using", () => text().includes("Now using v1."));
    await shot("08d-hx-final");
    return `${rows} rows; v1`;
  });

  const repo = await invoke<string>("selftest_repo");
  const term = "selftest-repo--probe-one";
  await step("sessions: add a repo", async () => {
    await click("Sessions");
    pickAnswer.next = repo; // New project opens the folder picker straight away
    await click("New project");
    await waitFor("project", () => text().includes("selftest-repo"));
    await showSessionsList();
  });
  await step("sessions: real Claude Code session in its own copy shows in the app's terminal", async () => {
    // New session drops from the list's +: type the name, Enter.
    (await waitFor("the sessions list's +", () => document.querySelector<HTMLElement>(".sx-shead .ns-plus"))).click();
    const field = await waitFor("New session's name field in the list", () => document.querySelector<HTMLInputElement>('.ns--list[aria-modal="false"] input.ns-name'));
    setValue(field, "probe-one");
    await sleep(150);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor("New session folds away", () => !document.querySelector(".ns"), 30000);
    const t = await waitFor("Claude Code in the terminal", () => { const s = terminalText(); return /trust|Claude Code|Welcome/i.test(s) ? s : null; }, 90000);
    let fits = "";
    if (/trust this folder/i.test(terminalText())) {
      await waitFor("trust card in the session pane", () => button("Trust and continue"), 15000);
      const card = document.querySelector(".trust-card")!, pane = card.parentElement!.parentElement!, grid = pane.parentElement!;
      await sleep(1500); // let the terminal fit and any scrollbar settle
      const r = (e: Element) => e.getBoundingClientRect().right;
      if (r(card) > r(pane) + 1 || r(pane) > grid.getBoundingClientRect().left + grid.clientWidth + 1 || grid.scrollWidth > grid.clientWidth + 1) throw new Error(`the trust card does not fit its pane (card ${r(card)}, pane ${r(pane)}, grid ${grid.clientWidth}/${grid.scrollWidth})`);
      await waitFor("Needs you footer lists the session's trust question", () => [...document.querySelectorAll("footer")].some((f) => f.textContent?.includes("probe-one") && f.textContent.includes("asks to trust its folder")), 10000);
      fits = "trust card fits its pane and the session counts as Needs you; ";
    }
    await shot("09-session");
    return fits + t.split("\n").map((l) => l.trim()).filter(Boolean).slice(1, 4).join(" | ");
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
  await step("sessions: Open in Terminal attaches the same session outside Rinne", async () => {
    await waitFor("Open in Terminal button", () => button("Open in Terminal"));
    const f = await invoke<string>("session_terminal", { id: term });
    if (!f.endsWith(".command")) throw new Error(f);
    return f;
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
    // Was flaky: Escape went out as soon as any of these words showed, while Claude Code was still drawing and not
    // yet reading keys, and was lost. Wait for the question's last line, which it draws once it reads keys.
    await waitFor("Claude Code asks again", () => /Esc to cancel/i.test(terminalText()), 90000);
    // Resume hands the keyboard to the terminal by itself: you can type at once.
    await waitFor("terminal has focus after Resume", () => document.activeElement?.classList.contains("xterm-helper-textarea"), 5000);
    await sleep(300);
    key("Escape", { code: "Escape", keyCode: 27 } as KeyboardEventInit);
    await waitFor("session ends again", () => text().includes("This session"), 30000);
  });
  await step("sessions: the window stays responsive while a session floods output", async () => {
    await invoke<string>("selftest_flood_session");
    await click("Overview");
    await click("Back to sessions");
    await showSessionsList();
    await click(/^flood output/, 30000); // its row in the sessions list (title = its task)
    await waitFor("flood output", () => terminalText().includes("RINNE-FLOOD"), 30000);
    let last = performance.now(), worst = 0;
    const t = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 100);
    const t0 = performance.now();
    await click("Overview");
    await waitFor("overview", () => text().includes("TRACKS") || text().includes("Tracks"));
    const tab = performance.now() - t0;
    await click("Back to sessions");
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
    const badge = () => Number(document.querySelector('[aria-label$=" need you"], [aria-label$=" needs you"]')?.textContent ?? 0); // the rail's Inbox count
    await waitFor("Inbox badge", () => badge() === 1, 15000);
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
  await step("bots: create and start a bot; it asks to trust its copy, a message is refused, Trust and continue, it replies; a picture and Enter three times make one message with a chip; Stop it", async () => {
    await newBot("Probe bot", repo);
    await waitFor("bot running", () => button("Pause") || button("Stop"), 60000);
    const composer = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Probe bot"]');
    await waitFor("bot chat composer", composer, 90000);
    if (document.querySelector(".xterm")) throw new Error("bot page shows a raw terminal, not the chat");
    const slug = (await invoke<{ slug: string; name: string }[]>("bot_list")).find((b) => b.name === "Probe bot")!.slug;
    // Rinne marks its own copies trusted, so the trust question shows only when it could not; then it is answered here.
    let refused = "no trust question (Rinne trusted its copy)";
    if (await waitFor("trust card or the bot at its prompt", () => button("Trust and continue") ?? (composer() && !composer()!.disabled ? "ready" : null), 60000) !== "ready") {
      await waitFor("trust card", () => button("Trust and continue"), 60000);
      await shot("11a-bot-trust");
      if (!composer()!.disabled) throw new Error("composer is enabled while the trust question is up");
      if (![...document.querySelectorAll(".chip")].some((c) => c.textContent === "Needs you")) throw new Error("bot is not shown as Needs you while the trust question is up");
      // The rail and the Needs you footer poll every 4 s.
      await waitFor("Needs you footer lists the trust question", () => [...document.querySelectorAll("footer")].some((f) => f.textContent?.includes("asks to trust its folder")), 10000);
      await waitFor("Inbox badge counts the trust question", () => Number(document.querySelector('[aria-label$=" need you"], [aria-label$=" needs you"]')?.textContent ?? 0) >= 1, 10000);
      refused = await invoke("bot_say", { slug, text: "hello?" }).then(() => "sent", (e) => String(e));
      if (!/trust its folder/.test(refused)) throw new Error(`a message was typed into the trust question: ${refused}`);
      await click("Trust and continue");
      // Cleared at once on the click, not on the next 4 s poll.
      await waitFor("Needs you cleared right after Trust and continue", () => ![...document.querySelectorAll("footer")].some((f) => /Probe bot\s*asks to trust its folder/.test(f.textContent ?? "")), 1500);
    }
    const thread = () => within("bot_thread", invoke<{ kind: string; text: string }[]>("bot_thread", { slug }), 10000);
    let reply = "";
    const end = Date.now() + 180000;
    // After the trust question Claude Code carries on and answers; a trusted copy waits quietly for your first message.
    while (refused !== "no trust question (Rinne trusted its copy)" && !reply && Date.now() < end) { reply = (await thread()).find((i) => i.kind === "bot")?.text ?? ""; if (!reply) await sleep(1000); }
    if (!reply && refused !== "no trust question (Rinne trusted its copy)") throw new Error("the bot never replied after Trust and continue (bot_thread found no reply)");
    await waitFor("composer enabled after trust", () => composer() && !composer()!.disabled, 15000);
    await waitFor("reply in the chat", () => text().includes(reply.trim().split("\n")[0].slice(0, 40)), 15000);
    await shot("11-bot");
    // Paste a picture, then press Enter three times at once: one message, the box empties at once, and the bubble
    // shows the picture as a chip, not its path.
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4WR5OEmIY1TCqYfhqAABjCKcQmrQkCAAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], "dot.png", { type: "image/png" }));
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: dt });
    composer()!.dispatchEvent(paste);
    await waitFor("pasted picture in the message box", () => document.querySelector(".bt-composer .bt-att"), 10000);
    const ask = "Reply with only the word pong.";
    setValue(composer()!, ask);
    await sleep(150);
    for (let i = 0; i < 3; i++) composer()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(100);
    if (composer()!.value || document.querySelector(".bt-composer .bt-att")) throw new Error("the message box did not empty at once on Enter");
    if (![...document.querySelectorAll(".bt-you, .bt-queue")].some((b) => b.textContent?.includes(ask) && (b.classList.contains("bt-queue") || b.textContent.includes("sending")))) throw new Error("the message did not show as sending (or waiting) at once");
    type View = { items: { kind: string; text: string; files?: string[] }[]; queue: unknown[] };
    const mine = (v: View) => v.items.filter((i) => i.kind === "user" && i.text.includes(ask));
    let v: View | null = null;
    const end2 = Date.now() + 180000;
    while (Date.now() < end2) {
      v = await within("bot_chat", invoke<View>("bot_chat", { slug, chat: null, stamp: null }), 10000);
      const at = v.items.findIndex((i) => i.kind === "user" && i.text.includes(ask));
      if (at >= 0 && v.items.slice(at + 1).some((i) => i.kind === "bot") && !v.queue.length) break;
      await sleep(1000);
    }
    if (!v || !mine(v).length) throw new Error("the message never reached the bot");
    if (mine(v).length !== 1 || v.queue.length) throw new Error(`three presses of Enter made ${mine(v).length} messages and ${v.queue.length} waiting`);
    const sent = mine(v)[0];
    const bub = await waitFor("bubble with the picture chip", () => [...document.querySelectorAll<HTMLElement>(".bt-you")].find((b) => b.textContent?.includes(ask) && !b.textContent.includes("sending") && b.querySelector(".bt-sent .bt-att")), 15000);
    if (bub.innerText.includes("Attached files:") || bub.innerText.includes("[Image #")) throw new Error(`the bubble shows the raw attachment text: ${bub.innerText.slice(0, 120)}`);
    await shot("11b-bot-attachment");
    const shown = `one message; Claude Code got ${JSON.stringify(sent.text.slice(0, 90))}${sent.files?.length ? ` and named ${sent.files.length} picture(s)` : ""}; bubble: ${JSON.stringify(bub.innerText.replace(/\s+/g, " ").slice(0, 60))}`;
    if (button("Pause")) await click("Pause");
    await click("Stop");
    await waitFor("bot stopped", () => button(/^(Restart|Start)$/), 30000);
    if (document.querySelector(".banner")) throw new Error(`error shown: ${document.querySelector(".banner")!.textContent}`);
    return `refused while asking: ${refused.slice(0, 60)}…; trusted; replied “${reply.trim().slice(0, 60)}”; ${shown}; stopped`;
  });
  // "Keep bot": the next two steps.
  type B = { slug: string; name: string; state: string | null; stopped: boolean; queued: number; workspace: string | null; terminal: string | null };
  const me = async () => (await invoke<B[]>("bot_list")).find((b) => b.name === "Keep bot");
  const until = async (what: string, f: (b: B) => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const b = await me(); if (b && f(b)) return b; await sleep(1000); }
    throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}: ${JSON.stringify(await me())}`);
  };
  const head = () => document.querySelector<HTMLElement>(".bt-head")?.innerText ?? "";
  const openBot = async () => {
    (await waitFor("Keep bot in the rail", () => [...document.querySelectorAll<HTMLElement>("button.rail-item")].find((b) => b.innerText.trim().startsWith("Keep bot")))).click();
    await waitFor("its chat", () => head().includes("Keep bot"));
  };
  await step("bots: run by themselves: no row on Sessions; started again when its process ends; Stop holds until Start", async () => {
    await newBot("Keep bot", repo);
    const b0 = await until("the bot running", (b) => b.state === "live" && !!b.terminal, 90000);
    const ws = b0.workspace!, name = b0.terminal!.slice(ws.length + 2);
    // Its session is real (the backend lists it) but the Sessions page shows no row, pane or terminal for it.
    if (!(await invoke<{ slug: string; sessions: { name: string }[] }[]>("workspace_list")).find((w) => w.slug === ws)?.sessions.some((s) => s.name === name)) throw new Error(`the bot's session ${name} is not in ${ws}`);
    await click("Sessions");
    [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.innerText.trim().startsWith(ws))?.click(); // the only project: picked already
    await sleep(1500);
    await shot("11c-sessions-no-bot");
    if (text().toLowerCase().includes(name)) throw new Error(`the Sessions page shows the bot's session ${name}`);
    if (document.querySelector(".xterm")) throw new Error("the Sessions page opened a terminal");
    // Its process ends (not by Stop): Rinne starts it again by itself.
    await openBot();
    await invoke("session_stop", { slug: ws, name });
    await until("its process to end", (b) => b.state !== "live", 15000);
    const down = Date.now();
    let starting = false;
    const back = until("Rinne to start it again", (b) => { starting ||= head().includes("Starting"); return b.state === "live" && !b.stopped; }, 45000);
    await back;
    const took = Math.round((Date.now() - down) / 1000);
    // Stop: it stays stopped while Rinne's check runs three times, and says so.
    await waitFor("Stop", () => button("Stop"), 15000);
    await click("Stop");
    await until("it to stop", (b) => b.state !== "live" && b.stopped, 15000);
    await waitFor("Stopped shown", () => head().includes("Stopped"), 10000);
    await shot("11d-bot-stopped");
    await sleep(32000);
    if ((await me())!.state === "live") throw new Error("a bot you stopped was started again");
    if (!text().includes("You stopped Keep bot")) throw new Error("the chat does not say you stopped it");
    // Start: it runs again and Rinne keeps it running.
    await click("Start");
    await until("it to run again", (b) => b.state === "live" && !b.stopped, 60000);
    await click("Stop"); // nothing left running after the test
    await until("it to stop", (b) => b.state !== "live", 15000);
    return `no row on Sessions; process ended → running again in ${took} s${starting ? " (shown as Starting)" : ""}; Stop held 32 s; Start runs it`;
  });
  await step("bots: a schedule never wakes a bot you stopped: its prompts wait, and go in when you press Start", async () => {
    const b = await me();
    if (!b || !b.stopped || b.state === "live") throw new Error(`needs the step above to leave Keep bot stopped: ${JSON.stringify(b)}`);
    // Both ways a schedule reaches a bot: into its chat, and as the start of a chat of its own.
    const runs: { result: string; reason: string }[] = [];
    for (const [name, separate] of [["Into its chat", false], ["In a chat of its own", true]] as const) {
      const id = await invoke<string>("schedule_save", { schedule: { id: "", name, prompt: "Reply with only the word ok.", target: { kind: "bot", slug: b.slug, separate }, when: { kind: "manual" }, model: "", effort: "", on: true, missed: "skip", keep: 0 } });
      runs.push(await invoke<{ result: string; reason: string }>("schedule_run", { id }));
    }
    if (runs.some((r) => r.result === "failed")) throw new Error(`a run failed: ${JSON.stringify(runs)}`);
    await sleep(25000); // Rinne's keep-running check runs twice meanwhile
    const now = (await me())!;
    if (now.state === "live" || !now.stopped) throw new Error(`a schedule woke the bot you stopped: ${JSON.stringify(now)}`);
    if (now.queued !== 2) throw new Error(`expected 2 prompts waiting, found ${now.queued}`);
    await openBot();
    await shot("11e-bot-stopped-waiting");
    await click("Start");
    await until("both prompts to go in", (x) => x.state === "live" && x.queued === 0, 240000);
    await click("Stop", 30000); // nothing left running after the test
    await until("it to stop", (x) => x.state !== "live", 15000);
    return `${runs.map((r) => r.reason || r.result).join(" / ")}; stayed stopped 25 s with 2 waiting; Start sent both`;
  });
  await step("layout: no sideways scroll or clipped buttons at 960, 1100 and 1440 wide", async () => {
    const stops: [string, () => Promise<void>, string?][] = [
      ["Home", () => click("Home")],
      ["Inbox", () => click(/^Inbox/)],
      ["Bots", () => click("Bots"), "bots"],
      ["Sessions Overview", async () => { await click("Sessions"); await click("Overview"); }],
      ["Sessions window", async () => { await click("Back to sessions"); await showSessionsList(); }, "sessions"],
      ["Files", () => click("Files")],
      ["Git", () => click("Git"), "git"],
      ["Harness", () => click("Harness")],
      ["Harness job", async () => { railItem()!.click(); await waitFor("job page", () => document.querySelector(".hx-hero h1")?.textContent === JOB); }],
      ["Rounds", async () => { await openDetails(); await click(/Rounds$/); }],
      ["Final check", () => click(/Final check$/)],
      ["Connections", () => click("Connections")],
    ];
    const bad: string[] = [];
    try {
      for (const [w, h] of [[960, 640], [1100, 720], [1440, 900]]) {
        await getCurrentWindow().setSize(new LogicalSize(w, h));
        await sleep(800);
        for (const [name, go, pic] of stops) {
          await go();
          await waitFor("page loaded", () => !text().includes("Loading…") && !text().includes("Checking…"), 15000).catch(() => {});
          await sleep(400);
          const de = document.documentElement;
          if (de.scrollWidth > innerWidth) bad.push(`${w}: ${name} scrolls sideways (${de.scrollWidth} > ${innerWidth})`);
          for (const b of document.querySelectorAll<HTMLElement>("button")) {
            if (b.clientWidth && b.scrollWidth > b.clientWidth + 1) bad.push(`${w}: ${name} clips button “${b.innerText.trim().slice(0, 40) || b.getAttribute("aria-label")}” (${b.scrollWidth} > ${b.clientWidth})`);
          }
          if (pic) await shot(`14-${w}-${pic}`);
        }
      }
    } finally {
      await getCurrentWindow().setSize(new LogicalSize(1280, 860));
      await sleep(800);
    }
    if (bad.length) throw new Error(bad.join("\n"));
    return `${stops.length} pages × 3 sizes fit`;
  });
  await step("connections: Needs you shows each problem's fix; All tools opens a row; nothing is pressed that signs in or switches", async () => {
    await click("Connections");
    const tab = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((x) => x.textContent?.startsWith(name));
    // Claude Code's own tools: any finished state (a list, none, not found, or could not ask) counts.
    await waitFor("Claude Code answered", () => tab("Needs you") && !text().includes("Asking Claude Code which tools it has") && !text().includes("Checking now…"), 60000);
    if (!document.querySelector(".cn-health .cn-part")) throw new Error("no status line under the title");
    const sum = [...document.querySelectorAll(".cn-health .cn-part")].map((x) => x.textContent).join(" · ");
    tab("Needs you")!.click();
    await sleep(300);
    const needs = [...document.querySelectorAll(".cn-needs .cn-nrow")];
    const fixes = needs.map((r) => r.querySelector(".cn-fix button")?.textContent?.trim());
    if (!needs.length && !text().includes("Everything is connected and working.")) throw new Error("Needs you shows neither problems nor the all-clear");
    if (fixes.some((f) => !f)) throw new Error("a problem in Needs you has no fix button");
    const need = needs.length ? `Needs you ${needs.length}: first “${needs[0].querySelector("b")?.textContent}” → ${fixes[0]}` : "all clear";
    await shot("12-connections");
    tab("All tools")!.click();
    await waitFor("All tools", () => tab("All tools")?.getAttribute("aria-selected") === "true" && text().includes("From Claude Code"));
    const rows = [...document.querySelectorAll<HTMLButtonElement>("button.cn-act")];
    // One Claude Code tool opens in place with its actions and its switch, and Escape closes it. Nothing is pressed
    // inside: no sign-in, no switch.
    const row = rows.find((r) => r.textContent?.includes("Needs sign-in") || r.textContent?.includes("Not working")) ?? rows[0];
    if (!row) return `${need}; no tools of Claude Code's own to open · ${sum}`;
    row.click();
    const more = await waitFor("the row opens", () => row.getAttribute("aria-expanded") === "true" && document.getElementById(`${row.id}-more`));
    if (!more.querySelector("[role=switch]")) throw new Error("no Use in Rinne sessions and bots switch in the open row");
    const acts = [...more.querySelectorAll("button:not([role=switch])")].map((b) => b.textContent?.trim()).filter(Boolean);
    const state = row.querySelector(".cn-st")?.textContent ?? "";
    if (/Needs sign-in|Not working/.test(state) && !acts.length) throw new Error(`a row that is ${state} offers nothing to do`);
    await shot("12-connections-open");
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("Escape closes it", () => row.getAttribute("aria-expanded") === "false" && !document.getElementById(`${row.id}-more`));
    return `${need}; ${rows.length} of Claude Code's own tools shown; opened “${row.querySelector("b")?.textContent}” (${state}): ${acts.join(", ") || "switch only"}; Escape closed it · ${sum}`;
  });
  await step("home", async () => { await click("Home"); await waitFor("home", () => text().includes("What do you need?")); await shot("13-home"); });
  await step("nothing blocked by the content security policy", async () => {
    if (blocked.length) throw new Error(blocked.slice(0, 10).join("\n"));
  });

  const ok = steps.every((s) => s.ok);
  await invoke("selftest_report", { report: { ok, steps, shots } });
}
