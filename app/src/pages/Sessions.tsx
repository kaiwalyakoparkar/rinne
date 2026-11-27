import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SessionView from "./SessionView";
import { useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { usePending } from "./Inbox";
import { SaveWorkflow } from "./SaveWorkflow";
import { pick } from "../pick";

export type SessInfo = { name: string; task: string; status: string; created_ms: number; terminal: string; state: string | null; activity: string | null; changes: string[]; ahead: number; copy: string; track: string };
export type WsInfo = { slug: string; repo: string; base: string; sessions: SessInfo[]; overlaps: Record<string, string[]>; escalations: unknown[] };

export const listWorkspaces = () => invoke<WsInfo[]>("workspace_list");

const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
const initials = (s: string) => s.split(/[-_ ]/).map((w) => w[0]?.toUpperCase()).join("").slice(0, 2);

export function stateChip(s: SessInfo, waiting: boolean) {
  if (s.status === "merged") return <span className="chip chip--ok">In {""}main</span>;
  if (waiting) return <span className="chip chip--warn">Needs you</span>;
  if (!s.state || s.state === "lost") return <span className="chip chip--danger">Stopped</span>;
  if (s.state === "finished") return <span className="chip chip--ok">Done</span>;
  return s.activity === "working" ? <span className="chip chip--neutral">Working</span> : <span className="chip chip--neutral">Waiting</span>;
}

/** S1–S4 · Sessions: one screen, four tabs. */
export default function Sessions({ open, onError }: { open?: string; onError: (m: string) => void }) {
  const go = useNav();
  const pending = usePending();
  const [list, setList] = useState<WsInfo[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<"overview" | "open" | "files" | "git">(open ? "open" : "overview");
  const [panes, setPanes] = useState<string[]>(open?.includes("--") ? [open] : []);
  const [adding, setAdding] = useState("");
  const [dialog, setDialog] = useState(false);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [merging, setMerging] = useState<string | null>(null);
  const [newTrack, setNewTrack] = useState("");
  const [msg, setMsg] = useState<Record<string, string>>({});

  const refresh = () => listWorkspaces().then((l) => { setList(l); setSel((cur) => (cur && l.some((w) => w.slug === cur) ? cur : null) ?? (l.length ? (open ? l.find((w) => w.sessions.some((s) => s.terminal === open))?.slug ?? l[0].slug : l[0].slug) : null)); }).catch((e) => onError(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, []);
  useEffect(() => { if (open) setTab("open"); }, [open]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.metaKey && e.key.toLowerCase() === "n" && sel && !document.querySelector("[role=dialog]")) { e.preventDefault(); setDialog(true); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [sel]);

  useEffect(() => {
    if (!open || !list) return;
    const hit = list.flatMap((w) => w.sessions.map((s) => [w, s] as const)).find(([, s]) => s.terminal === open || s.name === open);
    if (hit) { setSel(hit[0].slug); setPanes((p) => (p.includes(hit[1].terminal) ? p : [hit[1].terminal, ...p.filter((x) => x !== open)].slice(0, 6))); }
  }, [open, list === null]);
  const ws = list?.find((w) => w.slug === sel);
  const waitingOn = new Set(pending.map((p) => p.session));
  const isWaiting = (s: SessInfo) => waitingOn.has(s.terminal);
  const active = ws?.sessions.filter((s) => s.status === "active") ?? [];

  const [notGit, setNotGit] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  async function detach() {
    try { await invoke("workspace_detach", { slug: ws!.slug }); setRemoving(false); setSel(null); setPanes([]); refresh(); } catch (e) { setRemoving(false); onError(String(e)); }
  }
  async function addRepo(path = adding) {
    setNotGit(null);
    try { const slug = await invoke<string>("workspace_add", { repo: path }); setAdding(""); setSel(slug); refresh(); }
    catch (e) { const m = String(e); if (m.includes("not a git repository")) setNotGit(path); else onError(m); }
  }
  async function setUpGit() {
    try { const slug = await invoke<string>("workspace_init", { path: notGit }); setNotGit(null); setAdding(""); setSel(slug); refresh(); } catch (e) { onError(String(e)); }
  }
  async function chooseRepo() {
    const p = await pick("folder", "Choose a git repository").catch(() => null);
    if (p) addRepo(p);
  }
  async function act(cmd: "session_merge" | "session_update", s: SessInfo) {
    try { setNote(await invoke<string>(cmd, { slug: ws!.slug, name: s.name })); refresh(); } catch (e) { onError(String(e)); }
  }
  async function discard(s: SessInfo) {
    setConfirming(null);
    try { await invoke("session_discard", { slug: ws!.slug, name: s.name }); setPanes((p) => p.filter((x) => x !== s.terminal)); refresh(); } catch (e) { onError(String(e)); }
  }
  const openPane = (term: string) => { setPanes((p) => (p.includes(term) ? p : [term, ...p].slice(0, 6))); setTab("open"); };

  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <aside style={{ width: 280, flex: "none", borderRight: "1px solid var(--line)", padding: 16, display: "flex", flexDirection: "column", gap: 12, overflow: "auto", background: "var(--surface-2)" }}>
        <span className="eyebrow">Projects</span>
        {(list ?? []).map((w) => {
          const live = w.sessions.filter((s) => s.status === "active").length;
          const needs = w.sessions.some(isWaiting);
          return (
            <button key={w.slug} onClick={() => setSel(w.slug)} style={{ display: "flex", alignItems: "center", gap: 12, padding: 8, borderRadius: 10, border: 0, cursor: "pointer", textAlign: "left", background: w.slug === sel ? "var(--surface)" : "transparent", boxShadow: w.slug === sel ? "var(--elev), 0 0 0 1px var(--line)" : "none", color: "var(--ink)" }}>
              <span style={{ width: 32, height: 32, borderRadius: 10, background: "var(--blue-2)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 600, fontSize: 12, color: "var(--blue)" }}>{initials(w.slug)}</span>
              <span style={{ flex: 1, minWidth: 0 }}><b style={{ fontWeight: 600 }}>{w.slug}</b><br /><span className="small">{live} session{live === 1 ? "" : "s"}</span></span>
              {live > 0 && <span className={`chip ${needs ? "chip--warn" : "chip--neutral"}`}>{live}</span>}
            </button>
          );
        })}
        <label className="field" style={{ marginTop: 8 }}>Add a repo
          <input className="input mono" placeholder="/path/to/repo" value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => e.key === "Enter" && adding.trim() && addRepo()} />
        </label>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn--primary btn--sm" style={{ flex: 1 }} onClick={chooseRepo}>Choose folder…</button>
          <button className="btn btn--secondary btn--sm" disabled={!adding.trim()} onClick={() => addRepo()}>Add</button>
        </div>
        <span className="small">Pick your project’s folder, or type its path. ~ works.</span>
        {notGit && (
          <div className="card card--pad card--attn" style={{ padding: 12, gap: 8 }}>
            <b style={{ fontSize: 13 }}>That folder isn’t a git repository</b>
            <span className="small" style={{ wordBreak: "break-all" }}>{notGit}</span>
            <span className="small">Sessions need git to give each agent its own copy. Set it up here? This runs git init and saves what’s in the folder as a first commit. Nothing is uploaded.</span>
            <div className="row" style={{ gap: 8 }}><button className="btn btn--primary btn--sm" onClick={setUpGit}>Set up git here</button><button className="btn btn--ghost btn--sm" onClick={() => setNotGit(null)}>Cancel</button></div>
          </div>
        )}
      </aside>

      {!ws ? (
        <div className="main" style={{ flex: 1 }}>
          <div className="card empty"><h2 style={{ color: "var(--ink)" }}>{list ? "Add a repo to start" : "Loading…"}</h2><p>Each session works in its own copy of the repo, on its own branch. You merge it back when it’s ready.</p></div>
        </div>
      ) : (
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <header style={{ padding: "24px 32px 0", display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="row">
              <span style={{ width: 40, height: 40, borderRadius: 12, background: "var(--blue-2)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 600, color: "var(--blue)" }}>{initials(ws.slug)}</span>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><h1 style={{ fontSize: 24 }}>{ws.slug}</h1><span className="mono">{ws.repo} · {ws.base}</span></div>
              <button className={`btn ${tab === "git" ? "btn--secondary" : "btn--primary"}`} style={{ marginLeft: "auto" }} onClick={() => setDialog(true)}>{icons.plus}New session <kbd style={{ border: 0 }}>⌘N</kbd></button>
              <button className="btn btn--ghost btn--sm" onClick={() => setRemoving(true)}>Remove from Rinne</button>
            </div>
            <div role="tablist" className="row" style={{ gap: 24, borderBottom: "1px solid var(--line)" }}>
              {([["overview", "Overview"], ["open", "Open sessions"], ["files", "Files"], ["git", "Git"]] as const).map(([k, l]) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} style={{ border: 0, background: "transparent", padding: "8px 0", cursor: "pointer", fontWeight: 600, color: tab === k ? "var(--ink)" : "var(--ink-3)", borderBottom: `2px solid ${tab === k ? "var(--ink)" : "transparent"}`, marginBottom: -1 }}>{l}</button>
              ))}
            </div>
            {removing && (
              <div role="alert" className="card card--pad card--attn" style={{ gap: 8 }}>
                <b>Remove {ws.slug} from Rinne?</b>
                <span className="small">Your repo at <span className="mono">{ws.repo}</span>, its files and its branches stay exactly as they are. Rinne forgets it and deletes only its own copies of finished sessions. You can add it again any time.</span>
                <div className="row"><button className="btn btn--secondary btn--sm" onClick={detach}>Remove from Rinne</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>Keep it</button></div>
              </div>
            )}
            {note && <div className="card" style={{ padding: "8px 16px", fontSize: 13 }}>{note}</div>}
          </header>

          {tab === "overview" && (
            <div className="main">
              <span className="eyebrow">Tracks</span>
              {ws.sessions.length === 0 && <section className="card card--list"><div className="li small">No sessions yet</div></section>}
              {[...new Set(ws.sessions.map((s) => s.track))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((track) => (
              <section key={track || "-"} className="card card--list">
                <div className="li"><h2>{track ? <span className="mono" style={{ fontSize: 14, color: "var(--ink)" }}>{track}</span> : "Other sessions"}</h2><span className="small">{track ? "Sessions working in this part of the repo" : "Sessions not in a track"}</span>
                  <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={() => { setNewTrack(track); setDialog(true); }}>+ Session</button></div>
                {ws.sessions.filter((s) => s.track === track).map((s) => (
                  <a key={s.name} className="li" onClick={() => openPane(s.terminal)} style={{ textDecoration: "none", color: "var(--ink)" }}>
                    <span className="mono" style={{ color: "var(--ink)", fontSize: 13, minWidth: 140 }}>{s.name}</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.task || "—"}</span>
                    <span className="small">{ago(s.created_ms)} · {s.changes.length} file{s.changes.length === 1 ? "" : "s"}</span>
                    <span className="small">Claude Code</span>
                    {stateChip(s, isWaiting(s))}
                  </a>
                ))}
              </section>
              ))}
            </div>
          )}

          {tab === "open" && (
            <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 12, padding: 16 }}>
              {Object.keys(ws.overlaps).length > 0 && (
                <div className="card card--attn" style={{ padding: "8px 16px", fontSize: 13 }}><b>Changed elsewhere</b> {Object.entries(ws.overlaps).map(([f, ss]) => <span key={f} className="mono" style={{ marginLeft: 12 }}>{f} · {ss.join(", ")}</span>)}</div>
              )}
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                {active.map((s) => <button key={s.name} className={`btn btn--sm ${panes.includes(s.terminal) ? "btn--secondary" : "btn--ghost"}`} onClick={() => setPanes((p) => (p.includes(s.terminal) ? p.filter((x) => x !== s.terminal) : [...p, s.terminal].slice(-6)))}>{s.name}</button>)}
              </div>
              <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, panes.length))}, minmax(0, 1fr))`, gridAutoRows: "minmax(320px, 1fr)", gap: 12, overflow: "auto" }}>
                {panes.length === 0 && <div className="card empty">Pick a session above to open it.</div>}
                {panes.map((term) => {
                  const s = ws.sessions.find((x) => x.terminal === term);
                  return (
                    <div key={term} className="card" style={{ display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                      <div className="row" style={{ padding: "8px 12px", borderBottom: "1px solid var(--line)" }}>
                        <b className="mono" style={{ color: "var(--ink)", fontSize: 13, whiteSpace: "nowrap" }}>{s?.name ?? term}</b>{s && stateChip(s, isWaiting(s))}
                        {s && <button className="btn btn--ghost btn--sm" onClick={() => setSaving(s.name)}>Save as workflow</button>}
                        {s && s.state === "live" && <button className="btn btn--ghost btn--sm" title="Open this session in its own window, to move it to another monitor" onClick={() => invoke("session_window", { id: term, title: `${s.name} · ${ws.slug}` }).catch((e) => onError(String(e)))}>Open in window</button>}
                        <span className="mono" title={s?.copy} style={{ marginLeft: "auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 240 }}>Claude Code · {s?.copy}</span>
                      </div>
                      {s && isWaiting(s) && (
                        <div role="alert" className="row" style={{ padding: "8px 12px", background: "var(--warn-bg)", color: "var(--warn)", fontSize: 13 }}>
                          <b>Needs you.</b> A call is waiting for your approval.
                          <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "inbox", approve: s.terminal })}>Review</button>
                        </div>
                      )}
                      {s && s.state === "live"
                        ? <div style={{ flex: 1, minHeight: 240, display: "flex", background: "#000" }}><SessionView id={term} onError={onError} /></div>
                        : <div className="empty" style={{ flex: 1 }}><h2 style={{ color: "var(--ink)" }}>{s?.state === "finished" ? "This session ended" : "This session stopped"}</h2><p>Its own copy and branch are kept.</p>
                            {s && s.status === "active" && <button className="btn btn--primary" onClick={() => invoke<string>("session_resume", { slug: ws.slug, name: s.name }).then(refresh).catch((e) => onError(String(e)))}>Resume</button>}</div>}
                      {s && s.state === "live" && (
                        <form className="row" style={{ padding: 8, borderTop: "1px solid var(--line)" }} onSubmit={async (e) => { e.preventDefault(); const t = (msg[s.name] ?? "").trim(); if (!t) return;
                          const m = t.match(/^@([a-z0-9-]+)\s+(.*)$/s);
                          try { if (m) await invoke("session_message", { slug: ws.slug, to: m[1], text: `From ${s.name} (sent by you): ${m[2]}` }); else await invoke("session_write", { id: term, data: t + "\r" }); setMsg({ ...msg, [s.name]: "" }); } catch (err) { onError(String(err)); } }}>
                          <input className="input" style={{ flex: 1 }} aria-label={`Message ${s.name}`} placeholder={`Message ${s.name} or @mention a session`} value={msg[s.name] ?? ""} onChange={(e) => setMsg({ ...msg, [s.name]: e.target.value })} />
                          <button className="btn btn--secondary btn--sm">Send</button>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "files" && (
            <div className="main">
              {Object.entries(ws.overlaps).map(([f, ss]) => (
                <div key={f} role="alert" className="card card--pad card--attn" style={{ gap: 8 }}>
                  <b><span className="mono" style={{ color: "var(--ink)", fontSize: 13 }}>{f}</span> is changed by {ss.join(" and ")}.</b>
                  <span className="small">Whoever merges second is replayed on {ws.base} first, and may hit a conflict.</span>
                  {note === `sent:${f}` ? <span className="small" style={{ color: "var(--ok)" }}>Sent to both sessions.</span> :
                    <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={async () => { try { for (const s of ss) await invoke("session_message", { slug: ws.slug, to: s, text: `${ss.filter((x) => x !== s).join(" and ")} also changed ${f}. Agree with them (message_session) who edits it, before you change it further.` }); setNote(`sent:${f}`); } catch (e) { onError(String(e)); } }}>Ask them to coordinate</button>}
                </div>
              ))}
              <section className="card card--list">
                <div className="li"><h2>Changed files</h2><span className="small">From each own copy, compared with {ws.base}</span></div>
                {active.flatMap((s) => s.changes.map((f) => [f, s.name] as const)).sort().map(([f, n]) => (
                  <div key={f + n} className="li"><span className="mono" style={{ color: "var(--ink)", fontSize: 13, flex: 1 }}>{f}</span><span className={`chip ${ws.overlaps[f] ? "chip--warn" : "chip--neutral"}`}>{ws.overlaps[f] ? `${ws.overlaps[f].length} sessions` : "taken"}</span><span className="small">Changed by {n}</span></div>
                ))}
                {!active.some((s) => s.changes.length) && <div className="li small">No session has changed a file yet.</div>}
              </section>
            </div>
          )}

          {tab === "git" && (
            <div className="main">
              <section className="card card--list">
                <div className="li" style={{ flexDirection: "column", alignItems: "flex-start", padding: 16, gap: 4 }}><h2>Session branches</h2><span className="small">Each session works on its own branch. Merging replays it on top of {ws.base}.</span></div>
                <table className="t">
                  <thead><tr><th>Session</th><th>Branch</th><th className="num">Ahead</th><th className="num">Files</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {ws.sessions.map((s) => {
                      const overl = Object.entries(ws.overlaps).filter(([, v]) => v.includes(s.name)).flatMap(([, v]) => v.filter((x) => x !== s.name));
                      const ready = s.status === "active" && (s.ahead > 0 || s.changes.length > 0);
                      return (
                        <tr key={s.name}>
                          <td className="mono" style={{ color: "var(--ink)" }}>{s.name}</td>
                          <td className="mono">rinne/{s.name}</td>
                          <td className="num">{s.ahead}</td>
                          <td className="num">{s.changes.length}</td>
                          <td>{s.status === "merged" ? <span className="chip chip--ok">In {ws.base}</span> : isWaiting(s) ? <span className="chip chip--warn">Needs you</span> : overl.length ? <span className="chip chip--warn">Overlaps {[...new Set(overl)].join(", ")}</span> : ready ? <span className="chip chip--ok">Ready · no overlaps</span> : <span className="chip chip--neutral">No changes yet</span>}</td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            {s.status === "active" && <>
                              {merging === s.name
                                ? <><button className="btn btn--primary btn--sm" onClick={() => { setMerging(null); act("session_merge", s); }}>Merge {s.changes.length} file{s.changes.length === 1 ? "" : "s"} into {ws.base}</button> <button className="btn btn--ghost btn--sm" onClick={() => setMerging(null)}>Not yet</button></>
                                : <button className="btn btn--primary btn--sm" disabled={!ready} onClick={() => setMerging(s.name)}>Review &amp; merge</button>}{" "}
                              <button className="btn btn--secondary btn--sm" onClick={() => act("session_update", s)}>Update from {ws.base}</button>{" "}
                              {confirming === s.name
                                ? <><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={() => discard(s)}>Delete copy and branch</button> <button className="btn btn--ghost btn--sm" onClick={() => setConfirming(null)}>Keep</button></>
                                : <button className="btn btn--ghost btn--sm" onClick={() => setConfirming(s.name)}>Discard</button>}
                            </>}
                            {s.status === "merged" && <a className="small" onClick={() => setSaving(s.name)}>Save as workflow</a>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
              {merging && <div className="card card--pad" style={{ gap: 8 }}><b>Files {merging} changed</b><div className="trace">{(ws.sessions.find((x) => x.name === merging)?.changes ?? []).join("\n") || "(committed changes only)"}</div><span className="small">Merging commits everything in its own copy, replays it on {ws.base} and fast-forwards. Stop the session first if it is still working.</span></div>}
              {confirming && <p role="alert" className="small" style={{ color: "var(--danger)" }}>Discarding {confirming} deletes its own copy and branch rinne/{confirming}, with any work not merged into {ws.base}. This can’t be undone.</p>}
              <section className="card card--pad">
                <div className="row"><h2>Open a pull request instead</h2><span className="small">Pushes the session’s branch and opens a PR with the GitHub CLI. Nothing is pushed until you click.</span></div>
                <div className="row" style={{ flexWrap: "wrap" }}>{ws.sessions.filter((s) => s.status === "active" && (s.ahead > 0 || s.changes.length > 0)).map((s) => (
                  <button key={s.name} className="btn btn--secondary btn--sm" onClick={async () => { try { setNote(`Opening a pull request for ${s.name}…`); setNote(`Pull request: ${await invoke<string>("session_pr", { slug: ws.slug, name: s.name })}`); } catch (e) { setNote(""); onError(String(e)); } }}>Open pull request for {s.name}</button>
                ))}{!ws.sessions.some((s) => s.status === "active" && (s.ahead > 0 || s.changes.length > 0)) && <span className="small">No session has changes yet.</span>}</div>
              </section>
              <p className="small">Merging commits the session’s work, replays it on {ws.base} and fast-forwards. It never forces; a conflict leaves everything as it was.</p>
            </div>
          )}
        </div>
      )}

      {saving && ws && <SaveWorkflow slug={ws.slug} session={saving} onClose={() => setSaving(null)} onError={onError} />}
      {dialog && ws && <NewSession ws={ws} track={newTrack} onClose={() => setDialog(false)} onStarted={(t) => { setDialog(false); refresh(); openPane(t); }} onError={onError} />}
    </div>
  );
}

function NewSession({ ws, track: initialTrack, onClose, onStarted, onError }: { ws: WsInfo; track: string; onClose: () => void; onStarted: (term: string) => void; onError: (m: string) => void }) {
  const [name, setName] = useState("");
  const [track, setTrack] = useState(initialTrack);
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const peers = ws.sessions.filter((s) => s.status === "active").map((s) => s.name);
  const valid = /^[a-z0-9][a-z0-9-]{0,39}$/.test(name);
  async function start() {
    setBusy(true);
    try { onStarted(await invoke<string>("session_new", { slug: ws.slug, name, task, track })); } catch (e) { onError(String(e)); } finally { setBusy(false); }
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ns-h" onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.metaKey && e.key === "Enter" && valid && task.trim()) start(); }}
      style={{ position: "fixed", inset: 0, background: "var(--ink-a18)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10 }}>
      <div className="card card--pad" style={{ width: 520 }}>
        <div className="row"><h2 id="ns-h">New session in {ws.slug}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={onClose} aria-label="Close">✕</button></div>
        <label className="field">Name<input className="input mono" autoFocus value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="upload-bug" />
          {name && !valid && <span className="small" style={{ color: "var(--danger)", fontWeight: 400 }}>Lowercase letters, digits and dashes.</span>}</label>
        <label className="field">Track (optional)<input className="input mono" value={track} onChange={(e) => setTrack(e.target.value)} placeholder="src/upload/" list="tracks" />
          <datalist id="tracks">{[...new Set(ws.sessions.map((s) => s.track).filter(Boolean))].map((t) => <option key={t} value={t} />)}</datalist></label>
        <label className="field">Agent<select className="input" defaultValue="claude"><option value="claude">Claude Code</option><option disabled>Codex · planned</option></select></label>
        <label className="field">What should it work on?<textarea className="textarea" rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="Fix #451: crash when the cache folder is missing" /></label>
        <span className="small">{peers.length ? <>Sees {peers.length} other session{peers.length > 1 ? "s" : ""}: <span className="mono">{peers.join(" · ")}</span>. Can message them by name. Threads past 5 replies go to your Inbox.</> : "No other active sessions."}</span>
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost" onClick={onClose}>Cancel</button><button className="btn btn--primary" disabled={busy || !valid || !task.trim()} onClick={start}>Start session <kbd style={{ border: 0 }}>⌘↵</kbd></button></div>
      </div>
    </div>
  );
}
