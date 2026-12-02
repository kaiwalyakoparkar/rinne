import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { icons } from "../../shell/Shell";
import { pick } from "../../pick";
import { failed } from "../../api";
import { Bot, BotInfo } from "./types";
import { Identity, ModelEffort, NotGit, notGitPath, Tools } from "./Form";
import { BotRoutines } from "./BotRoutines";
import { Confirm } from "./Roster";
import { bytes } from "./rows";
import { TableList } from "./Tables";
import { ExportBot } from "./Transfer";
import { TaughtList } from "./Teach";
import { TableRef } from "./table";
import { canSpeak, hush, speak, useVoices, Voice, voicePref } from "./voice";
import { t } from "../../i18n";

export const MODES: [string, string, string][] = [
  ["", t("Claude Code’s default"), t("Whatever your own Claude Code uses.")],
  ["manual", t("Ask"), t("Claude Code asks before edits and commands.")],
  ["plan", t("Plan only"), t("Reads and plans; you approve the plan before it edits.")],
  ["acceptEdits", t("Accept edits"), t("Edits its copy without asking.")],
  ["auto", t("Auto"), t("Claude Code judges each call and blocks risky ones.")],
  ["dontAsk", t("Don’t ask"), t("Refuses anything it would have to ask about.")],
];
const FIELDS: (keyof Bot)[] = ["name", "role", "colour", "face", "model", "backup_model", "effort", "job", "repo", "tools", "mode", "add_dirs", "deny_dirs", "skills_off", "when_busy", "plan_first", "notify"];
const botOf = (b: BotInfo): Bot => Object.fromEntries([["slug", b.slug], ["pinned", b.pinned], ...FIELDS.map((k) => [k, b[k]])]) as Bot;

function Sec({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return <details className="bt-sec" open={open}><summary>{title}</summary><div className="stack">{children}</div></details>;
}

function Memories({ b, onError }: { b: BotInfo; onError: (m: string) => void }) {
  const [list, setList] = useState<string[] | null>(null);
  const [q, setQ] = useState("");
  const [add, setAdd] = useState("");
  const [edit, setEdit] = useState<{ old: string; text: string } | null>(null);
  // The bot edits memory.md too: its text arrives with every roster refresh, so re-read when that changes.
  useEffect(() => { invoke<string[]>("bot_memories", { slug: b.slug }).then(setList).catch((e) => onError(failed(t("read its memories"), e))); }, [b.slug, b.memory]);
  const set = (old: string | null, now: string | null) => invoke<string[]>("bot_memory_set", { slug: b.slug, old, new: now }).then((l) => { setList(l); setEdit(null); if (!old) setAdd(""); }, (e) => onError(failed(t("change its memories"), e)));
  const show = (m: string) => m.replace(/^- /, "").replace(/\n\s+/g, "\n");
  const shown = (list ?? []).filter((m) => m.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <p className="small">{t("Short notes it reads at the start of each chat. You and the bot both add to them.")}</p>
      {(list?.length ?? 0) > 5 && <input className="input sx-search" type="search" aria-label={t("Search memories")} placeholder={t("Search memories")} value={q} onChange={(e) => setQ(e.target.value)} />}
      {list && !list.length && <p className="small">{t("Nothing yet.")}</p>}
      {list && list.length > 0 && !shown.length && <p className="small">{t("No memory matches.")}</p>}
      {shown.map((m, i) => edit?.old === m ? (
        <form key={m + i} className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); set(m, edit.text); }}><textarea className="textarea" rows={2} autoFocus aria-label={t("Memory")} value={edit.text} onChange={(e) => setEdit({ old: m, text: e.target.value })} /><div className="row"><button className="btn btn--primary btn--sm" disabled={!edit.text.trim()}>{t("Save")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEdit(null)}>{t("Cancel")}</button></div></form>
      ) : (
        <div key={m + i} className="bt-mem"><span style={{ whiteSpace: "pre-wrap", flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{show(m)}</span><button className="btn btn--ghost btn--sm" onClick={() => setEdit({ old: m, text: show(m) })}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" aria-label={t("Delete memory: {show}", { show: show(m) })} onClick={() => set(m, null)}>{t("Delete")}</button></div>
      ))}
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (add.trim()) set(null, add); }}><input className="input sx-search" aria-label={t("New memory")} placeholder={t("Add a memory")} value={add} onChange={(e) => setAdd(e.target.value)} /><button className="btn btn--secondary btn--sm" disabled={!add.trim()}>{t("Add")}</button></form>
    </>
  );
}

function Dirs({ label, hint, list, set, onError }: { label: string; hint: string; list: string[]; set: (l: string[]) => void; onError: (m: string) => void }) {
  return (
    <div className="stack" style={{ gap: 8 }}><b style={{ fontSize: 13 }}>{label}</b><span className="small">{hint}</span>
      {list.map((d) => <div key={d} className="bt-mem"><span className="mono" style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{d}</span><button className="btn btn--ghost btn--sm" aria-label={t("Remove {d}", { d: d })} onClick={() => set(list.filter((x) => x !== d))}>{t("Remove")}</button></div>)}
      <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => pick("folder", label).then((p) => { if (p && !list.includes(p)) set([...list, p]); }).catch((e) => onError(failed(t("choose a folder"), e)))}>{t("Add a folder…")}</button></div>
  );
}

/** H3: read-aloud is a choice of this Mac's viewer, kept in the page (off by default); dictation is macOS's own. */
function VoiceSec() {
  const [v, setV] = useState<Voice>(voicePref);
  const voices = useVoices();
  const set = (n: Partial<Voice>) => setV(voicePref({ ...v, ...n }));
  return (
    <>
      <span className="small">{t("Dictate: the microphone button next to the message box starts macOS dictation. Your words are typed into the box, not sent.")}</span>
      {!canSpeak() ? <span className="small">{t("Reading aloud is not available here.")}</span> : <>
        <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={v.on} onChange={(e) => set({ on: e.target.checked })} />{t("Read replies aloud on request (adds Read aloud to each reply)")}</label>
        {v.on && <>
          <label className="field">{t("Voice")}<select className="input" value={v.voice} onChange={(e) => set({ voice: e.target.value })}><option value="">{t("System voice")}</option>{voices.map((x) => <option key={x.voiceURI} value={x.voiceURI}>{x.name} · {x.lang}</option>)}</select></label>
          <label className="field">{t("Speed")}{" "}{v.rate.toFixed(1)}×<input type="range" min={0.5} max={2} step={0.1} value={v.rate} onChange={(e) => set({ rate: Number(e.target.value) })} /></label>
          <div className="row"><button className="btn btn--secondary btn--sm" onClick={() => speak(t("This is how replies will sound."))}>{t("Try it")}</button><button className="btn btn--ghost btn--sm" onClick={hush}>{t("Stop")}</button></div>
        </>}
      </>}
    </>
  );
}

type Files = { copy: string | null; changes: string[]; attachments: [string, number][]; chats: number; chat_bytes: number };
function FilesSec({ b, onError }: { b: BotInfo; onError: (m: string) => void }) {
  const [f, setF] = useState<Files | null>(null);
  const load = () => invoke<Files>("bot_files", { slug: b.slug }).then(setF).catch((e) => onError(failed(t("list its files"), e)));
  useEffect(() => { load(); }, [b.slug, b.last_at]);
  const reveal = (what: string) => invoke("bot_reveal", { slug: b.slug, what }).catch((e) => onError(failed(t("open Finder"), e)));
  if (!f) return <p className="small">{t("Loading…")}</p>;
  return (
    <>
      <b style={{ fontSize: 13 }}>{t("Its copy of the repo")}</b>
      {f.copy ? <><span className="mono" style={{ overflowWrap: "anywhere" }}>{f.copy}</span><span className="small">{f.changes.length ? `${f.changes.length} changed: ${f.changes.slice(0, 6).join(", ")}${f.changes.length > 6 ? "…" : ""}` : t("No changes.")}</span><button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => reveal("copy")}>{t("Show in Finder")}</button></> : <span className="small">{t("Made when the bot first starts.")}</span>}
      <b style={{ fontSize: 13 }}>{t("Attachments")}</b>
      {!f.attachments.length && <span className="small">{t("None. Attach files from the message box.")}</span>}
      {f.attachments.map(([n, size]) => <div key={n} className="bt-mem"><button className="btn btn--ghost btn--sm sx-trunc" style={{ flex: 1, minWidth: 0, justifyContent: "flex-start" }} title={t("Show in Finder")} onClick={() => reveal(n)}>{n}</button><span className="small">{bytes(size)}</span><button className="btn btn--ghost btn--sm" aria-label={t("Move {n} to the Trash", { n: n })} onClick={() => invoke("bot_attachment_remove", { slug: b.slug, name: n }).then(load, (e) => onError(failed(t("remove the file"), e)))}>{t("Remove")}</button></div>)}
      <span className="small">{t("Chats: {chats}, {bytes}.", { chats: f.chats, bytes: bytes(f.chat_bytes) })}</span>
    </>
  );
}

function Skills({ b, f, set, onError }: { b: BotInfo; f: Bot; set: (b: Bot) => void; onError: (m: string) => void }) {
  const [list, setList] = useState<[string, string][] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => { invoke<[string, string][]>("bot_skills", { slug: b.slug }).then(setList).catch((e) => onError(failed(t("list skills"), e))); }, [b.slug]);
  if (!list) return <p className="small">{t("Loading…")}</p>;
  if (!list.length) return <p className="small">{t("No Claude Code skills are installed.")}</p>;
  const shown = list.filter(([n, w]) => (n + w).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <p className="small">{t("Claude Code skills on this Mac. Switch off what this bot should not use.")}</p>
      {list.length > 8 && <input className="input sx-search" type="search" aria-label={t("Search skills")} placeholder={t("Search skills")} value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="stack" style={{ gap: 4, maxHeight: 260, overflow: "auto" }}>{shown.map(([n, where]) => <label key={n} className="row" style={{ gap: 8, minHeight: 28 }}><input type="checkbox" checked={!f.skills_off.includes(n)} onChange={(e) => set({ ...f, skills_off: e.target.checked ? f.skills_off.filter((x) => x !== n) : [...f.skills_off, n] })} /><span className="sx-trunc" style={{ flex: 1 }}>{n}</span><span className="small">{where}</span></label>)}</div>
    </>
  );
}

/** Bot settings, beside the chat. Switches are saved with Save; memories and files at once. */
export function Settings({ b, onTable, onClose, onRefresh, onError }: { b: BotInfo; onTable: (t: TableRef) => void; onClose: () => void; onRefresh: () => void; onError: (m: string) => void }) {
  const [f, setF] = useState<Bot>(() => botOf(b));
  const [notGit, setNotGit] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sure, setSure] = useState<"history" | "chat" | null>(null);
  const dirty = FIELDS.some((k) => JSON.stringify(f[k]) !== JSON.stringify(b[k]));
  const set = (n: Bot) => { setSaved(false); setF(n); };
  async function save() {
    setNotGit(null);
    try { await invoke("bot_save", { bot: { ...f, pinned: b.pinned }, memory: null, create: false }); setSaved(true); onRefresh(); } catch (e) { const p = notGitPath(e); if (p) setNotGit(p); else onError(failed(t("save the bot"), e)); }
  }
  // Saving turns picked folders into real paths: take what was saved.
  useEffect(() => { if (saved) setF(botOf(b)); }, [JSON.stringify(botOf(b))]);
  const run = (cmd: string, what: string) => { setSure(null); invoke(cmd, { slug: b.slug }).then(onRefresh, (e) => onError(failed(what, e))); };
  const mode = MODES.find(([k]) => k === f.mode) ?? MODES[0];
  return (
    <aside className="bt-panel" aria-label={t("Settings of {name}", { name: b.name })}>
      <header className="row bt-panelhead"><h2>{t("Settings")}</h2><button className="btn--icon" style={{ marginLeft: "auto" }} aria-label={t("Close settings")} onClick={onClose}>{icons.close}</button></header>
      <div className="bt-panelbody">
        <Sec title={t("Identity")} open><Identity b={f} set={set} /><span className="mono">~/Rinne/bots/{b.slug}</span></Sec>
        <Sec title={t("Model and effort")}><ModelEffort b={f} set={set} backup /></Sec>
        <Sec title={t("Instructions")}><label className="field">{t("What it helps with")}<textarea className="textarea" rows={8} value={f.job} onChange={(e) => set({ ...f, job: e.target.value })} /></label><span className="small">{t("Kept in bot.md. A chat keeps the instructions it began with: new ones apply from the next new chat.")}</span><button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => invoke("bot_reveal", { slug: b.slug, what: "bot" }).catch((e) => onError(failed(t("open Finder"), e)))}>{t("Show bot.md in Finder")}</button></Sec>
        <Sec title={t("Memories")}><Memories b={b} onError={onError} /></Sec>
        <Sec title={t("Skills")}><TaughtList slug={b.slug} onError={onError} /><Skills b={b} f={f} set={set} onError={onError} /></Sec>
        <Sec title={t("Tables")}><TableList bot={b.slug} onOpen={onTable} onError={onError} /></Sec>
        <Sec title={t("Files")}><FilesSec b={b} onError={onError} /></Sec>
        <Sec title={t("Routines")}><BotRoutines bot={b.slug} onError={onError} /></Sec>
        <Sec title={t("Permissions")}>
          <label className="field">{t("Permission mode")}<select className="input" value={f.mode} onChange={(e) => set({ ...f, mode: e.target.value })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><span className="small" style={{ fontWeight: 400 }}>{mode[2]} {" "}{t("In every mode, anything that leaves its copy waits for you.")}</span></label>
          <Tools b={f} set={set} />
        </Sec>
        <Sec title={t("Folders")}>
          <Dirs label={t("Also allowed")} hint={t("Claude Code may read and search these. Writing there still waits for you. It asks once when the bot starts.")} list={f.add_dirs} set={(l) => set({ ...f, add_dirs: l })} onError={onError} />
          <Dirs label={t("Excluded")} hint={t("Its file tools are refused here. Shell commands can still name them, and wait for you as always.")} list={f.deny_dirs} set={(l) => set({ ...f, deny_dirs: l })} onError={onError} />
        </Sec>
        <Sec title={t("Voice")}><VoiceSec /></Sec>
        <Sec title={t("Notices")}>
          <label className="field">{t("Notify me about")}<select className="input" value={f.notify} onChange={(e) => set({ ...f, notify: e.target.value })}><option value="">{t("Everything")}</option><option value="needs">{t("Only when it needs me")}</option><option value="none">{t("Nothing")}</option></select></label>
          {b.muted && <span className="small">{t("This bot is muted in the list, so it sends no notices now.")}</span>}
        </Sec>
        <Sec title={t("Advanced")}>
          <label className="field">{t("While it works, a new message")}<select className="input" value={f.when_busy} onChange={(e) => set({ ...f, when_busy: e.target.value })}><option value="">{t("Waits until the turn ends")}</option><option value="interrupt">{t("Stops it and is sent now")}</option></select></label>
          <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={f.plan_first} onChange={(e) => set({ ...f, plan_first: e.target.checked })} />{t("Show a plan first, then wait for my go")}</label>
          <label className="field">{t("Repo")}<input className="input mono" value={f.repo} onChange={(e) => set({ ...f, repo: e.target.value })} /></label>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}><button className="btn btn--secondary btn--sm" onClick={() => setSure("chat")}>{t("New chat")}</button><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={() => setSure("history")}>{t("Delete chat history…")}</button></div>
          <ExportBot b={b} onError={onError} />
        </Sec>
        {notGit && <NotGit path={notGit} onDone={save} onCancel={() => setNotGit(null)} onError={onError} />}
      </div>
      {(dirty || saved) && <footer className="bt-panelfoot">
        {dirty ? <><span className="small">{t("Not saved yet")}</span><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => setF(botOf(b))}>{t("Undo")}</button><button className="btn btn--primary btn--sm" onClick={save}>{t("Save")}</button></>
          : <><span className="small">{b.state === "live" ? t("Saved. Applies when the bot next starts.") : t("Saved.")}</span>{b.state === "live" && <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={() => { setSaved(false); run("bot_start", t("restart the bot")); }}>{t("Restart now")}</button>}</>}
      </footer>}
      {sure === "history" && <Confirm title={t("Delete chat history?")} action={t("Move to Trash")} onNo={() => setSure(null)} onYes={() => run("bot_history_delete", t("delete the history"))} body={<span>{t("Every chat of")}{" "}{b.name} {b.state === "live" ? t("except the one running now ") : ""}{t("goes to the Trash. Its memories and files stay.")}</span>} />}
      {sure === "chat" && <Confirm title={t("Start a new chat?")} action={t("New chat")} onNo={() => setSure(null)} onYes={() => run("bot_new_chat", t("start a new chat"))} body={<span>{b.activity === "working" ? t("What it is doing now stops. ") : ""}{t("This chat stays in the list, and you can carry on with it later.")}</span>} />}
    </aside>
  );
}
