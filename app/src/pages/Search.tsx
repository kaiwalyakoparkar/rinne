import { ReactNode, useEffect, useRef, useState } from "react";
import { Entry, failed, Hit, insight } from "../api";
import { Cmd } from "../shell/Palette";
import { Route, useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { since } from "../status";
import { Markdown } from "./Markdown";
import { t } from "../i18n";

/** Where a hit opens. Conversations of the full page open in place (Conversation below). */
export function hitRoute(h: Hit): Route {
  switch (h.kind) {
    case "bot": return { page: "bots", bot: h.bot ?? undefined };
    case "channel": return { page: "bots", channel: h.channel ?? undefined };
    case "workflow": return { page: "workflow", name: h.title };
    case "file": return { page: "library", tab: "files", path: h.path };
    case "plan": return { page: "library", tab: "plans", path: h.path };
    case "schedule": return { page: "schedules" };
    default:
      if (h.channel) return { page: "bots", channel: h.channel };
      if (h.path) return { page: "search", talk: h.path, entry: h.entry ?? undefined };
      // A discarded session is not on the Sessions page: look for its conversation instead.
      return h.discarded ? { page: "search", q: h.title } : { page: "sessions", session: h.terminal || undefined };
  }
}
const KIND: Record<Hit["kind"], [string, string]> = {
  project: [t("Project"), t("Projects")], session: [t("Session"), t("Sessions")], bot: [t("Bot"), t("Bots")], channel: [t("Channel"), t("Channels")], message: [t("Conversation"), t("Conversations")],
  file: [t("File"), t("Files")], plan: [t("Plan or agent file"), t("Plans and agent files")], schedule: [t("Schedule"), t("Schedules")], workflow: [t("Harness job"), t("Harness jobs")],
};
const KINDS = Object.keys(KIND) as Hit["kind"][];

/** ⌘K: what the palette does not list itself (it already has active sessions, bots and workflows). */
export async function paletteFind(q: string, go: (r: Route) => void): Promise<Cmd[]> {
  const hits = await insight.search(q, false);
  const rest = hits.filter((h) => !["bot", "workflow"].includes(h.kind) && !(h.kind === "session" && !h.archived));
  return [
    ...rest.slice(0, 20).map((h) => ({ group: `${KIND[h.kind][0]} · ${h.kind === "message" ? h.title : h.sub}`, label: h.kind === "message" ? h.snippet : h.title, run: () => go(h.kind === "message" && h.path ? { page: "search", q, talk: h.path, entry: h.entry ?? undefined } : hitRoute(h)) })),
    { group: t("Search"), label: t("Search everything for “{q}”", { q: q }), run: () => go({ page: "search", q }) },
  ];
}

/** The words of `q` marked in `text`. */
export function Marked({ text, q }: { text: string; q: string }) {
  const words = q.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  return <>{text.split(new RegExp(`(${words.join("|")})`, "gi")).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

/** A dialog over the page: Esc or a click outside closes it, Tab stays inside, focus comes back after. */
export function Over({ title, head, onClose, children }: { title: string; head?: ReactNode; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => was?.focus?.();
  }, []);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab") return;
    const f = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, textarea, iframe, [tabindex='0']")];
    const at = f.indexOf(document.activeElement as HTMLElement);
    if (!f.length || (e.shiftKey ? at > 0 : at >= 0 && at < f.length - 1)) return;
    e.preventDefault();
    f[e.shiftKey ? f.length - 1 : 0].focus();
  };
  return (
    <div className="in-over" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="card in-dialog" style={{ outline: "none" }} onKeyDown={key}>
        <div className="in-dhead">
          <h2 className="in-grow in-trunc" title={title}>{title}</h2>
          {head}
          <button className="btn--icon" aria-label={t("Close")} onClick={onClose}>{icons.close}</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const brief = (input: unknown) => {
  const o = (input ?? {}) as Record<string, unknown>;
  const v = o.description ?? o.file_path ?? o.command ?? o.pattern ?? o.url ?? "";
  return typeof v === "string" ? v : "";
};
const STEP = 300;

/** One conversation, read-only, opened at `at`. Works for finished and discarded sessions too. */
export function Conversation({ path, at, q = "", onClose, onOpen, onError }: { path: string; at?: number; q?: string; onClose: () => void; onOpen?: () => void; onError: (m: string) => void }) {
  const [list, setList] = useState<Entry[] | null>(null);
  const [from, setFrom] = useState(0);
  const hit = useRef<HTMLDivElement>(null);
  useEffect(() => {
    insight.transcript(path).then((l) => { setFrom(Math.max(0, (at ?? l.length) - STEP / 2)); setList(l); }).catch((e) => { onError(failed(t("open the conversation"), e)); onClose(); });
  }, [path]);
  useEffect(() => { hit.current?.scrollIntoView({ block: "center" }); }, [list]);
  // ponytail: a window of the conversation around the hit; "earlier"/"later" grow it. Virtualise if people read whole ones here.
  const [to, setTo] = useState(STEP);
  const shown = list?.slice(from, from + to) ?? [];
  // Find in this conversation: which entries have the words, and which of them is on screen.
  const [find, setFind] = useState("");
  const [cur, setCur] = useState(-1);
  const [copied, setCopied] = useState(-1);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (e: Entry) => { if (!words.length || e.role === "note") return false; const t = `${e.text} ${e.tool ? `${e.tool.name} ${JSON.stringify(e.tool.input)} ${e.tool.result ?? ""}` : ""}`.toLowerCase(); return words.every((w) => t.includes(w)); };
  const finds = words.length ? (list ?? []).flatMap((e, i) => (has(e) ? [i] : [])) : [];
  const target = finds[cur] ?? at;
  const step = (d: number) => {
    if (!finds.length) return;
    const n = cur < 0 ? (d > 0 ? 0 : finds.length - 1) : (cur + d + finds.length) % finds.length;
    setCur(n);
    if (finds[n] < from || finds[n] >= from + to) { setFrom(Math.max(0, finds[n] - STEP / 2)); setTo(STEP); }
  };
  useEffect(() => { if (cur >= 0) hit.current?.scrollIntoView({ block: "center" }); }, [cur, find]);
  const copy = (e: Entry, i: number) => navigator.clipboard.writeText(e.tool ? `${e.tool.name}\n${JSON.stringify(e.tool.input, null, 2)}${e.tool.result != null ? `\n\n${e.tool.result}` : ""}` : e.text).then(() => setCopied(i), (x) => onError(failed("copy", x)));
  return (
    <Over title={t("Conversation")} onClose={onClose} head={onOpen && <button className="btn btn--secondary btn--sm" onClick={onOpen}>{t("Open")}</button>}>
      <div className="in-tools" style={{ padding: "8px 16px", borderBottom: "1px solid var(--line)" }}>
        <input className="input in-grow" type="search" aria-label={t("Find in this conversation")} placeholder={t("Find in this conversation…")} style={{ minHeight: 32 }} value={find} onChange={(e) => { setFind(e.target.value); setCur(-1); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
        <span className="small" role="status">{words.length ? (finds.length ? `${cur < 0 ? "" : `${cur + 1} of `}${finds.length}` : t("Not found")) : ""}</span>
        <button className="btn btn--ghost btn--sm" disabled={!finds.length} aria-label={t("Previous match")} onClick={() => step(-1)}>↑</button>
        <button className="btn btn--ghost btn--sm" disabled={!finds.length} aria-label={t("Next match")} onClick={() => step(1)}>↓</button>
      </div>
      <div className="in-dbody stack">
        {!list ? <p className="small">{t("Reading the conversation…")}</p> : list.length === 0 ? <p className="small">{t("Nothing was said in this conversation.")}</p> : null}
        {from > 0 && <button className="btn btn--ghost btn--sm" onClick={() => { const f = Math.max(0, from - STEP); setTo(to + from - f); setFrom(f); }}>{t("Show earlier")}</button>}
        {shown.map((e, n) => {
          const i = from + n, on = i === target, marks = cur >= 0 ? find : q;
          if (e.role === "note") return null;
          return (
            <div key={i} ref={on ? hit : undefined} className={`in-turn ${e.role === "user" ? "in-turn--user" : ""} ${on ? "in-turn--at" : ""}`}>
              {e.tool ? (
                <details key={`${on && cur >= 0}`} open={on && cur >= 0}><summary className="small" style={{ cursor: "pointer" }}>{e.tool.failed ? t("Failed: ") : ""}<b>{e.tool.name}</b> {brief(e.tool.input)}</summary>
                  <button className="btn btn--ghost btn--sm" onClick={() => copy(e, i)}>{copied === i ? t("Copied") : t("Copy")}</button><pre className="trace" style={{ maxHeight: 240 }}>{JSON.stringify(e.tool.input, null, 2)}{e.tool.result != null ? `\n\n${e.tool.result}` : ""}</pre></details>
              ) : e.role === "thinking" ? (
                <details key={`${on && cur >= 0}`} open={on && cur >= 0}><summary className="small" style={{ cursor: "pointer" }}>{t("Thinking")}</summary><p className="small" style={{ whiteSpace: "pre-wrap" }}>{e.text}</p></details>
              ) : (
                <>
                  <span className="small"><b>{e.role === "user" ? t("You") : t("Claude")}</b>{e.at_ms > 0 && ` · ${new Date(e.at_ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`} <button className="in-link small" onClick={() => copy(e, i)}>{copied === i ? t("Copied") : t("Copy")}</button></span>
                  {on || e.role === "user" ? <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><Marked text={e.text} q={on ? marks : ""} /></div> : <Markdown text={e.text} />}
                </>
              )}
            </div>
          );
        })}
        {list && from + to < list.length && <button className="btn btn--ghost btn--sm" onClick={() => setTo(to + STEP)}>{t("Show later")}</button>}
      </div>
    </Over>
  );
}

/** Search everything. */
export function Search({ q: q0 = "", talk, entry, onError }: { q?: string; talk?: string; entry?: number; onError: (m: string) => void }) {
  const go = useNav();
  const [q, setQ] = useState(q0);
  const [titles, setTitles] = useState(false);
  const [kind, setKind] = useState<Hit["kind"] | null>(null);
  const [res, setRes] = useState<{ q: string; hits: Hit[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ path: string; at?: number; hit?: Hit } | null>(talk ? { path: talk, at: entry } : null);
  const query = q.trim();
  useEffect(() => {
    if (query.length < 2) { setRes(null); setBusy(false); return; }
    let on = true;
    setBusy(true);
    const t = setTimeout(() => insight.search(query, titles)
      .then((hits) => { if (on) { setRes({ q: query, hits }); setKind(null); } })
      .catch((e) => { if (on) onError(failed("search", e)); })
      .finally(() => { if (on) setBusy(false); }), 250);
    return () => { on = false; clearTimeout(t); };
  }, [query, titles]);
  const pick = (h: Hit) => (h.kind === "message" && h.path ? setOpen({ path: h.path, at: h.entry ?? undefined, hit: h }) : go(hitRoute(h)));
  const present = KINDS.filter((k) => res?.hits.some((h) => h.kind === k));
  const from = open?.hit ?? res?.hits.find((h) => h.kind === "message" && h.path === open?.path);
  const place: Route | null = !from ? null : from.bot ? { page: "bots", bot: from.bot } : from.discarded ? null : { page: "sessions", session: from.terminal };
  return (
    <div className="main in-page">
      <header className="header"><div className="titles"><h1>{t("Search")}</h1><p className="sub">{t("Projects, sessions and everything said in them, bots, files, plans, schedules and Harness jobs. Merged and discarded sessions too.")}</p></div></header>
      <div className="in-tools">
        <input className="input in-grow" type="search" autoFocus={!talk} aria-label={t("Search everything")} placeholder={t("Search everything…")} value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={titles} onChange={(e) => setTitles(e.target.checked)} /> {" "}{t("Titles only")}</label>
      </div>
      <p className="small" role="status" style={{ minHeight: 18 }}>{query.length < 2 ? t("Type two letters or more. Every word must be there, in any order.") : busy ? t("Searching…") : res ? (res.hits.length === 0 ? t("Nothing found for “{q}”.{x}", { q: res.q, x: titles ? t(" Turn off Titles only to look inside conversations.") : t(" Try fewer words.") }) : `${res.hits.length >= 200 ? t("The first ") : ""}${res.hits.length} found`) : ""}</p>
      {present.length > 1 && (
        <div className="in-tools" role="group" aria-label={t("Show only")}>
          {present.map((k) => <button key={k} className={`chip ${kind === k ? "chip--warn" : "chip--neutral"}`} style={{ border: 0, cursor: "pointer", minHeight: 28, padding: "0 12px" }} aria-pressed={kind === k} onClick={() => setKind(kind === k ? null : k)}>{KIND[k][1]} {res!.hits.filter((h) => h.kind === k).length}</button>)}
        </div>
      )}
      {res && present.filter((k) => !kind || k === kind).map((k) => (
        <section key={k} className="stack" style={{ opacity: busy ? 0.6 : 1 }}>
          <h2 className="eyebrow">{KIND[k][1]}</h2>
          <div className="card" style={{ overflow: "hidden" }}>
            {res.hits.filter((h) => h.kind === k).map((h, i, l) => (
              <button key={i} className="in-row" onClick={() => pick(h)}>
                <span className="in-grow">
                  <span className="row" style={{ gap: 8, minWidth: 0 }}><b className="in-trunc" style={{ fontWeight: 600 }}><Marked text={h.title} q={res.q} /></b>
                    {h.archived && <span className="chip chip--neutral">{h.discarded ? t("Discarded") : t("Merged")}</span>}</span>
                  <span className="small in-trunc" style={{ display: "block" }}>{h.sub}{h.more > 0 && l[i + 1]?.path !== h.path ? t(" · {more} more in this conversation", { more: h.more }) : ""}</span>
                  {h.snippet && <span style={{ display: "block", fontSize: 13, color: "var(--ink-2)", overflowWrap: "anywhere" }}><Marked text={h.snippet} q={res.q} /></span>}
                </span>
                {h.at_ms > 0 && <span className="small" style={{ flex: "none" }} title={new Date(h.at_ms).toLocaleString()}>{since(h.at_ms)}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}
      {open && <Conversation key={open.path + open.at} path={open.path} at={open.at} q={res?.q ?? query} onClose={() => setOpen(null)} onOpen={place ? () => go(place) : undefined} onError={onError} />}
    </div>
  );
}
