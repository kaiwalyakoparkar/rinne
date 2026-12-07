import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Dock } from "./pages/Dock";
import { BrowserBar } from "./pages/Browser";
import { webviewLabel } from "./shell/nav";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/project/kit.css";
import "./styles/project/overview.css";
import "./styles/project/plan.css";
import "./styles/project/files.css";
import "./styles/project/git.css";
import "./styles/project/settings.css";
import "./styles/harness-pick.css";
import "./styles/harness-sheet.css";

// One bundle, several windows: the app, the floating panel and the browser's own bar.
const label = webviewLabel();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{label === "dock" ? <Dock /> : label === "browser-ui" ? <BrowserBar /> : <App />}</React.StrictMode>,
);

// Self-test of the built app: only when started with RINNE_SELFTEST=1 (see src/selftest.ts).
import("@tauri-apps/api/core").then(({ invoke }) =>
  invoke<boolean>("selftest_enabled").then((on) => { if (on) import("./selftest").then((m) => m.selftest()); }).catch(() => {}),
);
