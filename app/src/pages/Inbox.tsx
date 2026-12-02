import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { err, failed, who } from "../api";
import { icons } from "../shell/Shell";
import { Ask, askWhat, Route, useNav } from "../shell/nav";
import { listWorkspaces, WsInfo } from "./Sessions";
import { since } from "../status";
import { TABLE_WRITE, TableWrite, tableWriteSummary } from "./bots/TableWrite";
import { CallDiff, FILE_TOOLS } from "./project/Changes";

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
    case "Bash": return { kind: "Command", title: `Run ${i.command.length > 80 ? i.command.slice(0, 80) + "…" : i.command}`, body: i.description ? `${i.command}\n\n# the agent says: ${i.description}` : i.command };
    case "Write": return { kind: "New file", title: `Write ${i.file_path}`, body: String(i.content ?? "") };
    case "Edit": case "MultiEdit": return { kind: "Edit", title: `Edit ${i.file_path}`, body: i.old_string != null ? `- ${i.old_string}\n+ ${i.new_string}` : JSON.stringify(i, null, 2) };
    case "WebFetch": return { kind: "Web", title: `Fetch ${i.url}`, body: String(i.prompt ?? "") };
    case "WebSearch": return { kind: "Web", title: `Search the web`, body: String(i.query ?? "") };
    case TABLE_WRITE: return { kind: "Table", title: `Change table ${String(i.table ?? "")}: ${tableWriteSummary(p.tool_input)}`, body: "" };
    default: {
      const m = p.tool_name.match(/^mcp__([^_]+)__(.+)$/);
      return { kind: m ? m[1] : p.tool_name, title: m ? m[2].replace(/_/g, " ") : p.tool_name, body: JSON.stringify(p.tool_input, null, 2) };
    }
  }
}

const ago = (ms: number) => `waiting ${since(ms)}`;

/** I1 · Inbox */
export function Inbox({ asks, finished }: { asks: Ask[]; finished: { title: string; sub: string; route: Route }[] }) {
  const go = useNav();
  const items = usePending();
  const sessions = [...new Set(items.map((p) => p.session))];
  const [wss, setWss] = useState<WsInfo[]>([]);
  useEffect(() => { listWorkspaces().then(setWss).catch(() => {}); }, []);
  const conflicts = wss.flatMap((w) => [
    ...Object.entries(w.overlaps).map(([f, ss]) => ({ key: w.slug + f, title: `${ss.join(" and ")} both changed ${f}`, sub: `${w.slug} · whoever merges second may hit a conflict`, term: w.sessions.find((s) => s.name === ss[0])?.terminal })),
    ...(w.escalations as { sessions: string[] }[]).map((e, i) => ({ key: w.slug + "esc" + i, title: `${e.sessions.join(" and ")} have gone back and forth 5 times`, sub: `${w.slug} · they may need you to decide`, term: w.sessions.find((s) => s.name === e.sessions[0])?.terminal })),
  ]);
  const row = (key: string, dot: string, title: string, sub: string, cta: string, onClick: () => void) => (
    <a key={key} className="li" onClick={onClick} style={{ textDecoration: "none", color: "var(--ink)" }}>
      <span className="dot" style={{ background: dot }} />
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>{title}</span><span className="small">{sub}</span></span>
      <span style={{ fontWeight: 600, color: "var(--ink-2)" }}>{cta} ›</span>
    </a>
  );
  if (!items.length && !asks.length && !finished.length && !conflicts.length) {
    return (
      <div className="main">
        <header className="header"><div className="titles"><h1>Inbox</h1><p className="sub">Nothing needs you right now.</p></div></header>
        <div className="card empty"><h2 style={{ color: "var(--ink)" }}>You’re all caught up</h2><p>Approvals, conflicts and errors show up here.</p><a onClick={() => go({ page: "home" })}>Back to Home</a></div>
      </div>
    );
  }
  return (
    <div className="main">
      <header className="header"><div className="titles"><h1>Inbox</h1><p className="sub">{sessions.length + asks.length + conflicts.length} need you · {finished.length} finished</p></div></header>
      {items.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>Approvals · {items.length}</h2><span className="small">Nothing leaves your own copy until you approve</span></div>
          {sessions.map((s) => {
            const mine = items.filter((p) => p.session === s);
            const d = describe(mine[0]);
            return row(s, "var(--warn-dot)", mine.length > 1 ? `${d.title} and ${mine.length - 1} more` : d.title, `${who(s)} · ${ago(mine[0].since_ms)}`, "Review", () => go({ page: "inbox", approve: s } as Route));
          })}
        </section>
      )}
      {asks.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>Questions · {asks.length}</h2><span className="small">They wait until you answer</span></div>
          {asks.map((a) => row(a.term, "var(--warn-dot)", `${a.name} ${askWhat(a)}`, a.what ? "It waits for your answer in its chat" : "Answer it on its screen with Trust and continue", "Answer", () => go(a.route)))}
        </section>
      )}
      {conflicts.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>Conflicts · {conflicts.length}</h2><span className="small">Two sessions want the same file</span></div>
          {conflicts.map((c) => row(c.key, "var(--warn-dot)", c.title, c.sub, "Decide", () => go({ page: "sessions", session: c.term })))}
        </section>
      )}
      {finished.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>Finished · {finished.length}</h2><span className="small">Clears when Rinne quits</span></div>
          {finished.map((f, i) => row(String(i), "var(--ok)", f.title, f.sub, "Open", () => go(f.route)))}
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
      setDone(chosen.length ? `Approved ${chosen.length} call${chosen.length > 1 ? "s" : ""}` : "Nothing was approved");
    } catch (e) { onError(failed("send your decision", e)); }
  }
  async function denyAll() {
    try { for (const p of items) await decide(p, "deny"); setDone("Denied"); } catch (e) { onError(failed("deny the calls", e)); }
  }
  async function saveEdit(p: Pending) {
    try {
      const input = p.tool_name === "Bash" ? { ...p.tool_input, command: draft } : JSON.parse(draft);
      await decide(p, "edit", input);
      setEditing(null);
    } catch (e) { onError(e instanceof SyntaxError ? "The edited call is not valid JSON." : err(e)); }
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
          <h1 style={{ color: "var(--ink)" }}>{done ?? "Nothing needs you"}</h1>
          <p>{done ? `${who(session)} carries on.` : "This session has no calls for you to approve."}</p>
          <div className="row"><button className="btn btn--primary" onClick={() => go({ page: "sessions", session })}>Open {who(session)}</button><button className="btn btn--secondary" onClick={() => go({ page: "inbox" })}>Back to Inbox</button></div>
        </section>
      </div></div>
    );
  }
  return (
    <div className="main--centered"><div>
      <header className="stack" style={{ gap: 16 }}>
        <a className="small" onClick={() => go({ page: "sessions", session })} style={{ textDecoration: "none" }}>{who(session)}</a>
        <div className="titles stack" style={{ gap: 8 }}>
          <h1>{items.length === 1 ? `${describe(items[0]).title}?` : `${items.length} calls want to leave ${who(session)}’s own copy`}</h1>
          <p className="sub">Runs as you, from {items[0].cwd}.</p>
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
                <button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} aria-pressed={off} onClick={() => setSkip({ ...skip, [p.id]: !off })}>{off ? "Add back" : "Skip"}</button>
              </div>
              <h2 style={{ letterSpacing: "-0.01em", wordBreak: "break-all" }}>{d.title}</h2>
              {editing === p.id ? (
                <>
                  <textarea className="textarea mono" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
                  <div className="row"><button className="btn btn--secondary btn--sm" onClick={() => saveEdit(p)}>Send edited call</button><button className="btn btn--ghost btn--sm" onClick={() => setEditing(null)}>Cancel</button></div>
                  <span className="small">The agent is told to make exactly this call instead. That exact call then passes once.</span>
                </>
              ) : (
                <>
                  {p.tool_name === TABLE_WRITE ? <TableWrite session={p.session} input={p.tool_input} />
                    : FILE_TOOLS.includes(p.tool_name) ? <CallDiff session={p.session} tool={p.tool_name} input={p.tool_input} plain={<div className="trace" style={{ maxHeight: 260 }}>{d.body || "(empty)"}</div>} />
                    : <div className="trace" style={{ maxHeight: 260 }}>{d.body || "(empty)"}</div>}
                  <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => { setEditing(p.id); setDraft(p.tool_name === "Bash" ? String((p.tool_input as { command?: string }).command ?? "") : JSON.stringify(p.tool_input, null, 2)); }}>Edit</button>
                </>
              )}
            </article>
          );
        })}
      </div>
      <div className="card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, padding: 16 }}>
        <button className="btn btn--primary" disabled={!chosen.length || editing != null} title={editing != null ? "Send or cancel the edit first" : undefined} onClick={approve}>Approve</button>
        <kbd>⌘↵</kbd>
        <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder="Reason to give the agent (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn btn--ghost" onClick={denyAll}>Deny</button>
        <span className="small" style={{ width: "100%" }}>{chosen.length ? "Waits in your Inbox until you decide. Only you can approve." : "Nothing selected to approve."}</span>
      </div>
    </div></div>
  );
}
