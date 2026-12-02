import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Dock } from "./pages/Dock";
import { webviewLabel } from "./shell/nav";
import "./styles/tokens.css";
import "./styles/base.css";

// One bundle, several windows: the app and the floating panel.
const label = webviewLabel();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{label === "dock" ? <Dock /> : <App />}</React.StrictMode>,
);

// Self-test of the built app: only when started with RINNE_SELFTEST=1 (see src/selftest.ts).
import("@tauri-apps/api/core").then(({ invoke }) =>
  invoke<boolean>("selftest_enabled").then((on) => { if (on) import("./selftest").then((m) => m.selftest()); }).catch(() => {}),
);
