import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api, err, failed, who, WorkflowInfo } from "../api";
import { Ask, useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { describe, usePending } from "./Inbox";
import { StatusChip } from "../status";
import SessionView from "./SessionView";
import claudeLogo from "../assets/claude-code.svg";
import { t } from "../i18n";
import { oneAtATime } from "./bots/send";

type EnvCheck = { claude_found: boolean; claude_version: string | null; claude_signed_in: boolean; python_found: boolean; python_version: string | null; python_ok: boolean };
type Server = { name: string; target: string; enabled: boolean; token_env: string };

// GitHub mark: Octicons mark-github (MIT). Drawn in currentColor so it follows the theme.
const GITHUB = "M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z";
const Tile = ({ ch, logo }: { ch: string; logo?: "claude" | "github" }) => {
  const box: React.CSSProperties = { flex: "none", width: 32, height: 32, borderRadius: 10, background: "var(--surface-3)", border: "1px solid var(--line)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 600, color: "var(--ink-2)", overflow: "hidden" };
  if (logo === "claude") return <span aria-hidden="true" style={{ ...box, border: 0 }}><img src={claudeLogo} alt="" width={32} height={32} style={{ display: "block" }} /></span>;
  if (logo === "github") return <span aria-hidden="true" style={{ ...box, color: "var(--ink)" }}><svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d={GITHUB} /></svg></span>;
  return <span aria-hidden="true" style={box}>{ch}</span>;
};
const Ok = ({ yes, ok, no }: { yes: boolean; ok: string; no: string }) => <span className={`chip ${yes ? "chip--ok" : "chip--warn"}`}>{yes ? ok : no}</span>;

function useEnv() {
  const [env, setEnv] = useState<EnvCheck | null>(null);
  const check = () => invoke<EnvCheck>("env_check").then(setEnv);
  useEffect(() => { check(); }, []);
  return [env, check] as const;
}

function AgentRows({ env, onRecheck }: { env: EnvCheck | null; onRecheck: () => void }) {
  return (
    <div className="card card--list">
      <div className="li"><Tile ch="C" logo="claude" /><span style={{ flex: 1 }}><b>{t("Claude Code")}</b><br /><span className="small">{!env ? t("Checking…") : env.claude_found ? t("Found on this Mac{x}. Uses your own sign-in.", { x: env.claude_version ? ` · ${env.claude_version}` : "" }) : t("Not found. Install Claude Code, then check again.")}</span></span>
        {env && <Ok yes={env.claude_found && env.claude_signed_in} ok={t("Signed in")} no={env.claude_found ? t("Not signed in") : t("Not found")} />}</div>
      {env?.claude_found && !env.claude_signed_in && <div className="li small">{t("Run {cmd} in a terminal and sign in, then {again}.", { cmd: <span className="mono">claude</span>, again: <a onClick={onRecheck}>{t("check again")}</a> })}</div>}
      <div className="li"><Tile ch="X" /><span style={{ flex: 1 }}><b>{t("Codex")}</b><br /><span className="small">{t("Coming in a later version")}</span></span><span className="chip chip--neutral">{t("Planned")}</span></div>
      <div className="li"><Tile ch={t("Py")} /><span style={{ flex: 1 }}><b>{t("Python 3.10+")}</b><br /><span className="small">{t("Checks Claude's answers while a Harness job practises.")}{env?.python_version ? t(" Found {python_version}.", { python_version: env.python_version }) : ""}</span></span>
        {env && <Ok yes={env.python_ok} ok={t("Ready")} no={env.python_found ? t("Too old") : t("Not found")} />}</div>
    </div>
  );
}

/** O1–O5 · Onboarding */
export function Onboarding({ onDone, onError }: { onDone: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [step, setStep] = useState(0);
  const [env, recheck] = useEnv();
  const [example, setExample] = useState("");
  const [servers, setServers] = useState(0);
  useEffect(() => { invoke<Server[]>("connections_list").then((s) => setServers(s.length)).catch(() => {}); }, [step]);
  async function addExample() {
    try { setExample(await addSample()); } catch (e) { onError(failed(t("add the example"), e)); }
  }
  async function finish(to: () => void) { await invoke("settings_set", { key: "onboarded", value: true }).catch(() => {}); onDone(); to(); }
  const labels = [t("Your AI"), t("Tools"), t("Example"), t("Done")];
  if (step === 0) {
    return (
      <div className="main--centered"><div style={{ alignItems: "center", textAlign: "center", paddingTop: 80 }}>
        <h1 style={{ fontSize: 40, lineHeight: 1.1, maxWidth: 640 }}>{t("Work with Claude Code, and teach it the jobs you repeat")}</h1>
        <p className="sub" style={{ maxWidth: 520 }}>{t("Run Claude Code in sessions, each in its own copy of your repo. Show it a job done right a few times, and it gets better at it on its own.")}</p>
        <button className="btn btn--primary" onClick={() => setStep(1)}>{t("Get started")}</button>
        <span className="small">{t("Takes about 2 minutes")}</span>
      </div></div>
    );
  }
  const next = step === 2 && servers === 0 ? [t("Skip for now"), t("Add tools later in Connections")] : step === 3 && !example ? [t("Skip for now"), t("Add it later from Harness")] : [step === 3 ? t("Finish") : t("Continue"), ""];
  return (
    <div className="main--centered"><div>
      <ol aria-label={t("Setup steps")} className="row" style={{ listStyle: "none", padding: 0, margin: 0, gap: 16 }}>
        {labels.map((l, i) => {
          const n = i + 1, cur = n === step, done = n < step;
          return <li key={l} aria-current={cur ? "step" : undefined} className="row" style={{ gap: 8, fontWeight: cur ? 600 : 500, color: cur || done ? "var(--ink)" : "var(--ink-4)" }}>
            <span style={{ width: 22, height: 22, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, background: cur ? "var(--btn-bg)" : done ? "var(--ok-bg)" : "transparent", color: cur ? "var(--btn-fg)" : done ? "var(--ok)" : "var(--ink-4)", border: cur || done ? 0 : "1.5px solid var(--line-strong)" }}>{done ? "✓" : n}</span>{l}</li>;
        })}
      </ol>
      {step === 1 && <><header className="titles stack" style={{ gap: 8 }}><h1>{t("Connect your AI")}</h1><p className="sub">{t("Rinne uses the agent already signed in on this Mac. We never see your token.")}</p></header><AgentRows env={env} onRecheck={recheck} /></>}
      {step === 2 && <><header className="titles stack" style={{ gap: 8 }}><h1>{t("Add tools")}</h1><p className="sub">{t("Let the agent read and act beyond the chat. Every outside write waits for your approval.")}</p></header><GitHubCard onError={onError} /><ServerList onError={onError} onChange={setServers} /></>}
      {step === 3 && (
        <>
          <header className="titles stack" style={{ gap: 8 }}><h1>{t("Try the example Harness job")}</h1><p className="sub">{t("A Harness job teaches Claude a job you repeat. The example tags invented GitHub issues. Nothing gets posted.")}</p></header>
          <div className="card card--pad">
            <div className="row"><b style={{ fontSize: 16 }}>{t("Tag issues")}</b>{example ? <span className="chip chip--ok" style={{ marginLeft: "auto" }}>{t("Added")}</span> : <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={addExample}>{t("Add example")}</button>}</div>
            <p className="small">{t("Pick the right tags for a new GitHub issue, like bug, docs, feature.")}</p>
            {example && <div className="stack small"><span>{t("20 sample issues, each with the tags a person chose")}</span><span>{t("16 to practise on, and 4 set aside to check at the end that it really improved")}</span><span>{t("The right answers stay encrypted on this Mac; the coach that improves the instructions never sees them")}</span></div>}
          </div>
        </>
      )}
      {step === 4 && (
        <>
        <section className="empty card" style={{ padding: 48 }}>
          <h1 style={{ color: "var(--ink)" }}>{t("You’re all set")}</h1>
          <p>{servers} {" "}{t("tool server")}{servers === 1 ? "" : "s"} {" "}{t("connected ·")}{" "}{example ? t("Tag issues added") : t("No example yet")}</p>
          <div className="row">
            <button className="btn btn--primary" onClick={() => finish(() => go(example ? { page: "workflow", name: example } : { page: "home" }))}>{example ? t("Open the example") : t("Open Rinne")}</button>
            <button className="btn btn--secondary" onClick={() => finish(() => go({ page: "newbot" }))}>{t("Create a bot")}</button>
          </div>
        </section>
        <section className="card card--pad" style={{ gap: 12 }}>
          <h2>{t("How Rinne tells you")}</h2>
          <div className="row" style={{ alignItems: "flex-start" }}><span className="chip chip--neutral" style={{ flex: "none" }}>{t("Own copy")}</span><span className="small">{t("Each session and bot works in its own copy of your repo, on its own branch. Your files stay as they are until you merge.")}</span></div>
          <div className="row" style={{ alignItems: "flex-start" }}><span className="chip chip--neutral" style={{ flex: "none" }}>{t("Inbox")}</span><span className="small">{t("Anything that leaves the copy, like a push, a comment or a pull request, waits in the Inbox for your OK.")}</span></div>
          <div className="row" style={{ alignItems: "flex-start" }}><StatusChip s="needs" /><span className="small">{t("Marks whatever is waiting for you, in the rail, the lists and the bar at the bottom. Then come Finished, Working and Idle.")}</span></div>
          <div className="row" style={{ alignItems: "flex-start" }}><span className="chip chip--neutral" style={{ flex: "none" }}>{t("Mac")}</span><span className="small" style={{ flex: 1 }}>{t("While Rinne is in the background, the Dock icon counts what needs you and a notification says when something needs you or finishes. No sounds unless you turn them on. Change this in Settings.")}</span><TestNotice /></div>
          <span className="small">{t("Press {palette} to jump anywhere and {keys} for all shortcuts.", { palette: <kbd>⌘K</kbd>, keys: <kbd>⌘/</kbd> })}</span>
        </section>
        </>
      )}
      {step < 4 && (
        <div className="row">
          <button className="btn btn--ghost" onClick={() => setStep(step - 1)}>{t("Back")}</button>
          <span className="small" style={{ marginLeft: "auto" }}>{next[1]}</span>
          <button className={`btn ${next[0] === t("Skip for now") ? "btn--secondary" : "btn--primary"}`} onClick={() => setStep(step + 1)}>{next[0]}</button>
        </div>
      )}
    </div></div>
  );
}

function ServerList({ onError, onChange }: { onError: (m: string) => void; onChange?: (n: number) => void }) {
  const [list, setList] = useState<Server[]>([]);
  const [f, setF] = useState({ name: "", target: "", token_env: "" });
  const remote = /^https?:\/\//i.test(f.target.trim());
  const load = () => invoke<Server[]>("connections_list").then((l) => { setList(l); onChange?.(l.length); });
  useEffect(() => { load(); }, []);
  const save = async (s: Server) => { try { await invoke("connections_save", { server: s }); await load(); } catch (e) { onError(failed(`save ${s.name}`, e)); } };
  return (
    <div className="card card--list">
      {list.length === 0 && <div className="li small">{t("No tool servers yet. Add one below with Add server. Rinne’s own sessions server is always on.")}</div>}
      {list.map((s) => (
        <div key={s.name} className="li">
          <Tile ch={s.name[0]?.toUpperCase() ?? "+"} logo={/github/i.test(s.name + s.target) ? "github" : undefined} />
          <span style={{ flex: 1, minWidth: 0 }}><b>{s.name}</b><br /><span className="mono">{s.target}</span>{s.token_env && <span className="small">{" "}{t("· token from ${token_env} in your shell", { token_env: s.token_env })}</span>}</span>
          <button className="btn btn--ghost btn--sm" onClick={() => invoke("connections_remove", { name: s.name }).then(load).catch((e) => onError(String(e)))}>{t("Remove")}</button>
          <button role="switch" aria-checked={s.enabled} aria-label={s.name} onClick={() => save({ ...s, enabled: !s.enabled })}
            style={{ flex: "none", width: 34, height: 20, padding: 0, border: 0, borderRadius: 999, background: s.enabled ? "var(--btn-bg)" : "var(--line-strong)", position: "relative", cursor: "pointer" }}>
            <span style={{ position: "absolute", top: 2, left: s.enabled ? 16 : 2, width: 16, height: 16, borderRadius: "50%", background: "var(--surface)", boxShadow: "var(--elev)" }} />
          </button>
        </div>
      ))}
      <div style={{ padding: 16, borderTop: "1px solid var(--line)", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
        <label className="field" style={{ width: 140 }}>{t("Name")}<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="github" /></label>
        <label className="field" style={{ flex: 1, minWidth: 220 }}>{t("Command or URL (MCP server)")}<input className="input mono" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} placeholder={t("github-mcp-server stdio")} /></label>
        {!remote && <label className="field" style={{ width: 200 }}>{t("Token env var (optional)")}<input className="input mono" value={f.token_env} onChange={(e) => setF({ ...f, token_env: e.target.value })} placeholder="GITHUB_TOKEN" /></label>}
        <button className="btn btn--secondary" style={{ flex: "none" }} disabled={!f.name.trim() || !f.target.trim()} onClick={async () => { await save({ name: f.name.trim(), target: f.target.trim(), enabled: true, token_env: remote ? "" : f.token_env.trim() }); setF({ name: "", target: "", token_env: "" }); }}>{t("Add server")}</button>
        <span className="small" style={{ width: "100%" }}>{remote ? t("Remote servers sign in through Claude Code (OAuth). No key needed here.") : t("Optional. Leave blank for servers that sign in with OAuth or need no key.")}</span>
      </div>
    </div>
  );
}

/** C1 · Connections */
export function Connections({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [env, recheck] = useEnv();
  const [wfs, setWfs] = useState<WorkflowInfo[]>([]);
  useEffect(() => { api.workflowList().then(setWfs).catch(() => {}); }, []);
  return (
    <div className="main--centered"><div>
      <header className="titles stack" style={{ gap: 8 }}><h1>{t("Connections")}</h1><p className="sub">{t("Connect once and every session and bot can use it. Rinne keeps no passwords or tokens.")}</p></header>
      <section className="stack"><div className="row"><h2>{t("Agent CLIs")}</h2><span className="small">{t("Each uses its own sign-in on this Mac. Rinne has no account.")}</span><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={recheck}>{t("Check again")}</button></div><AgentRows env={env} onRecheck={recheck} /></section>
      <GitHubCard onError={onError} />
      <section className="stack"><div className="row"><h2>{t("Tools")}</h2><span className="small">{t("Turn on what your agents can use. Applies to sessions started after the change.")}</span></div><ServerList onError={onError} /></section>
      <ContextCard />
      <WorkflowSwitches wfs={wfs} onError={onError} />
      <p className="small">{t("Notifications, theme and shortcuts are in")}{" "}<a onClick={() => go({ page: "settings" })}>{t("Settings")}</a>{t(". New here?")}{" "}<a onClick={() => go({ page: "onboarding" })}>{t("Show the welcome again")}</a> · <kbd>{t("⌘K")}</kbd> {" "}{t("jumps anywhere ·")}{" "}<kbd>⌘/</kbd> {" "}{t("lists the shortcuts")}</p>
      <section className="stack"><h2>{t("Catalog")}</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 16 }}>
          {[[t("Agent CLIs"), [t("Claude Code"), t("Codex · planned")]], [t("MCP servers"), [t("Sessions (bundled)")]], [t("Harness jobs"), wfs.map((w) => w.title || w.name)]].map(([n, items]) => (
            <div key={n as string} className="card card--pad" style={{ gap: 8, padding: 16 }}><span className="eyebrow">{n} · {(items as string[]).length}</span>{(items as string[]).map((i) => <span key={i} className="small" style={{ color: "var(--ink-2)" }}>{i}</span>)}</div>
          ))}
        </div>
      </section>
    </div></div>
  );
}

/** HM · Home */
export function Home({ asks, onError }: { asks: Ask[]; onError: (m: string) => void }) {
  const go = useNav();
  const pending = usePending();
  const [wfs, setWfs] = useState<WorkflowInfo[]>([]);
  const [ask, setAsk] = useState("");
  const [route, setRoute] = useState<"job" | "quick" | "session">("quick");
  const [wf, setWf] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.workflowList().then((l) => { setWfs(l); if (l[0]) { setWf(l[0].name); } }).catch(() => {}); }, []);
  const first = wfs.length === 0 && pending.length === 0 && asks.length === 0;
  const once = useRef(oneAtATime()).current; // ⌘↵ again while it thinks: one task, not two
  const start = () => once(async () => {
    if (route === "job") return go({ page: "workflow", name: wf, tab: "use" });
    if (route === "session") return go({ page: "sessions" });
    if (!ask.trim()) return;
    setBusy(true); setAnswer(null);
    try { setAnswer(await invoke<string>("quick_task", { prompt: ask })); } catch (e) { onError(failed(t("run the quick task"), e)); } finally { setBusy(false); }
  });
  const ctx = route === "job" ? t("runs the job's instructions on your text") : route === "quick" ? t("replies here, no tools") : t("works in its own copy of a repo");
  return (
    <div className="main--centered"><div>
      <section className="stack" style={{ gap: 16 }}>
        <h1>{t("What do you need?")}</h1>
        <form className="card card--pad" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); start(); }} onKeyDown={(e) => { if (e.metaKey && e.key === "Enter") start(); }}>
          <label className="field">{t("Describe what you need")}<textarea className="textarea" rows={3} value={ask} onChange={(e) => setAsk(e.target.value)} placeholder={t("Summarize issue #452 in three sentences")} /></label>
          <div role="radiogroup" aria-label={t("What to start")} className="row" style={{ flexWrap: "wrap" }}>
            {wfs.length > 0 && <label className="row" style={{ gap: 6 }}><input type="radio" checked={route === "job"} onChange={() => setRoute("job")} />{t("Harness job:")}<select className="input" style={{ minHeight: 32 }} value={wf} onChange={(e) => { setWf(e.target.value); setRoute("job"); }}>{wfs.map((w) => <option key={w.name} value={w.name}>{w.title || w.name}</option>)}</select></label>}
            <label className="row" style={{ gap: 6 }}><input type="radio" checked={route === "quick"} onChange={() => setRoute("quick")} />{t("Quick task")}{" "}<span className="small">{t("just an answer")}</span></label>
            <label className="row" style={{ gap: 6 }}><input type="radio" checked={route === "session"} onChange={() => setRoute("session")} />{t("Session")}{" "}<span className="small">{t("edits a repo")}</span></label>
          </div>
          <div className="row"><span className="small">{t("Uses your Claude Code sign-in · {ctx}", { ctx: ctx })}</span><kbd style={{ marginLeft: "auto" }}>⌘↵</kbd>
            <button className="btn btn--primary" disabled={busy || (route === "quick" && !ask.trim())}>{busy ? t("Thinking…") : route === "job" ? t("Open the job") : route === "quick" ? t("Start task") : t("Start session")}</button></div>
        </form>
        {answer && (
          <section className="card card--pad" style={{ gap: 12 }}>
            <span className="eyebrow">{t("Quick task")}</span>
            <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{answer}</p>
            <div className="row"><button className="btn btn--secondary btn--sm" onClick={() => navigator.clipboard.writeText(answer).catch(() => {})}>{t("Copy")}</button><button className="btn btn--ghost btn--sm" onClick={() => go({ page: "sessions" })}>{t("Continue as a session")}</button></div>
          </section>
        )}
      </section>
      {first ? (
        <section className="stack" style={{ gap: 16 }}>
          <h2>{t("Get started")}</h2>
          <div className="grid2">
            <div className="card card--pad"><b>{t("Tag issues")}</b><p className="small">{t("A Harness job that learns to tag GitHub issues from 20 invented examples. Nothing posts.")}</p><a onClick={() => addSample().then((name) => go({ page: "workflow", name })).catch((e) => onError(failed(t("add the example"), e)))}>{t("Add the example")}</a></div>
            <div className="card card--pad"><b>{t("Create a bot")}</b><p className="small">{t("A teammate for a repeat job, like sorting new issues.")}</p><a onClick={() => go({ page: "newbot" })}>{t("Set one up")}</a></div>
          </div>
          <div className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("Nothing needs you yet")}</h2><p>{t("Approvals and finished runs show up here. Start with a Quick task above, or Set one up for a bot.")}</p></div>
        </section>
      ) : (
        <>
          <section className="card card--list">
            <div className="li"><h2>{t("Needs you")}</h2><span className="chip chip--neutral">{new Set(pending.map((p) => p.session)).size + asks.length}</span><a style={{ marginLeft: "auto" }} onClick={() => go({ page: "inbox" })}>{t("Open Inbox")}</a></div>
            {pending.length === 0 && asks.length === 0 && <div className="li small">{t("Nothing needs you right now.")}</div>}
            {asks.slice(0, 4).map((a) => <a key={a.term} className="li" onClick={() => go(a.route)} style={{ textDecoration: "none", color: "var(--ink)" }}><span className="dot" style={{ background: "var(--warn-dot)" }} /><span style={{ flex: 1 }}><b>{a.what ? `${a.name} ${a.what}` : t("Claude Code asks whether to trust this folder")}</b><br /><span className="small">{a.idea ? t("Harness job") : a.what ? t("Bot") : a.name}</span></span><b className="small">{t("Answer ›")}</b></a>)}
            {[...new Set(pending.map((p) => p.session))].slice(0, 4).map((s) => {
              const p = pending.find((x) => x.session === s)!;
              return <a key={s} className="li" onClick={() => go({ page: "inbox", approve: s })} style={{ textDecoration: "none", color: "var(--ink)" }}><span className="dot" style={{ background: "var(--warn-dot)" }} /><span style={{ flex: 1 }}><b>{describe(p).title}</b><br /><span className="small">{who(s)}</span></span><b className="small">{t("Review ›")}</b></a>;
            })}
          </section>
          <section className="stack"><h2>{t("Your Harness jobs")}</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 16 }}>
              {wfs.map((w) => <a key={w.name} className="card card--pad" style={{ textDecoration: "none", gap: 8 }} onClick={() => go({ page: "workflow", name: w.name })}><b>{w.title || w.name}</b><span className="small">{w.running ? t("Practising now") : w.summary ? t("Practised") : w.has_cases ? t("Not practised yet") : t("Needs examples")}</span></a>)}
              <a className="card card--pad" style={{ textDecoration: "none", gap: 8, borderStyle: "dashed" }} onClick={() => go({ page: "newworkflow" })}><b className="row" style={{ gap: 6 }}>{t("{plus}New Harness job", { plus: icons.plus })}</b><span className="small">{t("Teach Claude a job you repeat, with a few examples.")}</span></a>
            </div>
          </section>
        </>
      )}
    </div></div>
  );
}

export { err };

/** The example Harness job (the 20 sample issues), in this language; its folder name back. */
const addSample = () => invoke<string>("example_add", { name: t("Tag issues"), job: t("Pick the right tags for a new GitHub issue, like bug, docs, feature.") });

function GitHubCard({ onError }: { onError: (m: string) => void }) {
  const [g, setG] = useState<{ installed: boolean; signed_in: boolean; detail: string } | null>(null);
  const [term, setTerm] = useState<string | null>(null);
  const check = () => invoke<typeof g>("github_status").then(setG);
  useEffect(() => { check(); }, []);
  return (
    <section className="stack">
      <div className="row" style={{ flexWrap: "wrap", rowGap: 4 }}><h2>{t("GitHub")}</h2><span className="small">{t("Opens pull requests from Sessions through the GitHub CLI. Rinne never sees the token.")}</span></div>
      <div className="card card--list">
        <div className="li"><Tile ch="G" logo="github" /><span style={{ flex: 1, minWidth: 0 }}><b>{t("GitHub CLI")}</b><br /><span className="small">{!g ? t("Checking…") : !g.installed ? t("Not installed. Install gh, then check again.") : g.signed_in ? g.detail || t("Signed in") : t("Not signed in.")}</span></span>
          {g && <Ok yes={g.signed_in} ok={t("Signed in")} no={g.installed ? t("Not signed in") : t("Not found")} />}
          {g?.installed && !g.signed_in && <button className="btn btn--secondary btn--sm" onClick={() => invoke<string>("github_login").then(setTerm).catch((e) => onError(String(e)))}>{t("Sign in")}</button>}
          <button className="btn btn--ghost btn--sm" onClick={check}>{t("Check again")}</button></div>
        {term && <div style={{ height: 260, display: "flex", background: "#000" }}><SessionView id={term} onError={onError} /></div>}
      </div>
    </section>
  );
}

function ContextCard() {
  const [c, setC] = useState<{ workspace: string; repo: string; files: string[] }[]>([]);
  useEffect(() => { invoke<typeof c>("project_context").then(setC).catch(() => {}); }, []);
  if (!c.length) return null;
  return (
    <section className="stack">
      <div className="row"><h2>{t("Project context")}</h2><span className="small">{t("Every session in a repo starts from these files.")}</span></div>
      <div className="card card--list">
        {c.map((x) => (
          <div key={x.workspace} className="li"><Tile ch={x.workspace[0]?.toUpperCase() ?? "R"} /><span style={{ flex: 1 }}><b>{x.workspace}</b><br /><span className="mono">{x.repo}</span></span>
            {x.files.length ? <span className="small">{x.files.join(" · ")}</span> : <span className="chip chip--warn">{t("No CLAUDE.md yet")}</span>}</div>
        ))}
      </div>
    </section>
  );
}

function WorkflowSwitches({ wfs, onError }: { wfs: WorkflowInfo[]; onError: (m: string) => void }) {
  const [on, setOn] = useState<string[]>([]);
  const [q, setQ] = useState("");
  useEffect(() => { invoke<{ agent_workflows?: string[] }>("settings_get").then((s) => setOn(s.agent_workflows ?? [])); }, []);
  const toggle = (n: string) => { const v = on.includes(n) ? on.filter((x) => x !== n) : [...on, n]; setOn(v); invoke("settings_set", { key: "agent_workflows", value: v }).catch((e) => onError(String(e))); };
  if (!wfs.length) return null;
  return (
    <section className="stack">
      <div className="row"><h2>{t("Harness jobs")}</h2><span className="small">{t("Sessions and bots may run the jobs switched on here. They are listed in every new session’s brief.")}</span></div>
      <div className="card card--list">
        <div style={{ padding: "12px 16px" }}><input className="input" type="search" style={{ width: "100%" }} placeholder={t("Search {length} jobs…", { length: wfs.length })} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {wfs.filter((w) => `${w.title} ${w.name}`.toLowerCase().includes(q.toLowerCase())).map((w) => (
          <div key={w.name} className="li"><span style={{ flex: 1 }}><b>{w.title || w.name}</b></span>
            <button role="switch" aria-checked={on.includes(w.name)} aria-label={t("Sessions and bots may run {name}", { name: w.title || w.name })} onClick={() => toggle(w.name)}
              style={{ flex: "none", width: 34, height: 20, padding: 0, border: 0, borderRadius: 999, background: on.includes(w.name) ? "var(--btn-bg)" : "var(--line-strong)", position: "relative", cursor: "pointer" }}>
              <span style={{ position: "absolute", top: 2, left: on.includes(w.name) ? 16 : 2, width: 16, height: 16, borderRadius: "50%", background: "var(--surface)", boxShadow: "var(--elev)" }} />
            </button></div>
        ))}
      </div>
    </section>
  );
}

/** macOS's answer for Rinne ("allowed", "denied", "unknown"), checked again whenever the window comes to the front. */
function useNoticeState() {
  const [state, setState] = useState("");
  useEffect(() => {
    const check = () => invoke<string>("notify_permission", { ask: false }).then(setState).catch(() => {});
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, []);
  return [state, setState] as const;
}

/** Asks macOS the first time (its own prompt), then sends one notification. macOS asks only once: when it blocks
 *  Rinne, this says so and opens System Settings instead. */
export function TestNotice() {
  const [state, setState] = useNoticeState();
  const tryIt = async () => {
    setState("asking");
    const s = await invoke<string>("notify_permission", { ask: true }).catch(() => "allowed");
    setState(s);
    // "unknown" sends too: an ad-hoc signed app may not ask through the modern API, and its first notification is
    // what makes macOS show the Allow prompt.
    if (s !== "denied") invoke("app_notify", { title: t("Rinne"), body: t("Notifications are on. Rinne tells you here when something needs you."), kind: "test" }).catch(() => {});
  };
  if (state === "denied") return (
    <span className="row" style={{ flex: "none", gap: 8 }}>
      <span className="chip chip--warn" title={t("No notification will show until you allow Rinne in System Settings → Notifications.")}>{t("Blocked by macOS")}</span>
      <button className="btn btn--secondary btn--sm" onClick={() => invoke("notify_settings").catch(() => {})}>{t("Open System Settings")}</button>
    </span>
  );
  return <button className="btn btn--secondary btn--sm" style={{ flex: "none" }} disabled={state === "asking"} onClick={tryIt}>{state === "asking" ? t("Answer the macOS prompt…") : t("Try a notification")}</button>;
}
