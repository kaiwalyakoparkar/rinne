import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../shell/nav";
import { usePending } from "./Inbox";
import { Chat, panelPref, RunFocus } from "./bots/Chat";
import { ChannelForm, ChannelPage } from "./bots/Channels";
import { Roster } from "./bots/Roster";
import { Settings } from "./bots/Settings";
import { TablePage } from "./bots/Tables";
import { TableRef } from "./bots/table";
import { BotInfo, botStatus, Channel, listBots } from "./bots/types";
import { t } from "../i18n";

export { NewBot } from "./bots/Form";
export { Avatar } from "./bots/face";
export { botStatus, listBots, mayNotify } from "./bots/types";
export type { Bot, BotInfo } from "./bots/types";

// The last list, so that picking another bot (a new route) does not flash an empty page.
let last: { bots: BotInfo[]; folders: string[]; channels: Channel[] } | null = null;

/** B1–B7 · Bots */
export function Bots({ bot, channel: opened, focus, onError, onChanged }: { bot?: string; channel?: string; focus?: RunFocus; onError: (m: string) => void; onChanged: () => void }) {
  const go = useNav();
  const pending = usePending();
  const [data, setData] = useState(last);
  const [channel, setChannel] = useState<string | null>(opened ?? null); // "" = new channel
  const [panel, setPanel] = useState(panelPref);
  const [table, setTable] = useState<TableRef | null>(null);
  const refresh = () => Promise.all([listBots(), invoke<string[]>("bot_folders"), invoke<Channel[]>("channel_list")])
    .then(([bots, folders, channels]) => { last = { bots, folders, channels }; setData(last); }).catch((e) => onError(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, []);
  useEffect(() => { const f = () => setTimeout(refresh, 800); window.addEventListener("rinne-trusted", f); return () => window.removeEventListener("rinne-trusted", f); }, []);
  useEffect(() => { const f = () => setPanel(true); window.addEventListener("bot-edit", f); return () => window.removeEventListener("bot-edit", f); }, []);
  const show = (on: boolean) => { setPanel(on); panelPref(on); };

  const bots = data?.bots ?? null;
  const waitingFor = (b: BotInfo) => pending.filter((p) => !!b.terminal && p.session === b.terminal);
  if (bots && !bots.length) {
    return (
      <div className="main--centered" style={{ flex: 1 }}><div><section className="card empty" style={{ padding: 64 }}>
        <h1 style={{ color: "var(--ink)" }}>{t("No bots yet")}</h1>
        <p>{t("A bot does one repeat job in its own copy of your repo, and asks before anything leaves it. Press Create your first bot to set one up.")}</p>
        <button className="btn btn--primary" onClick={() => go({ page: "newbot" })}>{t("Create your first bot")}</button>
      </section></div></div>
    );
  }
  const sel = bots?.find((b) => b.slug === bot) ?? bots?.find((b) => b.pinned && !b.hidden) ?? bots?.find((b) => !b.hidden) ?? bots?.[0];
  const changed = () => { refresh(); onChanged(); };
  return (
    <div className="bt">
      <Roster bots={bots} folders={data?.folders ?? []} channels={data?.channels ?? []} sel={sel?.slug} channel={channel} waitingFor={waitingFor} onChannel={(c) => { setTable(null); setChannel(c); }} onTable={(t) => { setChannel(null); setTable(t); }} onRefresh={changed} onDeleted={(s) => { changed(); if (s === sel?.slug) go({ page: "bots" }); }} onError={onError} />
      {!bots && <div className="main" style={{ flex: 1 }}><p className="sub">{t("Loading bots…")}</p></div>}
      {bots && channel === "" && <ChannelForm bots={bots} onCancel={() => setChannel(null)} onDone={(s) => { changed(); setChannel(s); }} onError={onError} />}
      {bots && channel && <ChannelPage key={channel} slug={channel} bots={bots} onChanged={changed} onGone={() => { setChannel(null); changed(); }} onError={onError} />}
      {bots && table && <TablePage key={table.bot + table.id} at={table} bots={bots} onClose={() => setTable(null)} onError={onError} />}
      {sel && channel == null && !table && (
        <div className="bt-main">
          <Chat key={sel.slug} b={sel} focus={sel.slug === bot ? focus : undefined} status={botStatus(sel, waitingFor(sel).length > 0)} waiting={waitingFor(sel)} panel={panel} onPanel={() => show(!panel)} onRefresh={refresh} onError={onError} />
          {panel && <Settings key={sel.slug} b={sel} onTable={setTable} onClose={() => show(false)} onRefresh={changed} onError={onError} />}
        </div>
      )}
    </div>
  );
}
