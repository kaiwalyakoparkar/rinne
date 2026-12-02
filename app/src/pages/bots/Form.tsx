import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { ChooseButton } from "../../pick";
import { failed } from "../../api";
import { Avatar, COLOURS, FACES } from "./face";
import { Bot, EMPTY_BOT } from "./types";

export const MODELS: [string, string][] = [["opus", "Claude Opus · most capable"], ["sonnet", "Claude Sonnet · balanced"], ["haiku", "Claude Haiku · fastest"], ["", "Your Claude Code default"]];
export const modelName = (m: string) => (m === "" ? "default model" : m.charAt(0).toUpperCase() + m.slice(1));

/** The chosen folder is not a git repo: offer to set it up, then retry. */
export function NotGit({ path, onDone, onCancel, onError }: { path: string; onDone: () => void; onCancel: () => void; onError: (m: string) => void }) {
  return (
    <div role="alert" className="card card--pad card--attn" style={{ gap: 8 }}>
      <b>That folder isn’t a git repository</b>
      <span className="mono" style={{ wordBreak: "break-all" }}>{path}</span>
      <span className="small">The bot works in its own copy, which needs git. Set it up here? This runs git init and saves what’s in the folder as a first commit. Nothing is uploaded.</span>
      <div className="row"><button className="btn btn--primary btn--sm" onClick={() => invoke("workspace_init", { path }).then(onDone).catch((e) => onError(String(e)))}>Set up git here</button><button className="btn btn--ghost btn--sm" onClick={onCancel}>Choose another folder</button></div>
    </div>
  );
}
export const notGitPath = (e: unknown) => { const m = String(e).match(/Repo: (.*) is not a git repository/); return m ? m[1] : null; };

type Part = { b: Bot; set: (b: Bot) => void };

export function Identity({ b, set }: Part) {
  return (
    <>
      <label className="field">Name<input className="input" value={b.name} maxLength={60} onChange={(e) => set({ ...b, name: e.target.value })} placeholder="e.g. Triage bot" /></label>
      <label className="field">Title<input className="input" value={b.role} maxLength={120} onChange={(e) => set({ ...b, role: e.target.value })} placeholder="e.g. Sorts new issues" /></label>
      <fieldset className="field bt-fieldset"><legend>Colour</legend>
        <div className="row" style={{ flexWrap: "wrap" }}>{Object.entries(COLOURS).map(([k, [bg]]) => <label key={k} title={k} className="bt-pick"><input type="radio" name="colour" aria-label={k} checked={b.colour === k} onChange={() => set({ ...b, colour: k })} /><span style={{ width: 28, height: 28, background: bg }} /></label>)}</div>
      </fieldset>
      <fieldset className="field bt-fieldset"><legend>Face</legend>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {Array.from({ length: FACES }, (_, i) => String(i)).map((k) => <label key={k} className="bt-pick"><input type="radio" name="face" aria-label={`Face ${Number(k) + 1}`} checked={b.face === k} onChange={() => set({ ...b, face: k })} /><span><Avatar b={{ ...b, face: k }} size={36} /></span></label>)}
          <label className="bt-pick" title="Initials"><input type="radio" name="face" aria-label="Initials" checked={b.face === ""} onChange={() => set({ ...b, face: "" })} /><span><Avatar b={{ ...b, name: b.name || "A B", face: "" }} size={36} /></span></label>
        </div>
      </fieldset>
    </>
  );
}

export function ModelEffort({ b, set, backup }: Part & { backup?: boolean }) {
  return (
    <>
      <label className="field">Model<select className="input" value={b.model} onChange={(e) => set({ ...b, model: e.target.value })}>{!MODELS.some(([k]) => k === b.model) && <option value={b.model}>{b.model}</option>}{MODELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {backup && <label className="field">Backup model<select className="input" value={b.backup_model} onChange={(e) => set({ ...b, backup_model: e.target.value })}><option value="">None</option>{MODELS.filter(([k]) => k && k !== b.model).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><span className="small" style={{ fontWeight: 400 }}>When a usage limit stops the bot, Rinne asks whether to switch. It never switches by itself.</span></label>}
      <fieldset className="field bt-fieldset"><legend>Effort</legend>
        <div className="seg" role="radiogroup" aria-label="Effort" style={{ flexWrap: "wrap" }}>{[["low", "Low"], ["medium", "Medium"], ["high", "High"], ["max", "Max"], ["", "Default"]].map(([k, l]) => <button key={k} type="button" role="radio" aria-selected={b.effort === k} aria-checked={b.effort === k} onClick={() => set({ ...b, effort: k })}>{l}</button>)}</div>
        <span className="small" style={{ fontWeight: 400 }}>{({ low: "Quick replies. Good for sorting.", medium: "A good default for most bots.", high: "Thinks longer. For drafts and reviews.", max: "Slowest. For hard, rare jobs." } as Record<string, string>)[b.effort] ?? "Your Claude Code default."}</span>
      </fieldset>
    </>
  );
}

export function Tools({ b, set }: Part) {
  const tool = (t: string) => (e: { target: { checked: boolean } }) => set({ ...b, tools: e.target.checked ? [...b.tools, t] : b.tools.filter((x) => x !== t) });
  return (
    <fieldset className="field stack bt-fieldset"><legend>It can use</legend>
      <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked disabled />Its own copy: read, edit</label>
      <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={b.tools.includes("shell")} onChange={tool("shell")} />Shell · run commands (outside the read-only list they wait for you)</label>
      <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={b.tools.includes("web")} onChange={tool("web")} />Web · fetch pages (each fetch waits for you)</label>
    </fieldset>
  );
}

const JOB = "e.g. When I ask, read new issues and suggest labels and a priority.";
const STARTERS: (Partial<Bot> & { name: string; job: string })[] = [
  { name: "Issue sorter", role: "Sorts new issues", colour: "gold", face: "0", model: "sonnet", effort: "medium", tools: ["shell"], job: "When I ask, read the issues I point you to. For each one, suggest labels and a priority, and say in one line why. Ask me when you are unsure." },
  { name: "Review partner", role: "Reads changes before you merge", colour: "blue", face: "2", model: "opus", effort: "high", tools: ["shell"], job: "When I name a branch or files, read the changes. List real problems first, each with the file and line, how it fails, and the smallest fix. Say when you find none." },
  { name: "Docs keeper", role: "Keeps the docs true", colour: "green", face: "4", model: "sonnet", effort: "medium", tools: [], job: "Compare the docs with the code. List what is out of date, then fix it in plain words when I say go. Never invent behaviour: quote the code you read." },
  { name: "Test writer", role: "Adds missing tests", colour: "violet", face: "3", model: "sonnet", effort: "high", tools: ["shell"], job: "Find behaviour without a test. Propose the three most useful tests, then write the ones I pick, in the style of the tests already here." },
  { name: "Release notes", role: "Writes what changed", colour: "red", face: "7", model: "sonnet", effort: "low", tools: ["shell"], job: "From the commits since the version I name, write release notes for users: what is new, what is fixed, what they must do. Leave out internal work." },
  { name: "Code guide", role: "Explains this repo", colour: "grey", face: "5", model: "sonnet", effort: "medium", tools: [], job: "Answer questions about how this code works. Point to the files and functions, give a short example, and say what you did not check. Do not change files." },
];

/** B8 · Create a bot */
export function NewBot({ onError, onChanged }: { onError: (m: string) => void; onChanged: () => void }) {
  const go = useNav();
  const [f, setF] = useState<Bot>(EMPTY_BOT);
  const [memory, setMemory] = useState("");
  const [busy, setBusy] = useState(false);
  const [notGit, setNotGit] = useState<string | null>(null);
  // Your defaults for new bots, once you saved them (Bots, New, Defaults for new bots).
  useEffect(() => { invoke<Partial<Bot> | null>("bot_defaults_get").then((d) => { if (d) setF((f) => ({ ...f, model: d.model ?? f.model, effort: d.effort ?? f.effort, mode: d.mode ?? f.mode, notify: d.notify ?? f.notify, when_busy: d.when_busy ?? f.when_busy })); }).catch(() => {}); }, []);
  async function create() {
    if (busy) return;
    setBusy(true);
    setNotGit(null);
    try {
      const slug = await invoke<string>("bot_save", { bot: f, memory, create: true });
      onChanged();
      await invoke("bot_start", { slug }).catch((e) => onError(failed("start the bot", e)));
      go({ page: "bots", bot: slug });
    } catch (e) { const p = notGitPath(e); if (p) setNotGit(p); else onError(failed("create the bot", e)); } finally { setBusy(false); }
  }
  return (
    <div className="main--centered" onKeyDown={(e) => { if (e.metaKey && e.key === "Enter") create(); }}><div>
      <header className="row"><h1>New bot</h1><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => go({ page: "bots" })} aria-label="Close">✕</button></header>
      <section className="stack"><h2>Start from a suggestion</h2>
        <div className="bt-starters">{STARTERS.map((s) => <button key={s.name} type="button" className="card bt-starter" aria-pressed={f.name === s.name} onClick={() => setF({ ...f, ...s })}><Avatar b={{ name: s.name, colour: s.colour!, face: s.face }} size={36} /><span className="sx-text"><b>{s.name}</b><span className="small">{s.role}</span></span></button>)}</div>
      </section>
      <section className="card card--pad">
        <Identity b={f} set={setF} />
        <label className="field">What does it help with?<textarea className="textarea" rows={4} value={f.job} onChange={(e) => setF({ ...f, job: e.target.value })} placeholder={JOB} /><span className="small" style={{ fontWeight: 400 }}>Brief it like a teammate. It is the bot’s first message. Saved as bot.md.</span></label>
        <label className="field">Repo<div className="row" style={{ gap: 8 }}><input className="input mono" style={{ flex: 1, minWidth: 0 }} value={f.repo} onChange={(e) => setF({ ...f, repo: e.target.value })} placeholder="/path/to/repo" /><ChooseButton kind="folder" title="Choose the bot's repository" onPick={(p) => setF({ ...f, repo: p })} /></div><span className="small" style={{ fontWeight: 400 }}>It works in its own copy of this repo.</span></label>
        <ModelEffort b={f} set={setF} />
        <Tools b={f} set={setF} />
        <label className="field">Memory (optional)<textarea className="textarea" rows={3} value={memory} onChange={(e) => setMemory(e.target.value)} placeholder="e.g. Labels we use: bug, feature, docs. P0 means data loss for everyone." /><span className="small" style={{ fontWeight: 400 }}>One note per line, kept between chats in memory.md. You and the bot can edit them.</span></label>
        <p className="small">Ask me first: anything that leaves its copy — a push, a comment, a pull request — waits for your OK. This can’t be turned off.</p>
      </section>
      {notGit && <NotGit path={notGit} onDone={create} onCancel={() => setNotGit(null)} onError={onError} />}
      <div className="row" style={{ flexWrap: "wrap" }}><span className="mono">Saves to ~/Rinne/bots/{f.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "<name>"}/</span>
        <span style={{ marginLeft: "auto" }} /><button className="btn btn--ghost" onClick={() => go({ page: "bots" })}>Cancel</button>
        <button className="btn btn--primary" disabled={busy} onClick={create}>Create and start <kbd style={{ border: 0 }}>⌘↵</kbd></button></div>
    </div></div>
  );
}
