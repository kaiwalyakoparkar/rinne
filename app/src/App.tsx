import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Connections, Home, Onboarding } from "./pages/Setup";
import { api, who, WorkflowInfo } from "./api";
import { Attention, Rail, TitleBar } from "./shell/Shell";
import { NavContext, Route } from "./shell/nav";
import { HarnessList, NewWorkflow, WorkflowPage } from "./pages/Harness";
import Sessions from "./pages/Sessions";
import { Bots, NewBot, listBots, BotInfo, botState } from "./pages/Bots";
import { useRunning, useFinished } from "./pages/loopStore";
import { Approval, Inbox, usePending } from "./pages/Inbox";

const TITLES: Record<Route["page"], string> = {
  home: "Home", inbox: "Inbox", bots: "Bots", newbot: "New bot", sessions: "Sessions", harness: "Harness",
  workflow: "Harness", newworkflow: "New workflow", connections: "Connections", onboarding: "Welcome",
};

function loadTheme(): "light" | "dark" {
  try { return localStorage.getItem("theme") === "dark" ? "dark" : "light"; } catch { return "light"; }
}

export default function App() {
  const [route, setRoute] = useState<Route>({ page: "home" });
  useEffect(() => { invoke<{ onboarded?: boolean }>("settings_get").then((s) => { if (!s.onboarded) setRoute({ page: "onboarding" }); }).catch(() => {}); }, []);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(loadTheme);
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [tick, setTick] = useState(0);
  const running = useRunning();
  const finished = useFinished();
  const pending = usePending();
  const waiting = [...new Set(pending.map((p) => p.session))];

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem("theme", theme); } catch {} }, [theme]);
  useEffect(() => { api.workflowList().then(setWorkflows).catch(() => {}); }, [route, running.length]);
  useEffect(() => { listBots().then(setBots).catch(() => {}); }, [route, tick, pending.length]);

  const go = (r: Route) => { setError(""); setRoute(r); };
  const title = route.page === "workflow" ? `Harness · ${route.name}` : TITLES[route.page];
  let page: React.ReactNode = null;
  switch (route.page) {
    case "home": page = <Home onError={setError} />; break;
    case "connections": page = <Connections onError={setError} />; break;
    case "onboarding": page = <Onboarding onDone={() => setTick(tick + 1)} onError={setError} />; break;
    case "harness": page = <HarnessList onError={setError} />; break;
    case "newworkflow": page = <NewWorkflow onError={setError} />; break;
    case "workflow": page = <WorkflowPage key={route.name} name={route.name} tab={route.tab} onError={setError} />; break;
    case "inbox": page = route.approve ? <Approval key={route.approve} session={route.approve} onError={setError} /> : <Inbox finished={finished.map((n) => ({ title: `${n} finished`, sub: "Loop done · see the rounds and the final check", route: { page: "workflow", name: n } }))} />; break;
    case "bots": page = <Bots bot={route.bot} onError={setError} onChanged={() => setTick(tick + 1)} />; break;
    case "newbot": page = <NewBot onError={setError} onChanged={() => setTick(tick + 1)} />; break;
    case "sessions": page = <Sessions open={route.session} onError={setError} />; break;
  }
  if (route.page === "onboarding") {
    return (
      <NavContext.Provider value={go}>
        <div className="app" data-theme={theme} style={{ gridTemplateColumns: "1fr" }}>
          <TitleBar title="Welcome to Rinne" />
          <div className="content">{error && <div className="banner" role="alert">{error}</div>}<div className="scroll">{page}</div></div>
        </div>
      </NavContext.Provider>
    );
  }
  return (
    <NavContext.Provider value={go}>
      <div className="app" data-theme={theme}>
        <TitleBar title={title} />
        <Rail
          active={route.page}
          activeItem={route.page === "workflow" ? route.name : route.page === "bots" ? route.bot : undefined}
          inboxCount={waiting.length}
          bots={bots.map((b) => { const st = botState(b, !!b.terminal && waiting.includes(b.terminal)); return { name: b.slug, label: b.name, state: st === "running" ? "running" : st === "waiting" ? "waiting" : "idle", note: st === "running" ? "Running" : undefined, count: st === "waiting" ? pending.filter((p) => p.session === b.terminal).length : undefined }; })}
          workflows={workflows.map((w) => ({ name: w.name, label: w.name, state: running.includes(w.name) ? "running" : "idle", note: running.includes(w.name) ? "Running" : undefined }))}
          theme={theme}
          onTheme={() => setTheme(theme === "light" ? "dark" : "light")}
        />
        <div className="content">
          {error && <div className="banner" role="alert">{error}</div>}
          <div className={route.page === "sessions" || route.page === "bots" ? "" : "scroll"} style={route.page === "sessions" || route.page === "bots" ? { flex: 1, minHeight: 0, display: "flex" } : undefined}>{page}</div>
          <Attention
            items={waiting.map((s) => ({ label: <><span className="mono" style={{ fontSize: 13 }}>{who(s)}</span> is waiting on you</>, route: { page: "inbox", approve: s } }))}
            summary={running.length ? { text: `${running.length} loop${running.length > 1 ? "s" : ""} running`, route: { page: "workflow", name: running[0] } } : undefined}
          />
        </div>
      </div>
    </NavContext.Provider>
  );
}
