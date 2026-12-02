import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { themeNow, usePrefs } from "../prefs";
import { t } from "../i18n";

type Item = { term: string; name: string; state: "needs" | "working" | "finished"; what: string };
const DOT: Record<Item["state"], string> = { needs: "var(--warn-dot)", working: "var(--accent)", finished: "var(--ok)" };

/** The floating panel (its own small window, label "dock"): one row per session or bot that works, needs you or just finished. */
export function Dock() {
  const [items, setItems] = useState<Item[] | null>(null);
  const theme = themeNow(usePrefs());
  useEffect(() => {
    invoke<Item[]>("dock_glance").then(setItems, () => setItems([]));
    if (!isTauri()) return;
    const un = listen<Item[]>("glance", (e) => setItems(e.payload));
    return () => { un.then((f) => f()); };
  }, []);
  const needs = items?.filter((i) => i.state === "needs").length ?? 0;
  return (
    <div className="dk" data-theme={theme} data-tauri-drag-region>
      <div className="dk-head" data-tauri-drag-region><b>{t("Rinne")}</b><span className="small">{needs ? (needs === 1 ? t("1 needs you") : t("{needs} need you", { needs })) : t("Nothing needs you")}</span></div>
      {items?.length === 0 && <p className="small dk-empty">{t("No session or bot is working right now.")}</p>}
      <ul className="dk-list">{items?.map((i) => (
        <li key={i.term}><button className="dk-row" onClick={() => invoke("dock_open", { term: i.term }).catch(() => {})} title={t("Open {name}", { name: i.name })}>
          <span className={`dot ${i.state === "working" ? "live-dot" : ""}`} style={{ background: DOT[i.state] }} />
          <span className="dk-name">{i.name}</span><span className="small">{i.what}</span>
        </button></li>
      ))}</ul>
    </div>
  );
}
