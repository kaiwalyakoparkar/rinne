import { ReactNode } from "react";
import { needYou, Route, useNav } from "./nav";
import { STATUS } from "../status";
import { keyLabel, shortcuts, usePrefs } from "../prefs";
import { t } from "../i18n";
import { UpdatePill } from "./Update";

const I = (d: string[], extra?: ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>
    {extra}
    {d.map((p) => <path key={p} d={p} />)}
  </svg>
);

export const icons = {
  home: I(["M3 11l9-7 9 7", "M5 10v10h14V10"]),
  inbox: I(["M4 13l2.5-7h11L20 13v6H4z", "M4 13h5l1 2h4l1-2h5"]),
  bots: I(["M12 4v4M9 14h.01M15 14h.01"], <rect x="5" y="8" width="14" height="11" rx="3" />),
  sessions: I(["M6 9l3 3-3 3M12 15h6"], <rect x="3" y="4" width="18" height="16" rx="2" />),
  harness: I(["M4 6l2 2 3-3M4 13l2 2 3-3M12 7h8M12 14h8M4 20h16"]),
  connections: I(["M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0V8zM12 18v4"]),
  plus: I(["M12 7v10M7 12h10"]),
  moon: I(["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"]),
  sun: I(["M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"], <circle cx="12" cy="12" r="4" />),
  search: I(["m20 20-3.5-3.5"], <circle cx="11" cy="11" r="7" />),
  check: I(["M5 12l5 5L20 7"]),
  arrow: I(["M5 12h14M13 6l6 6-6 6"]),
  lock: I(["M8 11V8a4 4 0 0 1 8 0v3"], <rect x="5" y="11" width="14" height="9" rx="2" />),
  alert: I(["M12 8v5M12 16h.01"], <circle cx="12" cy="12" r="9" />),
  bookmark: I(["M6 4h12v16l-6-4-6 4z"]),
  /** Rinne's mark (icons/rinne.svg): the wheel, with its top spoke and hub in gold. */
  rinne: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true" style={{ flex: "none" }}>
      <g className="rinne-wheel">
        <circle cx="12" cy="12" r="5.6" strokeWidth="1.6" />
        {[45, 90, 135, 180, 225, 270, 315].map((a) => <g key={a} transform={`rotate(${a} 12 12)`}><path d="M12 12V3.9" /><circle cx="12" cy="2.6" r="1.3" /></g>)}
        <g stroke="var(--accent)" fill="var(--accent)"><path d="M12 12V3.9" /><circle cx="12" cy="2.6" r="1.3" /></g>
        <circle cx="12" cy="12" r="1.9" fill="var(--accent)" stroke="none" />
      </g>
    </svg>
  ),
  back: I(["M15 6l-6 6 6 6"]),
  panel: I(["M9 4v16"], <rect x="3" y="4" width="18" height="16" rx="2" />),
  more: I(["M6 12h.01M12 12h.01M18 12h.01"]),
  files: I(["M6 3h8l4 4v14H6z", "M14 3v4h4"]),
  git: I(["M6 3v12M18 9a9 9 0 0 1-9 9"], <><circle cx="6" cy="18" r="3" /><circle cx="18" cy="6" r="3" /></>),
  beside: I(["M12 4v16"], <rect x="3" y="4" width="18" height="16" rx="2" />),
  close: I(["M6 6l12 12M18 6L6 18"]),
  clock: I(["M12 7.5V12l3 2"], <circle cx="12" cy="12" r="9" />),
  library: I(["M4 5h4v15H4zM8 5h4v15H8z", "M14.5 6l3.8-1 3.7 14-3.8 1z"]),
  flow: I(["M12 8v3M12 11H6v3M12 11h6v3"], <><rect x="9" y="3" width="6" height="5" rx="1.5" /><rect x="3" y="14" width="6" height="6" rx="1.5" /><rect x="15" y="14" width="6" height="6" rx="1.5" /></>),
  activity: I(["M3 12h4l3-7 4 14 3-7h4"]),
  settings: I(["M4 7h9M17 7h3M4 17h3M11 17h9"], <><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>),
  usage: I(["M4 20h16M7 16v-5M12 16V6M17 16v-8"]),
  star: I(["M12 4l2.5 5.2 5.5.8-4 4 1 5.6-5-2.7-5 2.7 1-5.6-4-4 5.5-.8z"]),
  globe: I(["M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"], <circle cx="12" cy="12" r="9" />),
  code: I(["M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12"]),
  gear: I(["M12 2.25v2.85M12 18.9v2.85M2.25 12h2.85M18.9 12h2.85M5.1 5.1l2 2M16.9 16.9l2 2M5.1 18.9l2-2M16.9 7.1l2-2"], <><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="6.9" /></>),
  down: I(["M7 10l5 5 5-5"]),
  enter: I(["M19 5v6a3 3 0 0 1-3 3H6M10 10l-4 4 4 4"]),
  shield: I(["M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z", "M9 12l2 2 4-4"]),
  external: I(["M8 16L16 8M9 8h7v7"]),
};

/** Native traffic lights sit over the left of this bar (titleBarStyle Overlay); the bar is the drag region. */
export function TitleBar({ title }: { title: string }) {
  return (
    <div className="titlebar" data-tauri-drag-region style={{ height: 40, display: "grid", gridTemplateColumns: "minmax(0,1fr) auto minmax(0,1fr)", alignItems: "center", padding: "0 16px 0 84px", background: "var(--surface-2)", borderBottom: "1px solid var(--line)", color: "var(--ink-2)" }}>
      <span data-tauri-drag-region />
      <div data-tauri-drag-region style={{ fontSize: 13, fontWeight: 600 }}>{title}</div>
      {/* Only the empty space drags: the pill and its popover have no drag attribute, so they stay clickable. */}
      <div data-tauri-drag-region style={{ display: "flex", justifyContent: "flex-end", minWidth: 0 }}><UpdatePill /></div>
    </div>
  );
}

export type RailItem = { name: string; label: string; state: "running" | "waiting" | "idle"; note?: string; count?: number };

export function Rail(p: {
  active: Route["page"];
  activeItem?: string;
  inboxCount: number;
  bots: RailItem[];
  workflows: RailItem[];
  theme: "light" | "dark";
  onTheme: () => void;
  status?: string;
}) {
  const go = useNav();
  const prefs = usePrefs(), keys = shortcuts(prefs), me = prefs.name?.trim() || t("You");
  const nav: [Route["page"], string, ReactNode, Route][] = [
    ["home", t("Home"), icons.home, { page: "home" }],
    ["inbox", t("Inbox"), icons.inbox, { page: "inbox" }],
    ["bots", t("Bots"), icons.bots, { page: "bots" }],
    ["sessions", t("Sessions"), icons.sessions, { page: "sessions" }],
    ["harness", t("Harness"), icons.harness, { page: "harness" }],
    ["schedules", t("Schedules"), icons.clock, { page: "schedules" }],
    ["library", t("Library"), icons.library, { page: "library" }],
    ["usage", t("Usage"), icons.usage, { page: "usage" }],
    ["search", t("Search"), icons.search, { page: "search" }],
    ["connections", t("Connections"), icons.connections, { page: "connections" }],
    ["flows", t("Flows"), icons.flow, { page: "flows" }],
    ["activity", t("Activity"), icons.activity, { page: "activity" }],
  ];
  const item = (on: boolean): React.CSSProperties => ({
    display: "flex", alignItems: "center", gap: 12, minHeight: 32, padding: "0 12px", borderRadius: 10, border: 0, width: "100%", textAlign: "left", cursor: "pointer",
    fontWeight: 500, color: on ? "var(--ink)" : "var(--ink-2)", background: on ? "var(--surface)" : "transparent",
    boxShadow: on ? "var(--elev), 0 0 0 1px var(--line)" : "none",
  });
  const group = (title: string, rows: RailItem[], page: "bots" | "workflow", add: string, addRoute: Route) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span className="eyebrow" style={{ padding: "0 12px 8px" }}>{title}</span>
      {rows.map((r) => {
        const on = (p.active === page || (page === "workflow" && p.active === "workflow")) && p.activeItem === r.name;
        return (
          <button key={r.name} className="rail-item" title={r.label} style={{ ...item(on), fontSize: 13 }} aria-current={on ? "page" : undefined}
            onClick={() => go(page === "bots" ? { page: "bots", bot: r.name } : { page: "workflow", name: r.name })}>
            <span style={{ width: 18, display: "flex", justifyContent: "center" }}>
              <span className={`dot ${r.state === "running" ? "live-dot" : ""}`} title={r.state === "running" ? STATUS.working.label : r.state === "waiting" ? STATUS.needs.label : undefined}
                style={{ background: r.state === "running" ? "var(--accent)" : r.state === "waiting" ? "var(--warn-dot)" : "var(--line-strong)" }} />
            </span>
            <span className="rail-label" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.label}</span>
            {r.count ? <span className="chip chip--warn">{r.count}</span> : r.note ? <span className="rail-note" style={{ fontSize: 12, color: "var(--ink-3)" }}>{r.note}</span> : null}
          </button>
        );
      })}
      <button className="rail-item" title={add} style={{ ...item(false), fontSize: 13, color: "var(--ink-3)" }} onClick={() => go(addRoute)}>{icons.plus}<span className="rail-label">{add}</span></button>
    </div>
  );
  return (
    <nav aria-label={t("Main")} className="rail" style={{ background: "var(--surface-2)", borderRight: "1px solid var(--line)", padding: "24px 12px", display: "flex", flexDirection: "column", gap: 24, minHeight: 0, overflow: "auto" }}>
      <button className="rail-brand" onClick={() => go({ page: "home" })} style={{ alignSelf: "flex-start", padding: "0 12px", border: 0, background: "transparent", cursor: "pointer", fontFamily: "Syne, Manrope, sans-serif", fontWeight: 800, fontSize: 16, letterSpacing: "-0.02em", color: "var(--ink)" }}>rinne</button>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {nav.map(([key, label, icon, route], i) => {
          const on = p.active === key || (key === "harness" && (p.active === "workflow" || p.active === "newworkflow")) || (key === "bots" && p.active === "newbot");
          return (
            <button key={key} className="rail-item" style={item(on)} aria-current={on ? "page" : undefined} title={keys[`go-${i + 1}`] ? `${label} · ${keyLabel(keys[`go-${i + 1}`])}` : label} onClick={() => go(route)}>
              {icon}<span className="rail-label" style={{ flex: 1 }}>{label}</span>
              {key === "inbox" && p.inboxCount > 0 && <span className="chip chip--warn" aria-label={needYou(p.inboxCount)}>{p.inboxCount}</span>}
            </button>
          );
        })}
      </div>
      {group(t("Bots"), p.bots, "bots", t("New bot"), { page: "newbot" })}
      {group(t("Harness jobs"), p.workflows, "workflow", t("New Harness job"), { page: "newworkflow" })}
      <div className="rail-foot" style={{ marginTop: "auto", borderTop: "1px solid var(--line)", padding: "16px 4px 0 12px", display: "flex", alignItems: "center", gap: 12 }}>
        <span className="rail-you" style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--surface-3)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 600, color: "var(--ink-2)" }} aria-hidden="true">{[...me][0].toUpperCase()}</span>
        <span className="rail-you" style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={me}>{me}</span>
          {p.status && <span style={{ fontSize: 12, color: "var(--warn)" }}>{p.status}</span>}
        </span>
        <button className="btn--icon" onClick={() => go({ page: "settings" })} aria-label={t("Settings")} title={t("Settings · ⌘,")} aria-current={p.active === "settings" ? "page" : undefined}>{icons.settings}</button>
        <button className="btn--icon" onClick={p.onTheme} aria-label={p.theme === "light" ? t("Switch to dark mode") : t("Switch to light mode")}>{p.theme === "light" ? icons.moon : icons.sun}</button>
      </div>
    </nav>
  );
}

export type AttentionItem = { label: ReactNode; route: Route; danger?: boolean };

export function Attention({ items, summary }: { items: AttentionItem[]; summary?: { text: string; route: Route } }) {
  const go = useNav();
  if (!items.length && !summary) return null;
  return (
    <footer aria-label={t("Needs you")} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, minHeight: 52, padding: "8px 24px", borderTop: "1px solid var(--line)", background: "var(--surface)", fontSize: 13 }}>
      <a className="eyebrow" style={{ marginRight: 8, textDecoration: "none" }} onClick={() => go({ page: "inbox" })}>{t("Needs you")}</a>
      {items.map((it, i) => (
        <button key={i} className={`pill-link ${it.danger ? "pill-link--danger" : ""}`} onClick={() => go(it.route)}>
          {it.danger ? icons.alert : <span className="dot" style={{ background: "var(--warn-dot)" }} />}{it.label}
        </button>
      ))}
      {summary && (
        <a style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8, color: "var(--ink-3)", textDecoration: "none" }} onClick={() => go(summary.route)}>
          <span style={{ color: "var(--ok)", display: "inline-flex" }}>{icons.check}</span>{summary.text}
        </a>
      )}
    </footer>
  );
}
