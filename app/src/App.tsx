import { Component, ReactNode, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Connections, Home, Onboarding } from "./pages/Setup";
import { api, who, WorkflowInfo } from "./api";
import { Attention, Rail, TitleBar } from "./shell/Shell";
import { Ask, askWhat, NavContext, Route } from "./shell/nav";
import { HarnessHome, JobPage, NewJob } from "./pages/harness/index";
import Sessions from "./pages/Sessions";
import { Bots, NewBot, listBots, BotInfo, botStatus, mayNotify } from "./pages/Bots";
import { AllSessions } from "./pages/sessions/AllSessions";
import Schedules from "./pages/Schedule";
import { listWorkspaces, WsInfo } from "./pages/Sessions";
import { Cmd, Palette, Shortcuts } from "./shell/Palette";
import { useIdeas, useRunning, useFinished } from "./pages/loopStore";
import { STATUS } from "./status";
import { Approval, Inbox, usePending } from "./pages/Inbox";
import { Library } from "./pages/Library";
import { Usage } from "./pages/Usage";
import Flows from "./pages/Flows";
import { Activity } from "./pages/Activity";
import { Settings } from "./pages/Settings";
import { keyLabel, loadPrefs, pressed, setPref, shortcuts, themeNow, usePrefs } from "./prefs";
import { Search, paletteFind } from "./pages/Search";
import { current, t } from "./i18n";

/** In rail order; the first nine are ⌘1–⌘9. */
const PAGES: Route[] = [{ page: "home" }, { page: "inbox" }, { page: "bots" }, { page: "sessions" }, { page: "harness" }, { page: "schedules" }, { page: "library" }, { page: "usage" }, { page: "search" }, { page: "connections" }, { page: "flows" }, { page: "activity" }];

const TITLES: Record<Route["page"], string> = {
  home: t("Home"), inbox: t("Inbox"), bots: t("Bots"), newbot: t("New bot"), sessions: t("Sessions"), harness: t("Harness"),
  workflow: t("Harness"), newworkflow: t("New Harness job"), connections: t("Connections"), onboarding: t("Welcome"),
  schedules: t("Schedules"),
  library: t("Library"), usage: t("Usage"), search: t("Search"),
  flows: t("Flows"), activity: "Activity", settings: t("Settings"),
};

/** A render error shows here instead of blanking the window; the rail stays usable. Keyed by route, so moving on resets it. */
class ErrorBoundary extends Component<{ children: ReactNode; onHome: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="main--centered" style={{ flex: 1 }}><div>
        <section className="card card--pad card--bad" role="alert">
          <h2>{t("Something went wrong on this page")}</h2>
          <p className="small">{t("The rest of Rinne still works. Your sessions and bots keep running.")}</p>
          <div className="trace" style={{ maxHeight: 200 }}>{String(this.state.error.message || this.state.error)}</div>
          <div className="row"><button className="btn btn--primary" onClick={() => this.setState({ error: null })}>{t("Try again")}</button><button className="btn btn--secondary" onClick={() => { this.setState({ error: null }); this.props.onHome(); }}>{t("Go Home")}</button></div>
        </section>
      </div></div>
    );
  }
}

export default function App() {
  // ponytail: the browser preview may open on a page (window.__route, set by a preview flag); the app starts at Home.
  const [route, setRoute] = useState<Route>(() => (window as { __route?: Route }).__route ?? { page: "home" });
  useEffect(() => { invoke<{ onboarded?: boolean }>("settings_get").then((s) => { if (!s.onboarded) setRoute({ page: "onboarding" }); }).catch(() => {}); }, []);
  const [error, setErrorText] = useState("");
  // Every page's errors come through here: drop the OS's "(os error 2)" tail, the words before it say it.
  const setError = (m: string) => setErrorText(m.replace(/\s*\(os error \d+\)/g, ""));
  const prefs = usePrefs();
  const theme = themeNow(prefs);
  useEffect(() => { document.documentElement.lang = current; }, []);
  const keys = shortcuts(prefs);
  const flipTheme = () => setPref("theme", theme === "light" ? "dark" : "light").catch((e) => setError(String(e)));
  useEffect(() => { loadPrefs(); }, []);
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [tick, setTick] = useState(0);
  const running = useRunning();
  const finished = useFinished();
  const ideas = useIdeas();
  const pending = usePending();
  const waiting = [...new Set(pending.map((p) => p.session))];

  useEffect(() => { api.workflowList().then(setWorkflows).catch(() => {}); }, [route, running.length]);
  // Every terminal's (name, state, activity), for trust questions and "finished" notices. Bots and sessions alike.
  const [terms, setTerms] = useState<[string, string, string | null][]>([]);
  const poll = () => { listBots().then(setBots).catch(() => {}); invoke<[string, string, string | null][]>("terminal_states").then((t) => setTerms(t.filter(([n]) => n.includes("--")))).catch(() => {}); };
  useEffect(() => { listBots().then(setBots).catch(() => {}); }, [route, tick, pending.length]);
  useEffect(() => { poll(); const t = setInterval(poll, 4000); return () => clearInterval(t); }, []);
  // "Trust and continue" was clicked: stop counting it now, before the next poll sees Claude Code move on.
  const [trusted, setTrusted] = useState<Record<string, number>>({});
  useEffect(() => {
    const f = (e: Event) => { setTrusted((t) => ({ ...t, [(e as CustomEvent<string>).detail]: Date.now() })); setTimeout(poll, 800); };
    window.addEventListener("rinne-trusted", f);
    return () => window.removeEventListener("rinne-trusted", f);
  }, []);
  const justTrusted = (term: string | null) => !!term && Date.now() - (trusted[term] ?? 0) < 15000;
  // Sessions and bots whose Claude Code asks whether to trust their new copy: they need you too.
  const asks: Ask[] = terms.filter(([n, s, a]) => s === "live" && a === "trust" && !n.startsWith("rinne--") /* Connections’ own sign-in terminal shows its question itself */ && !waiting.includes(n) && !justTrusted(n)).map(([n]) => {
    const b = bots.find((x) => x.terminal === n);
    return b ? { term: n, name: b.name, route: { page: "bots", bot: b.slug } } : { term: n, name: who(n), route: { page: "sessions", session: n } };
  });
  // Bots that wait on a question, a plan or a folder: the same list, so the Inbox, the footer and the Dock agree.
  for (const b of bots) {
    if (b.terminal && b.state === "live" && (b.asking || b.folder_ask) && !waiting.includes(b.terminal) && !asks.some((a) => a.term === b.terminal))
      asks.push({ term: b.terminal, name: b.name, route: { page: "bots", bot: b.slug }, what: b.asking ? t("asks you something") : t("asks to add a folder") });
  }
  // A Harness job whose coach waits on Ask me: it needs you like a question does (Inbox, rail, Dock, notice, footer).
  const titleOf = (job: string) => workflows.find((w) => w.name === job)?.title || job;
  for (const i of ideas) asks.push({ term: `job:${i.name}`, name: titleOf(i.name), route: { page: "workflow", name: i.name }, what: t("has an idea waiting for your answer"), idea: { job: i.name, reason: i.idea.reason, diff: i.idea.diff } });
  const nameOf = (term: string) => asks.find((a) => a.term === term)?.name ?? bots.find((b) => b.terminal === term)?.name ?? who(term);

  // Dock badge and macOS notices. Notices only while the window is in the background, so never for what you see.
  // `kind` goes on to Settings' own choice; a bot's choice and mute come first.
  const notify = (term: string, body: string, kind = "") => { if (isTauri() && !document.hasFocus() && mayNotify(bots.find((b) => b.terminal === term), kind === "needs")) invoke("app_notify", { title: nameOf(term), body, kind }).catch(() => {}); };
  const needs = [...waiting.map((s) => `${t("Needs your approval")}|${s}`), ...asks.map((a) => `${askWhat(a)[0].toUpperCase()}${askWhat(a).slice(1)}|${a.term}`)];
  const seenNeeds = useRef<string[] | null>(null);
  useEffect(() => {
    if (isTauri()) getCurrentWindow().setBadgeCount(needs.length || undefined).catch(() => {});
    if (seenNeeds.current) for (const k of needs) if (!seenNeeds.current.includes(k)) { const i = k.indexOf("|"); notify(k.slice(i + 1), k.slice(0, i), "needs"); }
    seenNeeds.current = needs;
  }, [needs.join(",")]);
  const seenActivity = useRef<Record<string, string | null>>({});
  useEffect(() => {
    const now: Record<string, string | null> = Object.fromEntries(terms.map(([n, s, a]) => [n, s === "live" ? a : s]));
    for (const n in now) if (seenActivity.current[n] === "working" && (now[n] === "done" || now[n] === "finished"))
      invoke<boolean>("reply_quiet", { terminal: n }).catch(() => false).then((quiet) => { if (!quiet) notify(n, t("Finished")); }); // a reply of only [[no-update]]
    seenActivity.current = now;
  }, [terms]);

  const go = (r: Route) => { setError(""); setRoute(r); };
  const [sheet, setSheet] = useState<"palette" | "keys" | null>(null);
  const [wss, setWss] = useState<WsInfo[]>([]);
  useEffect(() => { if (sheet === "palette") listWorkspaces().then(setWss).catch(() => {}); }, [sheet]);
  const [gateOff, setGateOff] = useState<string | null>(null);
  useEffect(() => { invoke<string | null>("gate_status").then(setGateOff).catch(() => {}); }, []);
  const [reload, setReload] = useState(0);

  // One owner per shortcut: in the app the menu bar owns them (src-tauri/src/native.rs, changeable in Settings) and
  // sends "menu"; this key handler only runs in the browser preview, so nothing fires twice.
  const onMenu = useRef<(id: string) => void>(() => {});
  onMenu.current = (id: string) => {
    const n = Number(id.replace("go-", ""));
    if (id.startsWith("go-") && n >= 1 && n <= PAGES.length) { setSheet(null); go(PAGES[n - 1]); }
    else if (id === "palette") setSheet((s) => (s === "palette" ? null : "palette"));
    else if (id === "keys") setSheet((s) => (s === "keys" ? null : "keys"));
    else if (id === "new-session") { setSheet(null); const f = document.querySelector<HTMLElement>("input.ns-name"); if (f) f.focus(); else if (route.page === "sessions") window.dispatchEvent(new Event("rinne-new-session")); else go({ page: "sessions", create: true }); }
    else if (id === "new-bot") { setSheet(null); go({ page: "newbot" }); }
    else if (id === "new-workflow") { setSheet(null); go({ page: "newworkflow" }); }
    else if (id === "settings") { setSheet(null); go({ page: "settings" }); }
    else if (id === "welcome") { setSheet(null); go({ page: "onboarding" }); }
    else if (id === "theme") flipTheme();
    else if (id.startsWith("open-term:")) { // the menu bar icon or the panel
      const term = id.slice(10), b = botsRef.current.find((x) => x.terminal === term);
      setSheet(null); go(b ? { page: "bots", bot: b.slug } : { page: "sessions", session: term });
    }
  };
  const botsRef = useRef(bots);
  botsRef.current = bots;
  useEffect(() => {
    if (!isTauri()) return;
    const un = listen<string>("menu", (e) => onMenu.current(e.payload));
    return () => { un.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (isTauri()) return;
    const k = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || route.page === "onboarding") return;
      if ((e.target as Element | null)?.closest?.(".xterm")) return; // a focused terminal keeps its keys
      const k = pressed(e);
      const id = k === "Cmd+," ? "settings" : Object.keys(keys).find((x) => !!k && keys[x] === k);
      if (id && !(id === "new-session" && document.querySelector("[role=dialog]:not(.ns)"))) { e.preventDefault(); onMenu.current(id); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [route.page, JSON.stringify(keys)]);
  const cmds: Cmd[] = [
    ...PAGES.map((r, i) => ({ group: keys[`go-${i + 1}`] ? t("Page · {keyLabel}", { keyLabel: keyLabel(keys[`go-${i + 1}`]) }) : t("Page"), label: TITLES[r.page], run: () => go(r) })),
    { group: t("Page"), label: t("Plans and agent files"), run: () => go({ page: "library", tab: "plans" }) },
    { group: t("Page · ⌘,"), label: t("Settings"), run: () => go({ page: "settings" }) },
    { group: t("Action"), label: t("New flow"), run: () => go({ page: "flows", flow: "new" }) },
    { group: t("Action"), label: t("New session"), run: () => go({ page: "sessions", create: true }) },
    { group: t("Action"), label: t("New bot"), run: () => go({ page: "newbot" }) },
    { group: t("Action"), label: t("New Harness job"), run: () => go({ page: "newworkflow" }) },
    { group: t("Action"), label: t("Switch to {x} mode", { x: theme === "light" ? "dark" : "light" }), run: flipTheme },
    { group: t("Action"), label: t("Open a web page in Rinne’s browser"), run: () => { invoke("browser_open", { url: "https://duckduckgo.com/" }).catch((e) => setError(String(e))); } },
    { group: t("Action"), label: t("Keyboard shortcuts"), run: () => setTimeout(() => setSheet("keys")) },
    { group: t("Action"), label: t("Show the welcome again"), run: () => go({ page: "onboarding" }) },
    ...wss.flatMap((w) => w.sessions.filter((s) => s.status === "active" && !s.bot).map((s) => ({ group: t("Session · {slug}", { slug: w.slug }), label: s.name, run: () => go({ page: "sessions", session: s.terminal }) }))),
    ...bots.map((b) => ({ group: t("Bot"), label: b.name, run: () => go({ page: "bots", bot: b.slug }) })),
    ...workflows.map((w) => ({ group: t("Harness job"), label: w.title || w.name, run: () => go({ page: "workflow", name: w.name }) })),
  ];
  const small = { color: "inherit", minHeight: 24, padding: "0 8px" };
  const banner = <>
    {gateOff && <div className="banner banner--warn" role="alert"><b>{t("Approvals are off:")}</b> {gateOff} {" "}{t("Until then, anything a session or bot tries to send outside its own copy is refused.")}</div>}
    {error && <div className="banner row" role="alert" style={{ gap: 8 }}><span style={{ flex: 1, minWidth: 0 }}>{error}</span>
      {/terminal engine/.test(error) && <button className="btn btn--ghost btn--sm" style={small} onClick={() => { setError(""); setReload((r) => r + 1); }}>{t("Retry")}</button>}
      <button className="btn btn--ghost btn--sm" style={small} aria-label={t("Dismiss")} onClick={() => setError("")}>✕</button></div>}
  </>;
  const title = route.page === "workflow" ? t("Harness · {name}", { name: titleOf(route.name) }) : TITLES[route.page];
  let page: React.ReactNode = null;
  switch (route.page) {
    case "home": page = <Home asks={asks} onError={setError} />; break;
    case "connections": page = <Connections onError={setError} />; break;
    case "onboarding": page = <Onboarding onDone={() => setTick(tick + 1)} onError={setError} />; break;
    case "harness": page = <HarnessHome onError={setError} />; break;
    case "newworkflow": page = <NewJob draft={route.draft} template={route.template} from={route.from} step={route.step} fromChat={route.fromChat} onError={setError} />; break;
    case "workflow": page = <JobPage key={route.name} name={route.name} tab={route.tab} onError={setError} />; break;
    case "inbox": page = route.approve ? <Approval key={route.approve} session={route.approve} onError={setError} /> : <Inbox asks={asks} onError={setError} finished={finished.map((n) => ({ title: t("{name} finished practising", { name: titleOf(n) }), sub: t("See what it learned and how often it is right now"), route: { page: "workflow", name: n } }))} />; break;
    case "bots": page = <Bots bot={route.bot} channel={route.channel} focus={route.schedule ? { run: route.run, schedule: route.schedule } : undefined} onError={setError} onChanged={() => setTick(tick + 1)} />; break;
    case "newbot": page = <NewBot onError={setError} onChanged={() => setTick(tick + 1)} />; break;
    case "schedules": page = <Schedules onError={setError} />; break;
    case "library": page = <Library tab={route.tab} path={route.path} onError={setError} />; break;
    case "flows": page = <Flows flow={route.flow} harness={route.harness} onError={setError} />; break;
    case "activity": page = <Activity onError={setError} />; break;
    case "settings": page = <Settings onError={setError} />; break;
    case "usage": page = <Usage onError={setError} />; break;
    case "search": page = <Search q={route.q} talk={route.talk} entry={route.entry} onError={setError} />; break;
    case "sessions": page = <Sessions open={route.session} create={route.create} beside={route.beside} pick={route.pick} onError={setError} />; break;
  }
  if (route.page === "onboarding") {
    return (
      <NavContext.Provider value={go}>
        <div className="app" data-theme={theme} style={{ gridTemplateColumns: "1fr" }}>
          <TitleBar title={t("Welcome to Rinne")} />
          <div className="content">{banner}<div className="scroll"><ErrorBoundary key={JSON.stringify(route) + reload} onHome={() => go({ page: "home" })}>{page}</ErrorBoundary></div></div>
        </div>
      </NavContext.Provider>
    );
  }
  return (
    <NavContext.Provider value={go}>
      <div className="app" data-theme={theme} data-page={route.page}>
        <TitleBar title={title} />
        <Rail
          active={route.page}
          activeItem={route.page === "workflow" ? route.name : route.page === "bots" ? route.bot : undefined}
          inboxCount={waiting.length + asks.length}
          bots={bots.filter((b) => !b.hidden).map((b) => { const st = justTrusted(b.terminal) && b.activity === "trust" ? "working" : botStatus(b, !!b.terminal && waiting.includes(b.terminal)); return { name: b.slug, label: b.name, state: st === "working" ? "running" : st === "needs" ? "waiting" : "idle", note: st === "working" || st === "finished" ? STATUS[st].label : undefined, count: st === "needs" ? Math.max(1, pending.filter((p) => p.session === b.terminal).length) : undefined }; })}
          workflows={workflows.map((w) => { const waits = ideas.some((i) => i.name === w.name), runs = running.includes(w.name); return { name: w.name, label: w.title || w.name, state: waits ? "waiting" : runs ? "running" : "idle", note: waits ? STATUS.needs.label : runs ? STATUS.working.label : undefined, count: waits ? 1 : undefined }; })}
          theme={theme}
          onTheme={flipTheme}
        />
        <div className="content">
          {banner}
          <div className={route.page === "sessions" || route.page === "bots" ? "" : "scroll"} style={route.page === "sessions" || route.page === "bots" ? { flex: 1, minHeight: 0, display: "flex" } : undefined}><ErrorBoundary key={JSON.stringify(route) + reload} onHome={() => go({ page: "home" })}>{page}</ErrorBoundary></div>
          <Attention
            items={waiting.map((s) => ({ label: <><span className="mono" style={{ fontSize: 13 }}>{who(s)}</span> {" "}{t("wants your approval")}</>, route: { page: "inbox", approve: s } as Route })).concat(asks.map((a) => ({ label: <><span className="mono" style={{ fontSize: 13 }}>{a.name}</span> {askWhat(a)}</>, route: a.route })))}
            summary={running.length ? { text: (running.length > 1 ? t("{n} Harness jobs practising", { n: running.length }) : t("{name} is practising", { name: titleOf(running[0]) })), route: { page: "workflow", name: running[0] } } : undefined}
          />
        </div>
        {sheet === "palette" && <Palette cmds={cmds} find={(q) => paletteFind(q, go)} onClose={() => setSheet(null)} />}
        <AllSessions onError={setError} />
        {sheet === "keys" && <Shortcuts onClose={() => setSheet(null)} />}
      </div>
    </NavContext.Provider>
  );
}
