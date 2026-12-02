import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { themeNow, usePrefs } from "../prefs";
import { icons } from "../shell/Shell";
import { t, t as tr } from "../i18n";

type Tab = { id: number; url: string; title: string; loading: boolean };
type Bar = { tabs: Tab[]; active: number; note: string };

/** The bar of Rinne's browser window (webview "browser-ui", 84 px high): tabs, then back, forward, reload and the address. */
export function BrowserBar() {
  const [bar, setBar] = useState<Bar>({ tabs: [], active: 0, note: "" });
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState("");
  const theme = themeNow(usePrefs());
  useEffect(() => {
    invoke<Bar>("browser_state").then(setBar).catch(() => {});
    if (!isTauri()) return;
    const un = listen<Bar>("browser", (e) => setBar(e.payload));
    return () => { un.then((f) => f()); };
  }, []);
  const tab = bar.tabs.find((t) => t.id === bar.active);
  useEffect(() => { if (!editing) setAddr(tab?.url ?? ""); }, [tab?.url, editing]);
  const act = (cmd: string, args: Record<string, unknown> = {}) => { setProblem(""); invoke(cmd, args).catch((e) => setProblem(String(e))); };
  const go = (newTab: boolean) => { setEditing(false); act("browser_go", { input: addr, new: newTab }); };
  const msg = problem || bar.note;
  return (
    <div className="bw" data-theme={theme}>
      <div className="bw-tabs" role="tablist" aria-label={t("Tabs")}>
        {bar.tabs.map((t) => (
          <div key={t.id} className="bw-tab" role="presentation" data-on={t.id === bar.active || undefined}>
            <button role="tab" aria-selected={t.id === bar.active} title={t.url} onClick={() => act("browser_select", { id: t.id })}>{t.loading && <span className="dot live-dot" style={{ background: "var(--accent)" }} />}<span className="bw-title">{t.title || t.url}</span></button>
            <button className="bw-x" aria-label={tr("Close {x}", { x: t.title || "tab" })} onClick={() => act("browser_close", { id: t.id })}>{icons.close}</button>
          </div>
        ))}
        <button className="btn--icon" aria-label={t("New tab")} title={t("New tab (⌘↵ in the address)")} onClick={() => { setEditing(true); setAddr(""); (document.getElementById("bw-addr") as HTMLInputElement | null)?.focus(); }}>{icons.plus}</button>
      </div>
      <div className="bw-row">
        <button className="btn--icon" aria-label={t("Back")} disabled={!tab} onClick={() => act("browser_nav", { id: bar.active, what: "back" })}>{icons.back}</button>
        <button className="btn--icon" aria-label={t("Forward")} disabled={!tab} onClick={() => act("browser_nav", { id: bar.active, what: "forward" })}><span style={{ display: "inline-flex", transform: "rotate(180deg)" }}>{icons.back}</span></button>
        <button className="btn--icon" aria-label={tab?.loading ? t("Stop") : t("Reload")} disabled={!tab} onClick={() => act("browser_nav", { id: bar.active, what: tab?.loading ? "stop" : "reload" })}>{tab?.loading ? icons.close : <span aria-hidden="true">↻</span>}</button>
        <input id="bw-addr" className="input mono bw-addr" aria-label={t("Address")} spellCheck={false} placeholder={t("Type an address or words to search")} value={addr}
          onFocus={(e) => { setEditing(true); e.target.select(); }} onBlur={() => setEditing(false)} onChange={(e) => setAddr(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") go(e.metaKey || !tab); if (e.key === "Escape") { setEditing(false); setAddr(tab?.url ?? ""); } }} />
        <button className="btn btn--ghost btn--sm" disabled={!tab} title={t("Open this page in your default browser")} onClick={() => act("browser_external", { id: bar.active })}>{t("Open in your browser")}</button>
        <button className="btn btn--ghost btn--sm" disabled={!tab} title={t("Cookies, site storage and cache of this browser")} onClick={() => act("browser_clear")}>{t("Clear data")}</button>
      </div>
      {msg && <div className="bw-note" role="status">{msg}</div>}
    </div>
  );
}
