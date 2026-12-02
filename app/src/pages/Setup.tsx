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
import { Switch } from "./harness/parts";
import type { WsInfo } from "./Sessions";
import { NO_OPTS, nameRoom, type StartOpts } from "./sessions/NewSession";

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

type GitHubState = { installed: boolean; signed_in: boolean; detail: string } | null;
function useGitHub() {
  const [g, setG] = useState<GitHubState>(null);
  const check = () => invoke<GitHubState>("github_status").then(setG);
  useEffect(() => { check(); }, []);
  return [g, check] as const;
}

type ClaudeTool = { name: string; source: "claude.ai" | "plugin" | "yours"; status: "ready" | "sign_in" | "failed" | "unknown"; where: string };
type ClaudeTools = { v: { found: boolean; tools: ClaudeTool[] } | null; err: string; busy: boolean };
/** Claude Code's own tool servers. The backend keeps its answer 10 minutes; `fresh` asks Claude Code again (~20 s). */
function useClaudeTools() {
  const [c, setC] = useState<ClaudeTools>({ v: null, err: "", busy: true });
  const load = (fresh = false) => {
    setC((x) => ({ ...x, busy: true, err: "" }));
    return invoke<ClaudeTools["v"]>("connections_claude", { fresh }).then((v) => setC({ v, err: "", busy: false }), (e) => setC({ v: null, err: String(e), busy: false }));
  };
  useEffect(() => { load(); }, []);
  return [c, load] as const;
}

function useServers() {
  const [list, setList] = useState<Server[]>([]);
  const load = () => invoke<Server[]>("connections_list").then(setList, () => setList([]));
  useEffect(() => { load(); }, []);
  return [list, load] as const;
}

/** h2, then its one-line description under it; at most one action, right of the h2. */
const Head = ({ title, desc, action }: { title: string; desc: string; action?: React.ReactNode }) => (
  <div className="cn-head"><div className="row"><h2>{title}</h2>{action && <span style={{ marginLeft: "auto" }}>{action}</span>}</div><p className="small">{desc}</p></div>
);

function ClaudeRow({ env, onRecheck, why }: { env: EnvCheck | null; onRecheck: () => void; why?: boolean }) {
  const found = !env ? t("Checking…") : env.claude_found ? t("Found on this Mac{x}. Uses your own sign-in.", { x: env.claude_version ? ` · ${env.claude_version}` : "" }) : t("Not found. Install Claude Code, then check again.");
  return <>
    <div className="li"><Tile ch="C" logo="claude" /><span style={{ flex: 1, minWidth: 0 }}><b>{t("Claude Code")}</b><br /><span className="small">{why && <>{t("Does the work in every session and bot. Required.")}<br /></>}{found}</span></span>
      {env && <Ok yes={env.claude_found && env.claude_signed_in} ok={t("Signed in")} no={env.claude_found ? t("Not signed in") : t("Not found")} />}</div>
    {env?.claude_found && !env.claude_signed_in && <div className="li small">{t("Run {cmd} in a terminal and sign in, then {again}.", { cmd: <span className="mono">claude</span>, again: <button className="cn-link" onClick={onRecheck}>{t("check again")}</button> })}</div>}
  </>;
}

function PythonRow({ env, why }: { env: EnvCheck | null; why?: boolean }) {
  return <div className="li"><Tile ch={t("Py")} /><span style={{ flex: 1, minWidth: 0 }}><b>{t("Python 3.10+")}</b><br /><span className="small">{why ? t("Checks answers while a Harness job practises. Optional.") : t("Checks Claude's answers while a Harness job practises.")}{env?.python_version ? t(" Found {python_version}.", { python_version: env.python_version }) : ""}</span></span>
    {env && <Ok yes={env.python_ok} ok={t("Ready")} no={env.python_found ? t("Too old") : t("Not found")} />}</div>;
}

function GitHubRow({ g, onError }: { g: GitHubState; onError: (m: string) => void }) {
  const [term, setTerm] = useState<string | null>(null);
  return <>
    <div className="li"><Tile ch="G" logo="github" /><span style={{ flex: 1, minWidth: 0 }}><b>{t("GitHub CLI")}</b><br /><span className="small">{t("Opens pull requests from Sessions. Optional.")}<br />{!g ? t("Checking…") : !g.installed ? t("Not installed. Install gh, then check again.") : g.signed_in ? g.detail || t("Signed in") : t("Not signed in.")}</span></span>
      {g && <Ok yes={g.signed_in} ok={t("Signed in")} no={g.installed ? t("Not signed in") : t("Not found")} />}
      {g?.installed && !g.signed_in && <button className="btn btn--secondary btn--sm" onClick={() => invoke<string>("github_login").then(setTerm).catch((e) => onError(String(e)))}>{t("Sign in")}</button>}</div>
    {term && <div style={{ height: 260, display: "flex", background: "#000" }}><SessionView id={term} onError={onError} /></div>}
  </>;
}

/** O1–O5 · Onboarding */
export function Onboarding({ onDone, onError }: { onDone: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [step, setStep] = useState(0);
  const [env, recheck] = useEnv();
  const [g] = useGitHub();
  const [list, reload] = useServers();
  const [claude] = useClaudeTools(); // asked now, so the answer is in by the Tools step
  const servers = list.length;
  const [example, setExample] = useState("");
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
  const none = servers === 0 && !claude.busy && !claude.v?.tools.length; // truly nothing: no added tools, none in Claude Code
  const next = step === 2 && none ? [t("Skip for now"), t("Add tools later in Connections")] : step === 3 && !example ? [t("Skip for now"), t("Add it later from Harness")] : [step === 3 ? t("Finish") : t("Continue"), ""];
  return (
    <div className="main--centered"><div>
      <ol aria-label={t("Setup steps")} className="row" style={{ listStyle: "none", padding: 0, margin: 0, gap: 16 }}>
        {labels.map((l, i) => {
          const n = i + 1, cur = n === step, done = n < step;
          return <li key={l} aria-current={cur ? "step" : undefined} className="row" style={{ gap: 8, fontWeight: cur ? 600 : 500, color: cur || done ? "var(--ink)" : "var(--ink-4)" }}>
            <span style={{ width: 22, height: 22, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, background: cur ? "var(--btn-bg)" : done ? "var(--ok-bg)" : "transparent", color: cur ? "var(--btn-fg)" : done ? "var(--ok)" : "var(--ink-4)", border: cur || done ? 0 : "1.5px solid var(--line-strong)" }}>{done ? "✓" : n}</span>{l}</li>;
        })}
      </ol>
      {step === 1 && <><header className="titles stack" style={{ gap: 8 }}><h1>{t("Connect your AI")}</h1><p className="sub">{t("Rinne uses the agent already signed in on this Mac. We never see your token.")}</p></header><div className="card card--list"><ClaudeRow env={env} onRecheck={recheck} /><PythonRow env={env} /></div></>}
      {step === 2 && <><header className="titles stack" style={{ gap: 8 }}><h1>{t("Add tools")}</h1><p className="sub">{t("Let the agent read and act beyond the chat. Every outside write waits for your approval.")}</p></header><div className="card card--list"><GitHubRow g={g} onError={onError} /></div><Tools servers={list} reload={reload} claude={claude} onError={onError} /></>}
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

type Draft = { name: string; target: string; token_env: string };
const isUrl = (s: string) => /^https?:\/\//i.test(s.trim());
/** A URL as its host; a command as it is (the row ellipsises it and shows it whole on hover). */
const shortTarget = (s: string) => { try { return isUrl(s) ? new URL(s.trim()).host : s; } catch { return s; } };
const START: [string, Draft][] = [
  [t("A browser Claude can drive"), { name: "playwright", target: "npx -y @playwright/mcp@latest", token_env: "" }],
  [t("Up-to-date library docs"), { name: "context7", target: "https://mcp.context7.com/mcp", token_env: "" }],
  [t("Something else"), { name: "", target: "", token_env: "" }],
];

/** Add a tool, or edit one (`was` set). Escape or Cancel closes it. The backend checks every value again. */
function ToolForm({ was, taken, onSave, onClose }: { was: Server | null; taken: string[]; onSave: (s: Server) => Promise<void>; onClose: () => void }) {
  const [f, setF] = useState<Draft | null>(was);
  const [n, setN] = useState(0); // a new pick starts the fields afresh
  const [bad, setBad] = useState<{ at: string; m: string } | null>(null);
  const [clash, setClash] = useState(false);
  const set = (p: Partial<Draft>) => { setF((x) => x && { ...x, ...p }); setBad(null); if ("name" in p) setClash(false); };
  const remote = f ? isUrl(f.target) : false;
  const save = async () => {
    if (!f) return;
    const s = { name: f.name.trim(), target: f.target.trim(), enabled: was?.enabled ?? true, token_env: remote ? "" : f.token_env.trim() };
    if (s.name !== was?.name && taken.includes(s.name) && !clash) return setClash(true);
    try { await onSave(s); } catch (e) { const m = String(e).replace(/^Error:\s*/, ""); setBad({ at: /^Token/.test(m) ? "key" : /^Command/.test(m) ? "target" : "name", m }); }
  };
  const msg = (at: string) => bad?.at === at && <span className="small cn-err" role="alert">{bad.m}</span>;
  return (
    <div className="card card--pad cn-panel" role="group" aria-labelledby="cn-form-h" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <b id="cn-form-h">{was ? t("Edit {name}", { name: was.name }) : t("Add a tool")}</b>
      {!was && <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {START.map(([label, d], i) => <button key={label} autoFocus={i === 0} className="btn btn--secondary btn--sm" onClick={() => { setF(d); setN(n + 1); setBad(null); setClash(false); }}>{label}</button>)}
      </div>}
      {f && <form key={n} className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="field">{t("Name")}<input className="input mono" autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="github" />{msg("name")}</label>
        <label className="field">{t("How to start it")}<input className="input mono" value={f.target} onChange={(e) => set({ target: e.target.value })} />
          <span className="small cn-help">{t("A command like npx -y @playwright/mcp@latest, or a web address like https://mcp.context7.com/mcp.")}</span>{msg("target")}</label>
        {!remote && <label className="field">{t("Key from your shell (optional)")}<input className="input mono" value={f.token_env} onChange={(e) => set({ token_env: e.target.value })} placeholder="GITHUB_TOKEN" />
          <span className="small cn-help">{t("The name of a setting in your shell that holds the key, like GITHUB_TOKEN. Rinne passes the name on, never the key.")}</span>{msg("key")}</label>}
        {clash && <p className="banner banner--warn" role="alert">{t("Replace the tool named {name}?", { name: f.name.trim() })}</p>}
        <div className="row"><button type="button" className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn btn--primary" style={{ marginLeft: "auto" }} disabled={!f.name.trim() || !f.target.trim()}>{clash ? t("Replace") : was ? t("Save") : t("Add")}</button></div>
      </form>}
      {!f && <div className="row"><button className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button></div>}
    </div>
  );
}

const SOURCE: Record<ClaudeTool["source"], string> = { "claude.ai": t("From claude.ai"), plugin: t("From a plugin"), yours: t("Added in Claude Code") };
const STATE: Record<ClaudeTool["status"], [string, string]> = { ready: [t("Ready"), "chip--ok"], sign_in: [t("Needs sign-in"), "chip--warn"], failed: [t("Not working"), "chip--danger"], unknown: [t("Unknown"), "chip--neutral"] };
const FIRST: Record<ClaudeTool["status"], number> = { sign_in: 0, failed: 1, unknown: 2, ready: 3 };

/** Everything sessions and bots can use: Rinne's own server, the ones added here, and Claude Code's own. */
function Tools({ servers, reload, claude, onError }: { servers: Server[]; reload: () => Promise<void>; claude: ClaudeTools; onError: (m: string) => void }) {
  const [form, setForm] = useState<{ was: Server | null } | null>(null);
  const [gone, setGone] = useState<Server | null>(null);
  const [all, setAll] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const close = () => { setForm(null); addBtn.current?.focus(); };
  const save = (s: Server) => invoke("connections_save", { server: s }).then(reload);
  const onSave = async (s: Server) => {
    await save(s);
    if (form?.was && form.was.name !== s.name) await invoke("connections_remove", { name: form.was.name }).then(reload);
    close();
  };
  const remove = (s: Server) => invoke("connections_remove", { name: s.name }).then(() => { setGone(s); return reload(); }).catch((e) => onError(failed(t("remove {name}", { name: s.name }), e)));
  const theirs = [...(claude.v?.tools ?? [])].sort((a, b) => FIRST[a.status] - FIRST[b.status]);
  const shown = all || theirs.length <= 8 ? theirs : theirs.slice(0, 8);
  return (
    <section className="stack" id="cn-tools">
      <Head title={t("Tools")} desc={t("Extra things sessions and bots can use, like Slack, a browser or your docs. Changes apply to sessions started after the change.")}
        action={<button ref={addBtn} className="btn btn--secondary btn--sm" aria-expanded={!!form} onClick={() => setForm(form ? null : { was: null })}>{t("Add a tool")}</button>} />
      {form && <ToolForm key={form.was?.name ?? ""} was={form.was} taken={servers.map((s) => s.name)} onSave={onSave} onClose={close} />}
      <div className="card card--list">
        <div className="li cn-group"><span className="eyebrow">{t("From Rinne")}</span><span className="small">{t("Always on")}</span></div>
        <div className="li"><Tile ch="S" /><span style={{ flex: 1, minWidth: 0 }}><b>{t("Sessions")}</b><br /><span className="small">{t("Lets a session see the other sessions in its repo, send them messages and use your tables.")}</span></span><span className="chip chip--ok">{t("On")}</span></div>

        <div className="li cn-group"><span className="eyebrow">{t("Added here")}</span></div>
        {gone && <div className="li small" role="status">{t("Removed {name}.", { name: gone.name })}<button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => save(gone).then(() => setGone(null)).catch((e) => onError(failed(t("put {name} back", { name: gone.name }), e)))}>{t("Undo")}</button></div>}
        {servers.length === 0 && <div className="li small">{t("None yet. Use Add a tool above to give sessions something more, like a browser.")}</div>}
        {servers.map((s) => (
          <div key={s.name} className="li">
            <Tile ch={s.name[0]?.toUpperCase() ?? "+"} logo={/github/i.test(s.name + s.target) ? "github" : undefined} />
            <span style={{ flex: 1, minWidth: 0 }}><b>{s.name}</b><br /><span className="small cn-trunc" title={isUrl(s.target) ? undefined : s.target}><span className="mono">{shortTarget(s.target)}</span>{s.token_env && <>{" · "}{t("key from {name} in your shell", { name: s.token_env })}</>}</span></span>
            <Switch on={s.enabled} label={t("Sessions may use {name}", { name: s.name })} onChange={(v) => save({ ...s, enabled: v }).catch((e) => onError(failed(t("save {name}", { name: s.name }), e)))} />
            <button className="btn btn--ghost btn--sm" aria-label={t("Edit {name}", { name: s.name })} onClick={() => setForm({ was: s })}>{t("Edit")}</button>
            <button className="btn btn--ghost btn--sm" aria-label={t("Remove {name}", { name: s.name })} onClick={() => remove(s)}>{t("Remove")}</button>
          </div>
        ))}

        <div className="li cn-group"><span className="eyebrow">{t("From Claude Code")}</span><span className="small">{t("Set up in Claude Code itself; shown here, changed there.")}</span></div>
        {claude.busy ? <div className="li small" role="status">{t("Asking Claude Code which tools it has… (about 20 seconds)")}</div>
          : claude.err ? <div className="li small">{t("Could not ask Claude Code for its tools. {why}", { why: claude.err })}</div>
          : !claude.v?.found ? <div className="li small">{t("Claude Code is not on this Mac, so there are no tools of its own to show. Install it, then press Check again.")}</div>
          : theirs.length === 0 ? <div className="li small">{t("Claude Code has no tools of its own set up.")}</div>
          : shown.map((x, i) => (
            <div key={i} className="li"><Tile ch={x.name[0]?.toUpperCase() ?? "?"} />
              <span style={{ flex: 1, minWidth: 0 }}><b>{x.name}</b><br /><span className="small">{SOURCE[x.source]}{x.where && <>{" · "}<span className="mono">{x.where}</span></>}
                {x.status === "sign_in" && <><br />{t("Open Claude Code, type /mcp, pick it and sign in.")}</>}{x.status === "failed" && <><br />{t("Claude Code could not start it.")}</>}</span></span>
              <span className={`chip ${STATE[x.status][1]}`}>{STATE[x.status][0]}</span></div>
          ))}
        {!claude.busy && shown.length < theirs.length && <div className="li"><button className="btn btn--ghost btn--sm" onClick={() => setAll(true)}>{t("Show all {n}", { n: theirs.length })}</button></div>}
      </div>
    </section>
  );
}

/** Start a normal session in this repo whose first message is Claude Code's /init (it writes CLAUDE.md); its terminal back. */
async function writeNotes(slug: string) {
  const [wss, d] = await Promise.all([invoke<WsInfo[]>("workspace_list"), invoke<{ project: StartOpts | null; global: StartOpts | null }>("session_defaults_get", { slug, name: null }).catch(() => null)]);
  const taken = new Set(wss.find((w) => w.slug === slug)?.sessions.map((s) => s.name));
  const room = nameRoom(slug);
  let name = "claude-md".slice(0, room);
  for (let i = 2; taken.has(name); i++) name = `${"claude-md".slice(0, room - String(i).length - 1)}-${i}`;
  return invoke<string>("session_new", { slug, name, opts: { ...NO_OPTS, ...(d?.project ?? d?.global ?? {}), kind: "", prompt: "/init" } });
}

type Ctx = { workspace: string; repo: string; files: string[] };
function Notes({ tick, onError }: { tick: number; onError: (m: string) => void }) {
  const go = useNav();
  const [c, setC] = useState<Ctx[]>([]);
  const [busy, setBusy] = useState("");
  useEffect(() => { invoke<Ctx[]>("project_context").then(setC).catch(() => {}); }, [tick]);
  if (!c.length) return null;
  const write = async (x: Ctx) => {
    setBusy(x.workspace);
    try { go({ page: "sessions", session: await writeNotes(x.workspace) }); } catch (e) { onError(failed(t("start a session that writes CLAUDE.md"), e)); } finally { setBusy(""); }
  };
  return (
    <section className="stack" id="cn-notes">
      <Head title={t("Project notes")} desc={t("Claude reads CLAUDE.md first in each repo: how to build, test, house rules.")} />
      <div className="card card--list">
        {c.map((x) => {
          const name = x.repo.split("/").filter(Boolean).pop() ?? x.workspace;
          return (
            <div key={x.workspace} className="li"><Tile ch={name[0]?.toUpperCase() ?? "R"} />
              <span style={{ flex: 1, minWidth: 0 }}><b>{name}</b><br /><span className="mono cn-trunc" title={x.repo}>{x.repo}</span></span>
              {x.files.length > 0 && <span className="cn-files">{x.files.map((f) => <span key={f} className="chip chip--neutral">{f}</span>)}</span>}
              {!x.files.includes("CLAUDE.md") && <button className="btn btn--secondary btn--sm" disabled={!!busy} aria-label={t("Write a CLAUDE.md for {name}", { name })} title={t("Starts a session in {name} that reads the repo and writes CLAUDE.md for you to check.", { name })} onClick={() => write(x)}>{busy === x.workspace ? t("Starting…") : t("Write one")}</button>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** C1 · Connections */
export function Connections({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [env, recheck] = useEnv();
  const [g, ghCheck] = useGitHub();
  const [list, reload] = useServers();
  const [claude, ask] = useClaudeTools();
  const [tick, setTick] = useState(0);
  const [wfs, setWfs] = useState<WorkflowInfo[]>([]);
  useEffect(() => { api.workflowList().then(setWfs).catch(() => {}); }, [tick]);
  const checkAll = () => { recheck(); ghCheck(); reload(); ask(true); setTick(tick + 1); };
  const to = (id: string) => () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const theirs = claude.v?.tools ?? [];
  const nSign = theirs.filter((x) => x.status === "sign_in").length, nFail = theirs.filter((x) => x.status === "failed").length;
  const nReady = 1 + list.filter((s) => s.enabled).length + theirs.filter((x) => x.status === "ready").length;
  const user = g?.detail.replace(/^Signed in as /, "");
  const parts: [string, string, boolean][] = [
    ...(env ? [[env.claude_found && env.claude_signed_in ? t("Claude Code signed in") : env.claude_found ? t("Claude Code not signed in") : t("Claude Code not found"), "cn-mac", !(env.claude_found && env.claude_signed_in)] as [string, string, boolean]] : []),
    ...(g ? [[g.signed_in ? (user ? t("GitHub signed in as {name}", { name: user }) : t("GitHub signed in")) : g.installed ? t("GitHub not signed in") : t("GitHub CLI not found"), "cn-mac", false] as [string, string, boolean]] : []),
    [nReady === 1 ? t("1 tool ready") : t("{n} tools ready", { n: nReady }), "cn-tools", false],
    ...(claude.busy ? [[t("asking Claude Code for its tools…"), "cn-tools", false] as [string, string, boolean]] : []),
    ...(nSign ? [[nSign === 1 ? t("1 needs you to sign in") : t("{n} need you to sign in", { n: nSign }), "cn-tools", true] as [string, string, boolean]] : []),
    ...(nFail ? [[nFail === 1 ? t("1 not working") : t("{n} not working", { n: nFail }), "cn-tools", true] as [string, string, boolean]] : []),
  ];
  return (
    <div className="main--centered"><div>
      <header className="stack" style={{ gap: 8 }}>
        <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
          <div className="titles stack" style={{ gap: 8, flex: 1, minWidth: 260 }}><h1>{t("Connections")}</h1><p className="sub">{t("What your sessions and bots can reach. Rinne keeps no passwords or keys; each app signs in on its own.")}</p></div>
          <button className="btn btn--secondary btn--sm" onClick={checkAll}>{t("Check again")}</button>
        </div>
        <p className="small cn-sum">{parts.map(([text, id, warn], i) => <span key={i}>{i > 0 && " · "}<button className={`cn-link${warn ? " cn-warn" : ""}`} onClick={to(id)}>{text}</button></span>)}</p>
      </header>
      <section className="stack" id="cn-mac">
        <Head title={t("On this Mac")} desc={t("Apps Rinne uses. Each signs in on its own.")} />
        <div className="card card--list"><ClaudeRow env={env} onRecheck={checkAll} why /><GitHubRow g={g} onError={onError} /><PythonRow env={env} why /></div>
      </section>
      <Tools servers={list} reload={reload} claude={claude} onError={onError} />
      <Notes tick={tick} onError={onError} />
      <WorkflowSwitches wfs={wfs} onError={onError} />
      <p className="small">{t("Notifications, theme and shortcuts are in {settings}.", { settings: <button className="cn-link" onClick={() => go({ page: "settings" })}>{t("Settings")}</button> })}{" · "}<button className="cn-link" onClick={() => go({ page: "onboarding" })}>{t("Show the welcome again")}</button></p>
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

function WorkflowSwitches({ wfs, onError }: { wfs: WorkflowInfo[]; onError: (m: string) => void }) {
  const [on, setOn] = useState<string[]>([]);
  const [q, setQ] = useState("");
  useEffect(() => { invoke<{ agent_workflows?: string[] }>("settings_get").then((s) => setOn(s.agent_workflows ?? [])); }, []);
  const toggle = (n: string) => { const v = on.includes(n) ? on.filter((x) => x !== n) : [...on, n]; setOn(v); invoke("settings_set", { key: "agent_workflows", value: v }).catch((e) => onError(String(e))); };
  if (!wfs.length) return null;
  return (
    <section className="stack">
      <Head title={t("Harness jobs")} desc={t("Sessions and bots may run the jobs switched on here. They are listed in every new session’s brief.")} />
      <div className="card card--list">
        <div style={{ padding: "12px 16px" }}><input className="input" type="search" style={{ width: "100%" }} aria-label={t("Search jobs")} placeholder={t("Search {length} jobs…", { length: wfs.length })} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {wfs.filter((w) => `${w.title} ${w.name}`.toLowerCase().includes(q.toLowerCase())).map((w) => (
          <div key={w.name} className="li"><span style={{ flex: 1, minWidth: 0 }}><b>{w.title || w.name}</b></span>
            <Switch on={on.includes(w.name)} label={t("Sessions and bots may run {name}", { name: w.title || w.name })} onChange={() => toggle(w.name)} /></div>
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
