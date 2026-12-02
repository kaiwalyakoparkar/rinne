// H5: export a bot to one file; import one with a preview of everything it adds.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChooseButton } from "../../pick";
import { failed } from "../../api";
import { useNav } from "../../shell/nav";
import { Avatar } from "./face";
import { modelName, NotGit, notGitPath } from "./Form";
import { Bot, BotInfo } from "./types";
import { Table, TableSummary } from "./table";
import { t, t as tr } from "../../i18n";

type Routine = { name: string; prompt: string; when: { kind: string } };
type Pack = { bot: Bot; memory: string; tables: Table[]; routines: Routine[]; skills: [string, string][] };
type Preview = { token: string; pack: Pack; name_free: boolean };

/** In the bot's settings: choose the tables to take along, then save the file. */
export function ExportBot({ b, onError }: { b: BotInfo; onError: (m: string) => void }) {
  const [list, setList] = useState<TableSummary[] | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  if (!list) return <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => invoke<TableSummary[]>("table_list", { bot: b.slug }).then(setList, (e) => onError(failed(t("list its tables"), e)))}>{t("Export bot…")}</button>;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="small">{t("One file with its name, look, instructions, memories, routines and taught skills. Never its chats, attachments or this Mac’s folders.")}</span>
      {list.length > 0 && <fieldset className="field stack bt-fieldset"><legend>{t("Tables to include")}</legend>{list.map((t) => <label key={t.id} className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={pick.includes(t.id)} onChange={(e) => setPick(e.target.checked ? [...pick, t.id] : pick.filter((x) => x !== t.id))} />{t.name} <span className="small">{tr("({rows} rows)", { rows: t.rows })}</span></label>)}</fieldset>}
      <div className="row"><button className="btn btn--primary btn--sm" onClick={() => invoke<boolean>("bot_export", { slug: b.slug, tables: pick }).then((ok) => { if (ok) setDone(true); }, (e) => onError(failed(t("export the bot"), e)))}>{t("Save file…")}</button><button className="btn btn--ghost btn--sm" onClick={() => { setList(null); setDone(false); }}>{t("Close")}</button>{done && <span className="small" role="status">{t("Saved.")}</span>}</div>
    </div>
  );
}

const WHEN: Record<string, string> = { every: t("every few minutes"), hourly: "hourly", daily: "daily", weekdays: t("on weekdays"), weekly: "weekly", manual: t("by hand") };

/** Opens macOS's file dialog, then shows what the file would add before anything is written. */
export function ImportBot({ onClose, onDone, onError }: { onClose: () => void; onDone: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [p, setP] = useState<Preview | null>(null);
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [notGit, setNotGit] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    invoke<Preview | null>("bot_import_pick").then((x) => { if (!x) return onClose(); setP(x); setName(x.name_free ? x.pack.bot.name : `${x.pack.bot.name} 2`); }, (e) => { onError(failed(t("open the file"), e)); onClose(); });
  }, []);
  useEffect(() => { const d = ref.current; if (p && d && !d.open) d.showModal(); }, [p]);
  if (!p) return null;
  const k = p.pack;
  async function add() {
    setBusy(true); setNotGit(null);
    try {
      const r = await invoke<{ slug: string; routines: Routine[] }>("bot_import", { token: p!.token, name, repo });
      const bad: string[] = [];
      for (const s of r.routines) await invoke("schedule_save", { schedule: s }).catch((e) => bad.push(`${s.name}: ${String(e)}`));
      if (bad.length) onError(t("The bot was added, but these routines were not: {join}", { join: bad.join("; ") }));
      onDone();
      go({ page: "bots", bot: r.slug });
      onClose();
    } catch (e) { const g = notGitPath(e); if (g) setNotGit(g); else onError(failed(t("add the bot"), e)); } finally { setBusy(false); }
  }
  const memories = k.memory.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
  return (
    <dialog ref={ref} className="card card--pad bt-dialog bt-import" aria-label={t("Import a bot")} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="row" style={{ gap: 12 }}><Avatar b={{ ...k.bot, name: name || k.bot.name }} size={40} /><div className="sx-text"><h2>{t("Import {name}", { name: k.bot.name })}</h2><span className="small">{k.bot.role}</span></div></div>
      <div className="stack bt-import-body">
        <label className="field">{t("Name")}<input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field">{t("Repo it works on")}<div className="row" style={{ gap: 8 }}><input className="input mono" style={{ flex: 1, minWidth: 0 }} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="/path/to/repo" /><ChooseButton kind="folder" title={t("Choose the bot's repository")} onPick={setRepo} /></div></label>
        {notGit && <NotGit path={notGit} onDone={add} onCancel={() => setNotGit(null)} onError={onError} />}
        <b>{t("It adds")}</b>
        <ul className="small bt-import-list">
          <li>{t("Instructions:")}{" "}{k.bot.job.slice(0, 160)}{k.bot.job.length > 160 ? "…" : ""}</li>
          <li>{t("Model:")}{" "}{modelName(k.bot.model)}{k.bot.effort ? t(", effort {effort}", { effort: k.bot.effort }) : ""}</li>
          <li>{memories.length === 1 ? t("1 memory") : t("{n} memories", { n: memories.length })}{memories.length ? `: ${memories.slice(0, 3).map((m) => m.replace(/^- /, "")).join(" · ")}${memories.length > 3 ? " …" : ""}` : ""}</li>
          <li>{k.tables.length ? t("Tables: {join}", { join: k.tables.map((t) => tr("{name} ({length} rows)", { name: t.name, length: t.rows.length })).join(", ") }) : t("No tables")}</li>
          <li>{k.routines.length ? t("Routines, switched off: {join}", { join: k.routines.map((r) => `${r.name} (${WHEN[r.when.kind] ?? r.when.kind})`).join(", ") }) : t("No routines")}</li>
          <li>{k.skills.length ? t("Taught skills: {join}", { join: k.skills.map((s) => s[0]).join(", ") }) : t("No taught skills")}</li>
        </ul>
        <b>{t("Permissions start at the safest")}</b>
        <span className="small">{t("Plan first, and it shows a plan before it changes anything. No shell, no web, no extra folders. Every table change and every write outside its copy waits for you. Routines are off until you switch them on. Change any of this in its settings.")}</span>
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost btn--sm" onClick={onClose}>{t("Cancel")}</button><button className="btn btn--primary btn--sm" disabled={busy || !name.trim() || !repo.trim()} onClick={add}>{t("Add bot")}</button></div>
    </dialog>
  );
}
