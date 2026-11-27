import { useState } from "react";
import SessionView from "./SessionView";
import { who } from "../api";

/** A session in its own window, to put on another monitor. The session keeps running when this window closes. */
export default function SessionWindow({ term }: { term: string }) {
  const [error, setError] = useState("");
  let theme = "light";
  try { theme = localStorage.getItem("theme") === "dark" ? "dark" : "light"; } catch { /* default */ }
  return (
    <div data-theme={theme} style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#000" }}>
      {error && <div className="banner" role="alert">{error}</div>}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }} aria-label={`Terminal for ${who(term)}`}>
        <SessionView id={term} onError={setError} />
      </div>
    </div>
  );
}
