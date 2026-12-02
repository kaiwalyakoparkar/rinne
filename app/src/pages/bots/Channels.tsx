import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { failed } from "../../api";
import { Avatar } from "./face";
import { Md } from "./Markdown";
import { Confirm } from "./Roster";
import { BotInfo, botStatus, Channel, ChannelView, dayOf, timeOf } from "./types";
import { oneAtATime } from "./send";
import { t } from "../../i18n";

export function ChannelForm({ bots, channel, onDone, onCancel, onError }: { bots: BotInfo[]; channel?: Channel; onDone: (slug: string) => void; onCancel: () => void; onError: (m: string) => void }) {
  const [name, setName] = useState(channel?.name ?? "");
  const [sel, setSel] = useState<string[]>(channel?.bots ?? []);
  const save = () => invoke<string>("channel_save", { channel: { slug: channel?.slug ?? "", name, bots: sel } }).then(onDone, (e) => onError(failed(t("save the channel"), e)));
  return (
    <div className="scroll"><div className="main--centered"><form className="stack" style={{ maxWidth: 560, gap: 24 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h1>{channel ? t("Edit channel") : t("New channel")}</h1>
      <p className="sub">{t("A group chat with several bots. They answer when you write @name, or @all for each in turn.")}</p>
      <label className="field">{t("Name")}<input className="input" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Release room")} /></label>
      <fieldset className="field bt-fieldset stack"><legend>{t("Bots")}</legend>
        {bots.map((b) => <label key={b.slug} className="row" style={{ fontWeight: 500 }}><input type="checkbox" checked={sel.includes(b.slug)} onChange={(e) => setSel(e.target.checked ? [...sel, b.slug] : sel.filter((s) => s !== b.slug))} /><Avatar b={b} size={24} />{b.name}<span className="mono">@{b.slug}</span></label>)}
        {!bots.length && <span className="small">{t("Create a bot first.")}</span>}
      </fieldset>
      <div className="row" style={{ justifyContent: "flex-end" }}><button type="button" className="btn btn--ghost" onClick={onCancel}>{t("Cancel")}</button><button className="btn btn--primary" disabled={!name.trim() || !sel.length}>{channel ? t("Save") : t("Create channel")}</button></div>
    </form></div></div>
  );
}

export function ChannelPage({ slug, bots, onChanged, onGone, onError }: { slug: string; bots: BotInfo[]; onChanged: () => void; onGone: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [v, setV] = useState<ChannelView | null>(null);
  const [text, setText] = useState("");
  const [panel, setPanel] = useState(false);
  const [memory, setMemory] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef(true);
  const once = useRef(oneAtATime()).current;
  const load = () => invoke<ChannelView>("channel_open", { slug }).then(setV).catch((e) => onError(failed(t("open the channel"), e)));
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [slug]);
  useEffect(() => { if (bottom.current) box.current?.scrollTo({ top: box.current.scrollHeight }); }, [v?.messages.length, v?.running?.bot]);
  if (!v) return <div className="main" style={{ flex: 1 }}><p className="sub">{t("Loading channel…")}</p></div>;
  if (edit) return <ChannelForm bots={bots} channel={v.channel} onCancel={() => setEdit(false)} onDone={() => { setEdit(false); load(); onChanged(); }} onError={onError} />;
  const bot = (s: string) => bots.find((b) => b.slug === s);
  const name = (s: string) => bot(s)?.name ?? s;
  const mention = (s: string) => { setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${s} `); area.current?.focus(); };
  // One post at a time; the box empties at once and gets the words back if it fails.
  const send = () => once(async () => {
    const t = text.trim(); if (!t) return;
    setText(""); bottom.current = true;
    try { await invoke("channel_post", { slug, text: t }); load(); } catch (e) { setText((x) => (x.trim() ? `${t}\n${x}` : t)); onError(failed("post", e)); }
  });
  const running = v.running && bot(v.running.bot);
  const stuck = running && botStatus(running, false) === "needs";
  let last = "";
  return (
    <div className="bt-main">
      <div className="bt-chat">
        <header className="bt-head"><span className="bt-hash" aria-hidden="true">#</span><div className="sx-text"><b style={{ fontSize: 16 }}>{v.channel.name}</b><span className="small sx-trunc">{v.channel.bots.map(name).join(", ")}</span></div>
          <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
            {v.running && <button className="btn btn--secondary btn--sm" onClick={() => invoke("channel_stop", { slug }).then(load)}>{t("Stop")}</button>}
            <button className="btn btn--ghost btn--sm" onClick={() => setEdit(true)}>{t("Edit")}</button>
            <button className="btn--icon" aria-label={t("Channel notes")} title={t("Channel notes")} aria-pressed={panel} onClick={() => setPanel(!panel)}>{icons.files}</button>
          </div></header>
        <div className="scroll" ref={box} onScroll={(e) => { const t = e.currentTarget; bottom.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60; }} style={{ background: "var(--canvas)" }}>
          <div className="bt-thread">
            {!v.messages.length && <div className="empty"><h2 style={{ color: "var(--ink)" }}>{t("No messages yet")}</h2><p>{t("Write @name to ask one bot, or @all to ask each in turn. A message without a name is a note nobody answers.")}</p></div>}
            {v.messages.map((m) => {
              const d = dayOf(m.at_ms); const sep = d !== last; last = d;
              return <div key={m.id} style={{ display: "contents" }}>
                {sep && <div role="separator" className="bt-day">{d}</div>}
                {m.from === "you" ? <div className="bt-you">{m.text}<span className="bt-time">{timeOf(m.at_ms)}</span></div>
                  : m.from === "" ? <div className="small" style={{ textAlign: "center" }}>{m.text}</div>
                  : <div className="bt-them"><Avatar b={bot(m.from) ?? { name: m.from, colour: "grey" }} size={28} /><div style={{ flex: 1, minWidth: 0 }}><span className="row" style={{ gap: 8 }}><b>{name(m.from)}</b><span className="bt-time">{timeOf(m.at_ms)}</span>{m.hop > 0 && <span className="chip chip--neutral" title={t("Started by another bot's mention")}>{t("hand-off {hop} of {max_hops}", { hop: m.hop, max_hops: v.max_hops })}</span>}</span><Md text={m.text} /></div></div>}
              </div>;
            })}
            {v.running && <div className="small row" style={{ gap: 8 }}><span className="dot live-dot" style={{ background: "var(--accent)" }} />{name(v.running.bot)} {stuck ? t("waits for you") : t("is answering")}{v.running.hops > 0 ? t(" · {hops} of {max_hops} hand-offs", { hops: v.running.hops, max_hops: v.max_hops }) : ""}…{stuck && <button className="btn btn--ghost btn--sm" onClick={() => go({ page: "bots", bot: v.running!.bot })}>{t("Open {name}", { name: name(v.running.bot) })}</button>}</div>}
          </div>
        </div>
        <form className="bt-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>{v.channel.bots.map((s) => <button key={s} type="button" className="btn btn--ghost btn--sm" onClick={() => mention(s)}>@{s}</button>)}{v.channel.bots.length > 1 && <button type="button" className="btn btn--ghost btn--sm" onClick={() => mention("all")}>@all</button>}</div>
          <div className="row" style={{ gap: 8, alignItems: "flex-end" }}><textarea ref={area} className="textarea" rows={2} aria-label={t("Message {name}", { name: v.channel.name })} placeholder={t("Message #{name}", { name: v.channel.name })} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} /><button className="btn btn--primary btn--sm" disabled={!text.trim()}>{t("Send")}</button></div>
        </form>
      </div>
      {panel && <aside className="bt-panel" aria-label={t("Channel notes")}><header className="row bt-panelhead"><h2>{t("Channel notes")}</h2><button className="btn--icon" style={{ marginLeft: "auto" }} aria-label={t("Close channel notes")} onClick={() => setPanel(false)}>{icons.close}</button></header>
        <div className="bt-panelbody"><p className="small">{t("Every bot reads these with each message here. Kept in ~/Rinne/channels/{slug}/memory.md.", { slug: slug })}</p>
          <textarea className="textarea" rows={10} aria-label={t("Channel notes")} value={memory ?? v.memory} onChange={(e) => setMemory(e.target.value)} />
          <button className="btn btn--primary btn--sm" style={{ alignSelf: "flex-start" }} disabled={memory == null || memory === v.memory} onClick={() => invoke("channel_memory_set", { slug, text: memory }).then(() => { setMemory(null); load(); }, (e) => onError(failed(t("save the notes"), e)))}>{t("Save notes")}</button>
          <hr style={{ width: "100%", border: 0, borderTop: "1px solid var(--line)" }} />
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start", color: "var(--danger)" }} onClick={() => setDel(true)}>{t("Delete channel…")}</button></div></aside>}
      {del && <Confirm title={t("Delete #{name}?", { name: v.channel.name })} action={t("Move to Trash")} onNo={() => setDel(false)} onYes={() => { setDel(false); invoke("channel_delete", { slug }).then(onGone, (e) => onError(failed(t("delete the channel"), e))); }} body={<span>{t("Its messages and notes go to the Trash. The bots stay, and their own chats keep what was said to them here.")}</span>} />}
    </div>
  );
}
