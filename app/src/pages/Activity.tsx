import { Fragment, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed, who } from "../api";
import { Route, useNav } from "../shell/nav";
import { t, t as tr } from "../i18n";

type Event = { at_ms: number; kind: "approval" | "trust" | "schedule" | "flow" | "session" | "merge"; who: string; what: string; result: string; detail: string; terminal: string | null; bot: string | null; flow: string | null };
const KINDS: [string, string][] = [["", t("All")], ["approval", t("Approvals")], ["trust", t("Trust")], ["schedule", t("Schedules")], ["flow", t("Flows")], ["session", t("Sessions")], ["merge", t("Merges and pull requests")]];
const CHIP: Record<string, string> = { allowed: "chip--ok", done: "chip--ok", started: "chip--ok", merged: "chip--ok", trusted: "chip--ok", denied: "chip--danger", failed: "chip--danger" };
const route = (e: Event): Route | null => (e.flow ? { page: "flows", flow: e.flow } : e.bot ? { page: "bots", bot: e.bot } : e.terminal ? { page: "sessions", session: e.terminal } : null);

/** Activity: who did what, newest first. Read from Rinne's own records; nothing here can be changed. */
export function Activity({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [list, setList] = useState<Event[] | null>(null);
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [n, setN] = useState(100);
  useEffect(() => {
    const load = () => invoke<Event[]>("activity_list").then(setList, (e) => { setList([]); onError(failed(tr("read the activity"), e)); });
    load(); const t = setInterval(load, 10000); return () => clearInterval(t);
  }, []);
  const words = q.trim().toLowerCase();
  const found = (list ?? []).filter((e) => (!kind || e.kind === kind) && (!words || `${e.what} ${e.detail} ${e.terminal ?? ""} ${e.who} ${e.result}`.toLowerCase().includes(words)));
  let day = "";
  return (
    <div className="main">
      <header className="header"><div className="titles"><h1>{t("Activity")}</h1><p className="sub">{t("Approvals you gave or refused, folders you trusted, schedules and flows that ran, sessions started and merged. Approvals and trust are noted from this version on.")}</p></div></header>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <div className="seg" role="tablist" aria-label={t("Kind")}>{KINDS.map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} onClick={() => { setKind(k); setN(100); }}>{l}</button>)}</div>
        <input className="input" type="search" aria-label={t("Search activity")} placeholder={t("Search…")} style={{ flex: 1, minWidth: 180 }} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!list && <p className="sub">{t("Loading activity…")}</p>}
      {list && found.length === 0 && <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{list.length ? t("Nothing matches") : t("Nothing yet")}</h2><p>{list.length ? t("Try another word or pick All.") : t("What you approve, and what schedules, flows and sessions do, shows up here.")}</p></section>}
      {found.length > 0 && (
        <section className="card card--list">
          {found.slice(0, n).map((e, i) => {
            const d = new Date(e.at_ms).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" }), head = d !== day, to = route(e);
            day = d;
            return (
              <Fragment key={i}>
                {head && <div className="li eyebrow" style={{ minHeight: 36 }}>{d}</div>}
                <div className="li ac-row">
                  <span className="small ac-time">{new Date(e.at_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="ac-what"><span className={e.kind === "approval" ? "mono" : undefined} style={{ color: "var(--ink)", overflowWrap: "anywhere" }}>{e.what}</span>
                    <span className="small">{[e.who, e.terminal && who(e.terminal), e.detail].filter(Boolean).join(" · ")}</span></span>
                  <span className={`chip ${CHIP[e.result] ?? "chip--neutral"}`}>{e.result[0]?.toUpperCase() + e.result.slice(1)}</span>
                  {to ? <button className="btn btn--ghost btn--sm" aria-label={t("Open: {what}", { what: e.what })} onClick={() => go(to)}>{t("Open")}</button> : <span style={{ width: 60 }} />}
                </div>
              </Fragment>
            );
          })}
        </section>
      )}
      {found.length > n && <div><button className="btn btn--secondary btn--sm" onClick={() => setN(n + 200)}>{t("Show more")}</button></div>}
    </div>
  );
}
