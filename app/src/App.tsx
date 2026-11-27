import { useEffect, useState } from "react";
import { api, WorkflowInfo } from "./api";
import { Attention, Rail, TitleBar } from "./shell/Shell";
import { NavContext, Route } from "./shell/nav";
import { HarnessList, NewWorkflow, WorkflowPage } from "./pages/Harness";
import Sessions from "./pages/Sessions";
import { useRunning } from "./pages/loopStore";

const TITLES: Record<Route["page"], string> = {
  home: "Home", inbox: "Inbox", bots: "Bots", newbot: "New bot", sessions: "Sessions", harness: "Harness",
  workflow: "Harness", newworkflow: "New workflow", connections: "Connections", onboarding: "Welcome",
};

function loadTheme(): "light" | "dark" {
  try { return localStorage.getItem("theme") === "dark" ? "dark" : "light"; } catch { return "light"; }
}

export default function App() {
  const [route, setRoute] = useState<Route>({ page: "harness" });
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(loadTheme);
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const running = useRunning();

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem("theme", theme); } catch {} }, [theme]);
  useEffect(() => { api.workflowList().then(setWorkflows).catch(() => {}); }, [route, running.length]);

  const go = (r: Route) => { setError(""); setRoute(r); };
  const title = route.page === "workflow" ? `Harness · ${route.name}` : TITLES[route.page];
  let page;
  switch (route.page) {
    case "harness": page = <HarnessList onError={setError} />; break;
    case "newworkflow": page = <NewWorkflow onError={setError} />; break;
    case "workflow": page = <WorkflowPage key={route.name} name={route.name} tab={route.tab} onError={setError} />; break;
    case "sessions": page = <Sessions open={route.session} onError={setError} />; break;
    default: page = <div className="main"><h1>{TITLES[route.page]}</h1></div>;
  }
  return (
    <NavContext.Provider value={go}>
      <div className="app" data-theme={theme}>
        <TitleBar title={title} />
        <Rail
          active={route.page}
          activeItem={route.page === "workflow" ? route.name : route.page === "bots" ? route.bot : undefined}
          inboxCount={0}
          bots={[]}
          workflows={workflows.map((w) => ({ name: w.name, label: w.name, state: running.includes(w.name) ? "running" : "idle", note: running.includes(w.name) ? "Running" : undefined }))}
          theme={theme}
          onTheme={() => setTheme(theme === "light" ? "dark" : "light")}
        />
        <div className="content">
          {error && <div className="banner" role="alert">{error}</div>}
          <div className={route.page === "sessions" ? "" : "scroll"} style={route.page === "sessions" ? { flex: 1, minHeight: 0, display: "flex" } : undefined}>{page}</div>
          <Attention
            items={[]}
            summary={running.length ? { text: `${running.length} loop${running.length > 1 ? "s" : ""} running`, route: { page: "workflow", name: running[0] } } : undefined}
          />
        </div>
      </div>
    </NavContext.Provider>
  );
}
