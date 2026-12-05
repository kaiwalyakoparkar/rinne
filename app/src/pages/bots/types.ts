import { invoke } from "@tauri-apps/api/core";
import { agentStatus, Status } from "../../status";
import { Item } from "./rows";
import { t } from "../../i18n";

export type Bot = {
  slug: string; name: string; role: string; colour: string; repo: string; model: string; tools: string[]; job: string; effort: string; pinned: boolean;
  face: string; backup_model: string; mode: string; add_dirs: string[]; deny_dirs: string[]; skills_off: string[]; when_busy: string; plan_first: boolean; notify: string;
};
export type BotInfo = Bot & {
  memory: string; workspace: string | null; terminal: string | null; state: string | null; activity: string | null; copy: string | null;
  folder: string; muted: boolean; hidden: boolean; stopped: boolean; unread: boolean; last: string; last_at: string; asking: boolean; folder_ask: string | null; queued: number;
};
export type Question = { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] };
export type Asking = { id: string; questions: Question[]; plan: string | null };
export type Queued = { id: string; text: string; schedule?: string; separate?: boolean };
export type ChatView = {
  stamp: string; id: string; current: boolean; title: string; items: Item[]; model: string; used: number; window: number; asking: Asking | null; limit: string | null;
  model_now: string; reactions: Record<string, string[]>; pins: string[]; hidden: string[]; queue: Queued[];
};
export type ChatRow = { id: string; title: string; archived: boolean; at_ms: number; size: number; current: boolean; resumable: boolean; hits: [string, string][] };
export type Channel = { slug: string; name: string; bots: string[] };
export type ChannelMessage = { id: string; from: string; text: string; at_ms: number; hop: number };
export type ChannelView = { channel: Channel; messages: ChannelMessage[]; memory: string; running: { bot: string; hops: number } | null; max_hops: number };

export const EMPTY_BOT: Bot = { slug: "", name: "", role: "", colour: "gold", repo: "", model: "sonnet", tools: [], job: "", effort: "medium", pinned: false, face: "0", backup_model: "", mode: "", add_dirs: [], deny_dirs: [], skills_off: [], when_busy: "", plan_first: false, notify: "" };

export const listBots = () => invoke<BotInfo[]>("bot_list");
/** Claude asking something counts as needing you, like an approval or the folder-trust question. A bot that is not
 *  running is either one you stopped or one Rinne is starting (again): it runs by itself until you stop it. */
export const botStatus = (b: BotInfo, waiting: boolean): Status =>
  b.state === "live" ? agentStatus(b.state, b.activity, waiting || b.asking || !!b.folder_ask) : b.stopped ? "stopped" : "starting";
/** May Rinne show a macOS notice about this bot? `needs` = it waits for you; otherwise it finished. */
export const mayNotify = (b: BotInfo | undefined, needs: boolean) => !b || (!b.muted && b.notify !== "none" && (needs || b.notify !== "needs"));

export const dayOf = (at: string | number) => {
  const d = new Date(at);
  if (isNaN(+d)) return "";
  const today = new Date(), y = new Date(); y.setDate(y.getDate() - 1);
  return d.toDateString() === today.toDateString() ? t("Today") : d.toDateString() === y.toDateString() ? t("Yesterday") : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
};
export const timeOf = (at: string | number) => { const d = new Date(at); return isNaN(+d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };

/** Per-viewer conveniences only: works without storage. */
export const pref = (k: string, v?: string): string => { try { if (v != null) localStorage.setItem(k, v); return localStorage.getItem(k) ?? ""; } catch { return v ?? ""; } };
