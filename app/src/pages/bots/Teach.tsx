// H6: turn a finished chat into a skill for this bot. The draft is shown and edited before anything is saved.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import { t } from "../../i18n";

const nameOf = (text: string) => (text.match(/^name:\s*(.+)$/m)?.[1] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** From the chat's More menu: draft, read, edit, save into the bot's own skills/. */
export function Teach({ slug, chat, botName, onClose, onError }: { slug: string; chat: string | null; botName: string; onClose: () => void; onError: (m: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [why, setWhy] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    invoke<string>("bot_teach_draft", { slug, chat }).then((t) => { setText(t); setName(nameOf(t)); }, (e) => setWhy(String(e)));
  }, []);
  const save = () => invoke<string>("bot_teach_save", { slug, name, text }).then(setSaved, (e) => onError(failed(t("save the skill"), e)));
  return (
    <form className="bt-chats card bt-teach" role="dialog" aria-label={t("Teach a skill")} onSubmit={(e) => { e.preventDefault(); if (text?.trim() && name) save(); }}>
      <b>{t("Teach {botName} a skill from this chat", { botName: botName })}</b>
      {saved ? <>
        <span className="small" role="status">{t("Saved as {saved}. {botName} uses it from its next new chat. Find it under Skills in its settings.", { saved: saved, botName: botName })}</span>
        <div className="row"><button type="button" className="btn btn--primary btn--sm" onClick={onClose}>{t("Done")}</button></div>
      </> : why ? <>
        <span className="small" role="alert">{t("The draft could not be written. {why}", { why: why })}</span>
        <div className="row"><button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{t("Close")}</button></div>
      </> : text == null ? <span className="small" aria-busy="true">{t("Writing a draft from the chat… This takes up to a minute; it uses no tools and changes nothing.")}</span> : <>
        <span className="small">{t("Read it and change what is wrong. Nothing is saved until you press Save.")}</span>
        <label className="field">{t("Name")}<input className="input mono" value={name} maxLength={60} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} /></label>
        <textarea className="textarea mono" rows={14} aria-label={t("Skill")} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row"><button className="btn btn--primary btn--sm" disabled={!text.trim() || !name}>{t("Save skill")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{t("Cancel")}</button></div>
      </>}
    </form>
  );
}

/** In the bot's settings: the skills it was taught, to read, change or move to the Trash. */
export function TaughtList({ slug, onError }: { slug: string; onError: (m: string) => void }) {
  const [list, setList] = useState<{ name: string; text: string }[] | null>(null);
  const [edit, setEdit] = useState<{ name: string; text: string } | null>(null);
  const load = () => invoke<{ name: string; text: string }[]>("bot_taught", { slug }).then(setList).catch((e) => onError(failed(t("list taught skills"), e)));
  useEffect(() => { load(); }, [slug]);
  if (!list) return null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <b style={{ fontSize: 13 }}>{t("Taught from chats")}</b>
      {!list.length && <span className="small">{t("None yet. In a chat, choose More → Teach a skill.")}</span>}
      {list.map((s) => edit?.name === s.name ? (
        <form key={s.name} className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); invoke("bot_teach_save", { slug, name: s.name, text: edit.text }).then(() => { setEdit(null); load(); }, (x) => onError(failed(t("save the skill"), x))); }}>
          <textarea className="textarea mono" rows={10} aria-label={t("Skill {name}", { name: s.name })} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          <div className="row"><button className="btn btn--primary btn--sm" disabled={!edit.text.trim()}>{t("Save")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEdit(null)}>{t("Cancel")}</button></div>
        </form>
      ) : (
        <div key={s.name} className="bt-mem"><span className="mono sx-trunc" style={{ flex: 1 }}>{s.name}</span><button className="btn btn--ghost btn--sm" onClick={() => setEdit(s)}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" aria-label={t("Move {name} to the Trash", { name: s.name })} onClick={() => invoke("bot_taught_delete", { slug, name: s.name }).then(load, (e) => onError(failed(t("remove the skill"), e)))}>{t("Remove")}</button></div>
      ))}
    </div>
  );
}
