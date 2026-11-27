import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import SessionWindow from "./pages/SessionWindow";
import "./styles/tokens.css";
import "./styles/base.css";

// A popped-out session window is index.html?term=<terminal>: just that session's terminal.
const term = new URLSearchParams(location.search).get("term");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{term ? <SessionWindow term={term} /> : <App />}</React.StrictMode>,
);

// Self-test of the built app: only when started with RINNE_SELFTEST=1 (see src/selftest.ts). Main window only.
if (!term) {
  import("@tauri-apps/api/core").then(({ invoke }) =>
    invoke<boolean>("selftest_enabled").then((on) => { if (on) import("./selftest").then((m) => m.selftest()); }).catch(() => {}),
  );
}
