import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import SessionView from "./SessionView";
import { describe, Pending, usePending } from "./Inbox";
import { ChooseButton } from "../pick";

export type Bot = { slug: string; name: string; role: string; colour: string; repo: string; model: string; tools: string[]; job: string; effort: string; pinned: boolean };
export type BotInfo = Bot & { memory: string; workspace: string | null; terminal: string | null; state: string | null; activity: string | null };

export const listBots = () => invoke<BotInfo[]>("bot_list");
const COLOURS: Record<string, [string, string]> = {
  gold: ["var(--amber-2)", "var(--amber-6)"], blue: ["var(--blue-2)", "var(--blue)"], green: ["var(--green-2)", "var(--green-7)"],
  violet: ["var(--purple-2)", "var(--purple-5)"], grey: ["var(--surface-3)", "var(--ink-2)"], red: ["var(--red-1)", "var(--red-4)"],
};
const initials = (s: string) => s.split(/\s+/).map((w) => w[0]?.toUpperCase()).join("").slice(0, 2);
export function Avatar({ b, size = 32 }: { b: Bot; size?: number }) {
  const [bg, fg] = COLOURS[b.colour] ?? COLOURS.grey;
  return <span aria-hidden="true" style={{ flex: "none", width: size, height: size, borderRadius: "50%", background: bg, color: fg, fontWeight: 700, fontSize: size / 2.6, display: "flex", alignItems: "center", justifyContent: "center" }}>{initials(b.name)}</span>;
}

export const botState = (b: BotInfo, waiting: boolean): "running" | "waiting" | "done" | "stopped" | "idle" =>
  waiting ? "waiting" : b.state === "live" ? (b.activity === "done" ? "done" : "running") : b.state === "finished" ? "done" : b.state === "lost" ? "stopped" : "idle";

const chip = { running: <span className="chip chip--neutral"><span className="dot live-dot" style={{ background: "var(--accent)" }} />Running</span>, waiting: <span className="chip chip--warn">Waiting for you</span>, done: <span className="chip chip--ok">Done</span>, stopped: <span className="chip chip--danger">Stopped</span>, idle: <span className="chip chip--neutral">Idle</span> };

/** B1–B7 · Bots */
export function Bots({ bot, onError, onChanged }: { bot?: string; onError: (m: string) => void; onChanged: () => void }) {
  const go = useNav();
  const pending = usePending();
  const [list, setList] = useState<BotInfo[] | null>(null);
  const [q, setQ] = useState("");
  const [onlyWaiting, setOnlyWaiting] = useState(false);
  const [view, setView] = useState<"chat" | "settings">("chat");
  const refresh = () => listBots().then(setList).catch((e) => onError(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, []);
  useEffect(() => setView("chat"), [bot]);

  const waitingFor = (b: BotInfo) => pending.filter((p) => !!b.terminal && p.session === b.terminal);
  if (list && list.length === 0) {
    return (
      <div className="main--centered"><div><section className="card empty" style={{ padding: 64 }}>
        <h1 style={{ color: "var(--ink)" }}>No bots yet</h1>
        <p>A bot does one repeat job in its own copy of your repo, and asks before anything leaves it.</p>
        <button className="btn btn--primary" onClick={() => go({ page: "newbot" })}>Create your first bot</button>
      </section></div></div>
    );
  }
  const shown = (list ?? []).filter((b) => b.name.toLowerCase().includes(q.toLowerCase()) && (!onlyWaiting || waitingFor(b).length));
  const sel = (list ?? []).find((b) => b.slug === bot) ?? (list ?? [])[0];
  const nWaiting = (list ?? []).filter((b) => waitingFor(b).length).length;

  async function call(cmd: string) {
    try { const t = await invoke<string | null>(cmd, { slug: sel!.slug }); await refresh(); onChanged(); return t; } catch (e) { onError(String(e)); }
  }
  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <aside style={{ width: 300, flex: "none", borderRight: "1px solid var(--line)", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--surface-2)" }}>
        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="row"><input className="input" style={{ flex: 1 }} type="search" placeholder="Search bots" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn--icon" aria-label="New bot" onClick={() => go({ page: "newbot" })}>{icons.plus}</button></div>
          <div className="seg" role="tablist">
            <button role="tab" aria-selected={!onlyWaiting} onClick={() => setOnlyWaiting(false)}>All</button>
            <button role="tab" aria-selected={onlyWaiting} onClick={() => setOnlyWaiting(true)}>Waiting {nWaiting}</button>
          </div>
        </div>
        <div style={{ overflow: "auto", flex: 1 }}>
          {onlyWaiting && !shown.length && <p className="small" style={{ padding: 16 }}>Nothing is waiting for you.</p>}
          {shown.map((b) => {
            const st = botState(b, waitingFor(b).length > 0);
            return (
              <button key={b.slug} onClick={() => go({ page: "bots", bot: b.slug })} style={{ display: "flex", gap: 12, width: "100%", padding: "12px 16px", border: 0, borderTop: "1px solid var(--line)", textAlign: "left", cursor: "pointer", background: b.slug === sel?.slug ? "var(--surface)" : "transparent", color: "var(--ink)" }}>
                <Avatar b={b} />
                <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="row" style={{ gap: 8 }}><b style={{ fontWeight: 600 }}>{b.name}</b><span className="small" style={{ marginLeft: "auto" }}>{st === "idle" ? "" : st}</span></span>
                  <span className="small" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: st === "waiting" ? "var(--warn)" : undefined }}>{st === "waiting" ? describe(waitingFor(b)[0]).title : b.role || b.job}</span>
                </span>
              </button>
            );
          })}
        </div>
      </aside>
      {sel && (view === "settings"
        ? <BotSettings b={sel} onError={onError} onDone={() => { setView("chat"); refresh(); onChanged(); }} onDelete={async () => { await call("bot_delete"); go({ page: "bots" }); }} />
        : (
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
            <header className="row" style={{ padding: "16px 24px", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
              <Avatar b={sel} size={40} />
              <div style={{ display: "flex", flexDirection: "column" }}><b style={{ fontSize: 16 }}>{sel.name}</b><span className="small">{sel.role}</span></div>
              {chip[botState(sel, waitingFor(sel).length > 0)]}
              <span style={{ marginLeft: "auto" }} />
              <span className="chip chip--neutral">Claude Code · {sel.model || "default"}</span>
              <button className="btn btn--ghost btn--sm" aria-pressed={sel.pinned} style={{ color: sel.pinned ? "var(--warn)" : undefined }} onClick={() => invoke("bot_save", { bot: { ...sel, pinned: !sel.pinned }, memory: null, create: false }).then(refresh).catch((e) => onError(String(e)))}>{sel.pinned ? "Unpin" : "Pin"}</button>
              {sel.state === "live" && sel.activity !== "done" && <button className="btn btn--ghost btn--sm" onClick={() => call("bot_pause")}>Pause</button>}
              {sel.state === "live" && sel.activity === "done" && <button className="btn btn--ghost btn--sm" onClick={() => call("bot_resume")}>Resume</button>}
              {sel.state === "live"
                ? <button className="btn btn--secondary btn--sm" onClick={() => call("bot_stop")}>Stop</button>
                : <button className="btn btn--primary btn--sm" onClick={() => call("bot_start")}>{sel.state ? "Restart" : "Start"}</button>}
              {sel.workspace && <button className="btn btn--ghost btn--sm" onClick={() => go({ page: "sessions", session: sel.terminal ?? undefined })}>Open session</button>}
              <button className="btn--icon" aria-label="Bot settings" onClick={() => setView("settings")}>⚙</button>
            </header>
            {waitingFor(sel).map((p) => <ApprovalCard key={p.id} p={p} onError={onError} />)}
            <div style={{ flex: 1, minHeight: 0, display: "flex", background: sel.state === "live" ? "#000" : "var(--canvas)" }}>
              {sel.state === "live" && sel.terminal
                ? <SessionView key={sel.terminal} id={sel.terminal} onError={onError} />
                : <div className="empty" style={{ flex: 1 }}><h2 style={{ color: "var(--ink)" }}>{sel.state ? "This run has ended" : "Not started yet"}</h2><p style={{ maxWidth: 520 }}>{sel.job}</p></div>}
            </div>
          </div>
        ))}
    </div>
  );
}

function ApprovalCard({ p, onError }: { p: Pending; onError: (m: string) => void }) {
  const go = useNav();
  const d = describe(p);
  const decide = (action: "allow" | "deny") => invoke("gate_decide", { id: p.id, action }).catch((e) => onError(String(e)));
  return (
    <div className="card card--pad card--attn" style={{ margin: "12px 24px 0", gap: 8 }}>
      <span className="eyebrow">Waiting for you</span>
      <b>{d.title}</b>
      <div className="trace" style={{ maxHeight: 120 }}>{d.body}</div>
      <div className="row"><button className="btn btn--primary btn--sm" onClick={() => decide("allow")}>Approve</button><button className="btn btn--secondary btn--sm" onClick={() => go({ page: "inbox", approve: p.session })}>Edit</button><button className="btn btn--ghost btn--sm" onClick={() => decide("deny")}>Deny</button></div>
    </div>
  );
}

function BotForm({ b, set, memory, setMemory }: { b: Bot; set: (b: Bot) => void; memory: string; setMemory: (m: string) => void }) {
  const tool = (t: string) => (e: { target: { checked: boolean } }) => set({ ...b, tools: e.target.checked ? [...b.tools, t] : b.tools.filter((x) => x !== t) });
  return (
    <>
      <label className="field">Name<input className="input" value={b.name} onChange={(e) => set({ ...b, name: e.target.value })} placeholder="e.g. Triage bot" /></label>
      <label className="field">Role<input className="input" value={b.role} onChange={(e) => set({ ...b, role: e.target.value })} placeholder="e.g. Sorts new issues" /></label>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="field"><legend style={{ marginBottom: 8 }}>Colour</legend>
        <div className="row">{Object.entries(COLOURS).map(([k, [bg]]) => <label key={k} title={k} style={{ cursor: "pointer" }}><input type="radio" name="colour" checked={b.colour === k} onChange={() => set({ ...b, colour: k })} style={{ position: "absolute", opacity: 0 }} /><span style={{ display: "block", width: 28, height: 28, borderRadius: "50%", background: bg, boxShadow: b.colour === k ? "0 0 0 2px var(--ink)" : "0 0 0 1px var(--line)" }} /></label>)}</div>
      </fieldset>
      <label className="field">Repo<div className="row" style={{ gap: 8 }}><input className="input mono" style={{ flex: 1 }} value={b.repo} onChange={(e) => set({ ...b, repo: e.target.value })} placeholder="/path/to/repo" /><ChooseButton kind="folder" title="Choose the bot's repository" onPick={(p) => set({ ...b, repo: p })} /></div><span className="small" style={{ fontWeight: 400 }}>It works in its own copy of this repo.</span></label>
      <label className="field">What should it do?<textarea className="textarea" rows={4} value={b.job} onChange={(e) => set({ ...b, job: e.target.value })} placeholder="e.g. When I ask, read new issues and suggest labels and a priority." /><span className="small" style={{ fontWeight: 400 }}>Brief it like a teammate. Saved as bot.md. Changes apply from the next run.</span></label>
      <div className="grid2">
        <label className="field">Agent CLI<select className="input" defaultValue="claude"><option value="claude">Claude Code</option><option disabled>Codex · planned</option></select></label>
        <label className="field">Model<select className="input" value={b.model} onChange={(e) => set({ ...b, model: e.target.value })}><option value="opus">Claude Opus 5.5 · most capable</option><option value="sonnet">Claude Sonnet 5.5 · balanced</option><option value="haiku">Claude Haiku 5.5 · fastest</option><option value="">Your Claude Code default</option></select></label>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="field"><legend style={{ marginBottom: 8 }}>Effort</legend>
        <div className="seg" role="radiogroup">{[["low", "Low"], ["medium", "Medium"], ["high", "High"], ["max", "Max"]].map(([k, l]) => <button key={k} type="button" role="radio" aria-selected={b.effort === k} aria-checked={b.effort === k} onClick={() => set({ ...b, effort: k })}>{l}</button>)}</div>
        <span className="small" style={{ fontWeight: 400 }}>{({ low: "Quick replies. Good for sorting.", medium: "A good default for most bots.", high: "Thinks longer. For drafts and reviews.", max: "Slowest. For hard, rare jobs." } as Record<string, string>)[b.effort] ?? "Your Claude Code default."}</span>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="field stack"><legend style={{ marginBottom: 8 }}>It can use</legend>
        <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked disabled />Its own copy: read, edit</label>
        <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={b.tools.includes("shell")} onChange={tool("shell")} />Shell · run commands (outside the read-only list they wait for you)</label>
        <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={b.tools.includes("web")} onChange={tool("web")} />Web · fetch pages (each fetch waits for you)</label>
      </fieldset>
      <label className="field">Memory (optional)<textarea className="textarea" rows={3} value={memory} onChange={(e) => setMemory(e.target.value)} placeholder="e.g. Labels we use: bug, feature, docs. P0 means data loss for everyone." /><span className="small" style={{ fontWeight: 400 }}>Notes kept between runs in memory.md. You and the bot can edit them.</span></label>
      <p className="small">Ask me first: anything that leaves its copy — a push, a comment, a pull request — waits for your OK. This can’t be turned off.</p>
    </>
  );
}

function BotSettings({ b, onError, onDone, onDelete }: { b: BotInfo; onError: (m: string) => void; onDone: () => void; onDelete: () => void }) {
  const [f, setF] = useState<Bot>(b);
  const [memory, setMemory] = useState(b.memory);
  const [sure, setSure] = useState(false);
  async function save() { try { await invoke("bot_save", { bot: f, memory: memory === b.memory ? null : memory, create: false }); onDone(); } catch (e) { onError(String(e)); } }
  return (
    <div className="scroll" style={{ flex: 1 }}><div className="main--centered"><div>
      <header className="row"><Avatar b={f} size={48} /><div className="stack" style={{ gap: 4 }}><h1>{f.name || "Bot"}</h1><span className="mono">~/Rinne/bots/{b.slug}</span></div></header>
      <section className="card card--pad"><BotForm b={f} set={setF} memory={memory} setMemory={setMemory} />
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost" onClick={onDone}>Cancel</button><button className="btn btn--primary" onClick={save}>Save</button></div>
      </section>
      <section className="card card--pad card--bad">
        <h2>Danger zone</h2><p className="small">Stopping keeps its copy and memory. Deleting removes both, with any work not merged.</p>
        {sure ? <div className="row"><button className="btn btn--secondary" style={{ color: "var(--danger)" }} onClick={onDelete}>Delete {b.name} and its copy</button><button className="btn btn--ghost" onClick={() => setSure(false)}>Keep it</button></div>
          : <button className="btn btn--secondary" style={{ alignSelf: "flex-start" }} onClick={() => setSure(true)}>Delete bot</button>}
      </section>
    </div></div></div>
  );
}

/** B8 · Create a bot */
export function NewBot({ onError, onChanged }: { onError: (m: string) => void; onChanged: () => void }) {
  const go = useNav();
  const [f, setF] = useState<Bot>({ slug: "", name: "", role: "", colour: "gold", repo: "", model: "sonnet", tools: [], job: "", effort: "medium", pinned: false });
  const [memory, setMemory] = useState("");
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const slug = await invoke<string>("bot_save", { bot: f, memory, create: true });
      await invoke("bot_start", { slug });
      onChanged();
      go({ page: "bots", bot: slug });
    } catch (e) { onError(String(e)); } finally { setBusy(false); }
  }
  return (
    <div className="main--centered" onKeyDown={(e) => { if (e.metaKey && e.key === "Enter") create(); }}><div>
      <header className="row"><h1>New bot</h1><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "bots" })} aria-label="Close">✕</button></header>
      <section className="card card--pad"><BotForm b={f} set={setF} memory={memory} setMemory={setMemory} /></section>
      <div className="row"><span className="mono">Saves to ~/Rinne/bots/{f.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "<name>"}/</span>
        <span style={{ marginLeft: "auto" }} /><button className="btn btn--ghost" onClick={() => go({ page: "bots" })}>Cancel</button>
        <button className="btn btn--primary" disabled={busy} onClick={create}>Create and start <kbd style={{ border: 0 }}>⌘↵</kbd></button></div>
    </div></div>
  );
}
