import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { err, failed, who } from "../api";
import { icons } from "../shell/Shell";
import { Ask, askWhat, needYou, Route, useNav } from "../shell/nav";
import { listWorkspaces, WsInfo } from "./Sessions";
import { since } from "../status";
import { TABLE_WRITE, TableWrite, tableWriteSummary } from "./bots/TableWrite";
import { CallDiff, FILE_TOOLS } from "./project/Changes";
import { Diff } from "./harness/parts";
import { answerReview } from "./loopStore";
import { t } from "../i18n";

export type Pending = { id: number; session: string; tool_name: string; tool_input: Record<string, unknown>; cwd: string; since_ms: number };

// Gate items: refreshed on every "gate" event from the backend.
let pending: Pending[] = [];
const subs = new Set<() => void>();
async function refresh() {
  try { pending = await invoke<Pending[]>("gate_list"); } catch { pending = []; }
  subs.forEach((s) => s());
}
let started = false;
export function usePending(): Pending[] {
  if (!started) { started = true; refresh(); listen("gate", refresh); }
  return useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => pending);
}

/** One line a person can read: what the call would do. */
export function describe(p: Pending): { kind: string; title: string; body: string } {
  const i = p.tool_input as Record<string, string>;
  switch (p.tool_name) {
    case "Bash": return { kind: "Command", title: t("Run {x}", { x: i.command.length > 80 ? i.command.slice(0, 80) + "…" : i.command }), body: i.description ? t("{command}\n\n# the agent says: {description}", { command: i.command, description: i.description }) : i.command };
    case "Write": return { kind: "New file", title: t("Write {file_path}", { file_path: i.file_path }), body: String(i.content ?? "") };
    case "Edit": case "MultiEdit": return { kind: "Edit", title: t("Edit {file_path}", { file_path: i.file_path }), body: i.old_string != null ? `- ${i.old_string}\n+ ${i.new_string}` : JSON.stringify(i, null, 2) };
    case "WebFetch": return { kind: "Web", title: t("Fetch {url}", { url: i.url }), body: String(i.prompt ?? "") };
    case "WebSearch": return { kind: "Web", title: t("Search the web"), body: String(i.query ?? "") };
    case TABLE_WRITE: return { kind: "Table", title: t("Change table {String}: {tableWriteSummary}", { String: String(i.table ?? ""), tableWriteSummary: tableWriteSummary(p.tool_input) }), body: "" };
    default: {
      const m = p.tool_name.match(/^mcp__([^_]+)__(.+)$/);
      return { kind: m ? m[1] : p.tool_name, title: m ? m[2].replace(/_/g, " ") : p.tool_name, body: JSON.stringify(p.tool_input, null, 2) };
    }
  }
}

const ago = (ms: number) => `waiting ${since(ms)}`;

/** I1 · Inbox */
export function Inbox({ asks: all, finished, onError }: { asks: Ask[]; finished: { title: string; sub: string; route: Route }[]; onError: (m: string) => void }) {
  const go = useNav();
  const items = usePending();
  const ideas = all.filter((a) => a.idea), asks = all.filter((a) => !a.idea);
  const [busy, setBusy] = useState("");
  async function answer(job: string, keep: boolean) {
    setBusy(job);
    try { await answerReview(job, keep); } catch (e) { onError(failed(keep ? t("try the idea") : t("skip the idea"), e)); } finally { setBusy(""); }
  }
  const sessions = [...new Set(items.map((p) => p.session))];
  const [wss, setWss] = useState<WsInfo[]>([]);
  useEffect(() => { listWorkspaces().then(setWss).catch(() => {}); }, []);
  const conflicts = wss.flatMap((w) => [
    ...Object.entries(w.overlaps).map(([f, ss]) => ({ key: w.slug + f, title: t("{join} both changed {f}", { join: ss.join(" and "), f: f }), sub: t("{slug} · whoever merges second may hit a conflict", { slug: w.slug }), term: w.sessions.find((s) => s.name === ss[0])?.terminal })),
    ...(w.escalations as { sessions: string[] }[]).map((e, i) => ({ key: w.slug + "esc" + i, title: t("{join} have gone back and forth 5 times", { join: e.sessions.join(" and ") }), sub: t("{slug} · they may need you to decide", { slug: w.slug }), term: w.sessions.find((s) => s.name === e.sessions[0])?.terminal })),
  ]);
  const row = (key: string, dot: string, title: string, sub: string, cta: string, onClick: () => void) => (
    <a key={key} className="li" onClick={onClick} style={{ textDecoration: "none", color: "var(--ink)" }}>
      <span className="dot" style={{ background: dot }} />
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>{title}</span><span className="small">{sub}</span></span>
      <span style={{ fontWeight: 600, color: "var(--ink-2)" }}>{cta} ›</span>
    </a>
  );
  if (!items.length && !all.length && !finished.length && !conflicts.length) {
    return (
      <div className="main">
        <header className="header"><div className="titles"><h1>{t("Inbox")}</h1><p className="sub">{t("Nothing needs you right now.")}</p></div></header>
        <div className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("You’re all caught up")}</h2><p>{t("Approvals, conflicts and errors show up here.")}</p><a onClick={() => go({ page: "home" })}>{t("Back to Home")}</a></div>
      </div>
    );
  }
  return (
    <div className="main">
      <header className="header"><div className="titles"><h1>{t("Inbox")}</h1><p className="sub">{needYou(sessions.length + all.length + conflicts.length)}{" · "}{t("{n} finished", { n: finished.length })}</p></div></header>
      {items.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Approvals · {length}", { length: items.length })}</h2><span className="small">{t("Nothing leaves your own copy until you approve")}</span></div>
          {sessions.map((s) => {
            const mine = items.filter((p) => p.session === s);
            const d = describe(mine[0]);
            return row(s, "var(--warn-dot)", mine.length > 1 ? t("{title} and {x} more", { title: d.title, x: mine.length - 1 }) : d.title, `${who(s)} · ${ago(mine[0].since_ms)}`, t("Review"), () => go({ page: "inbox", approve: s } as Route));
          })}
        </section>
      )}
      {ideas.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Ideas to try · {length}", { length: ideas.length })}</h2><span className="small">{t("A Harness job waits for your answer before it tries a change")}</span></div>
          {ideas.map((a) => (
            <div key={a.term} className="li" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
              <span className="row" style={{ gap: 8 }}><span className="dot" style={{ background: "var(--warn-dot)" }} /><b style={{ flex: 1, minWidth: 0 }}>{t("{name}: the coach suggests a change", { name: a.name })}</b><a onClick={() => go(a.route)}>{t("Open the job ›")}</a></span>
              {a.idea!.reason && <span className="small">{a.idea!.reason}</span>}
              {a.idea!.diff && <Diff diff={a.idea!.diff} />}
              <div className="row" style={{ flexWrap: "wrap" }}>
                <button type="button" className="btn btn--primary btn--sm" disabled={busy === a.idea!.job} onClick={() => answer(a.idea!.job, true)}>{t("Keep trying it")}</button>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy === a.idea!.job} onClick={() => answer(a.idea!.job, false)}>{t("Skip this idea")}</button>
                <span className="small">{t("If you try it, it is kept only when your examples show it helps.")}</span>
              </div>
            </div>
          ))}
        </section>
      )}
      {asks.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Questions · {length}", { length: asks.length })}</h2><span className="small">{t("They wait until you answer")}</span></div>
          {asks.map((a) => row(a.term, "var(--warn-dot)", `${a.name} ${askWhat(a)}`, a.what ? t("It waits for your answer in its chat") : t("Answer it on its screen with Trust and continue"), t("Answer"), () => go(a.route)))}
        </section>
      )}
      {conflicts.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Conflicts · {length}", { length: conflicts.length })}</h2><span className="small">{t("Two sessions want the same file")}</span></div>
          {conflicts.map((c) => row(c.key, "var(--warn-dot)", c.title, c.sub, t("Decide"), () => go({ page: "sessions", session: c.term })))}
        </section>
      )}
      {finished.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Finished · {length}", { length: finished.length })}</h2><span className="small">{t("Clears when Rinne quits")}</span></div>
          {finished.map((f, i) => row(String(i), "var(--ok)", f.title, f.sub, t("Open"), () => go(f.route)))}
        </section>
      )}
    </div>
  );
}

/** I2 · Approve outside writes, for one session. */
export function Approval({ session, onError }: { session: string; onError: (m: string) => void }) {
  const go = useNav();
  const items = usePending().filter((p) => p.session === session);
  const [skip, setSkip] = useState<Record<number, boolean>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const chosen = items.filter((p) => !skip[p.id]);
  const ids = items.map((p) => p.id).join(",");
  useEffect(() => { if (items.length) setDone(null); }, [ids]); // new calls arrived: show them

  async function decide(p: Pending, action: "allow" | "deny" | "edit", input?: unknown) {
    await invoke("gate_decide", { id: p.id, action, input, reason: action === "deny" ? reason : undefined });
  }
  async function approve() {
    try {
      for (const p of items) await decide(p, skip[p.id] ? "deny" : "allow");
      setDone(chosen.length ? (chosen.length > 1 ? t("Approved {length} calls", { length: chosen.length }) : t("Approved 1 call")) : t("Nothing was approved"));
    } catch (e) { onError(failed(t("send your decision"), e)); }
  }
  async function denyAll() {
    try { for (const p of items) await decide(p, "deny"); setDone(t("Denied")); } catch (e) { onError(failed(t("deny the calls"), e)); }
  }
  async function saveEdit(p: Pending) {
    try {
      const input = p.tool_name === "Bash" ? { ...p.tool_input, command: draft } : JSON.parse(draft);
      await decide(p, "edit", input);
      setEditing(null);
    } catch (e) { onError(e instanceof SyntaxError ? t("The edited call is not valid JSON.") : err(e)); }
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.metaKey && e.key === "Enter" && !typing && chosen.length && editing == null && !done) { e.preventDefault(); approve(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  if (done || !items.length) {
    return (
      <div className="main--centered"><div>
        <section className="empty">
          <div style={{ width: 64, height: 64, borderRadius: "50%", background: "var(--accent)", color: "var(--btn-fg)", display: "flex", alignItems: "center", justifyContent: "center" }}>{icons.check}</div>
          <h1 style={{ color: "var(--ink)" }}>{done ?? t("Nothing needs you")}</h1>
          <p>{done ? t("{who} carries on.", { who: who(session) }) : t("This session has no calls for you to approve.")}</p>
          <div className="row"><button className="btn btn--primary" onClick={() => go({ page: "sessions", session })}>{t("Open {who}", { who: who(session) })}</button><button className="btn btn--secondary" onClick={() => go({ page: "inbox" })}>{t("Back to Inbox")}</button></div>
        </section>
      </div></div>
    );
  }
  return (
    <div className="main--centered"><div>
      <header className="stack" style={{ gap: 16 }}>
        <a className="small" onClick={() => go({ page: "sessions", session })} style={{ textDecoration: "none" }}>{who(session)}</a>
        <div className="titles stack" style={{ gap: 8 }}>
          <h1>{items.length === 1 ? `${describe(items[0]).title}?` : t("{length} calls want to leave {who}’s own copy", { length: items.length, who: who(session) })}</h1>
          <p className="sub">{t("Runs as you, from {cwd}.", { cwd: items[0].cwd })}</p>
        </div>
      </header>
      <div className="grid2">
        {items.map((p) => {
          const d = describe(p);
          const off = !!skip[p.id];
          return (
            <article key={p.id} className="card card--pad" style={{ gap: 12, background: off ? "var(--surface-2)" : undefined, borderColor: off ? "var(--surface-4)" : undefined, opacity: off ? 0.45 : 1 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="chip chip--warn">{d.kind}</span>
                <span className="mono">{ago(p.since_ms)}</span>
                <button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} aria-pressed={off} onClick={() => setSkip({ ...skip, [p.id]: !off })}>{off ? t("Add back") : t("Skip")}</button>
              </div>
              <h2 style={{ letterSpacing: "-0.01em", wordBreak: "break-all" }}>{d.title}</h2>
              {editing === p.id ? (
                <>
                  <textarea className="textarea mono" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
                  <div className="row"><button className="btn btn--secondary btn--sm" onClick={() => saveEdit(p)}>{t("Send edited call")}</button><button className="btn btn--ghost btn--sm" onClick={() => setEditing(null)}>{t("Cancel")}</button></div>
                  <span className="small">{t("The agent is told to make exactly this call instead. That exact call then passes once.")}</span>
                </>
              ) : (
                <>
                  {p.tool_name === TABLE_WRITE ? <TableWrite session={p.session} input={p.tool_input} />
                    : FILE_TOOLS.includes(p.tool_name) ? <CallDiff session={p.session} tool={p.tool_name} input={p.tool_input} plain={<div className="trace" style={{ maxHeight: 260 }}>{d.body || t("(empty)")}</div>} />
                    : <div className="trace" style={{ maxHeight: 260 }}>{d.body || t("(empty)")}</div>}
                  <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => { setEditing(p.id); setDraft(p.tool_name === "Bash" ? String((p.tool_input as { command?: string }).command ?? "") : JSON.stringify(p.tool_input, null, 2)); }}>{t("Edit")}</button>
                </>
              )}
            </article>
          );
        })}
      </div>
      <div className="card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, padding: 16 }}>
        <button className="btn btn--primary" disabled={!chosen.length || editing != null} title={editing != null ? t("Send or cancel the edit first") : undefined} onClick={approve}>{t("Approve")}</button>
        <kbd>⌘↵</kbd>
        <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder={t("Reason to give the agent (optional)")} value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn btn--ghost" onClick={denyAll}>{t("Deny")}</button>
        <span className="small" style={{ width: "100%" }}>{chosen.length ? t("Waits in your Inbox until you decide. Only you can approve.") : t("Nothing selected to approve.")}</span>
      </div>
    </div></div>
  );
}
