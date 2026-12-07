import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { count, failed } from "../../api";
import { since, Status, StatusChip } from "../../status";
import { TrustCard } from "../SessionView";
import { Pending } from "../Inbox";
import { ApprovalCard, FolderCard, PlanCard, QuestionCard } from "./Ask";
import { Avatar } from "./face";
import { modelName } from "./Form";
import { Md } from "./Markdown";
import { Confirm, Menu } from "./Roster";
import { duration, Item, rowsOf } from "./rows";
import { BotInfo, ChatRow, ChatView, dayOf, pref, timeOf } from "./types";
import { hush, speak, useSpeaking, voicePref } from "./voice";
import { AttachChip, pasteFiles, SentFiles, useDrop } from "./attach";
import { bubble, oneAtATime, outgoing } from "./send";
import { Teach } from "./Teach";
import { Pick, convertIsNew } from "../harness/Pick";
import { t } from "../../i18n";
import type { ScheduleInfo, ScheduleRun } from "../Schedule";

const EMOJI = ["👍", "❤️", "🎉", "😄", "👀", "🤔", "👎", "🙏", "🔥", "✅", "❌", "⚠️", "💡", "🚀", "😕", "😂", "💯", "⏳"];
/** schedule::compose ends a schedule's prompt with this note, naming the schedule (older prompts do not); a webhook's
 * data comes after it. */
const SCHED = /\n\n\(Started by a Rinne schedule(?: ([^\s.)]+))?\.[^)]*\)/;
/** The id of the schedule that sent this message ("" for an older one), or null: you wrote it. */
const schedOf = (text: string) => { const m = SCHED.exec(text); return m ? m[1] ?? "" : null; };
const HOW: Record<string, string> = { timer: t("on time"), late: t("late"), manual: t("run by you"), webhook: t("by webhook"), github: t("from GitHub") };
/** Open the chat at a schedule's run: `run` is the time the Schedules page logged it. */
export type RunFocus = { run?: number; schedule: string };
/** A schedule's run in the chat: its marker, and the bot's reply that ended the turn. */
type Run = { id: string; mark: Item; at: number; reply?: Item };
const CHANNEL = /^\[#([^\s\]]+) [0-9a-f]{8}\]/;

/** A turn's steps: "5 steps · 1 min 4 s", opens to the list; Replay walks through them one by one. */
function Steps({ steps, working }: { steps: Item[]; working: boolean }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const ms = steps.reduce((n, s) => n + (s.step?.ms ?? 0), 0);
  const bad = steps.filter((s) => s.step?.failed).length;
  const body = (s: Item) => <div className="bt-stepbody">{s.step?.input && <pre tabIndex={0}>{s.step.input}</pre>}{s.step?.output ? <pre tabIndex={0} data-bad={s.step.failed || undefined}>{s.step.output}</pre> : <span className="small">{s.step?.ms == null ? t("No result yet.") : t("No output.")}</span>}</div>;
  const cur = at != null ? steps[at] : null;
  return (
    <div className="bt-steps">
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn--ghost btn--sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} {count(steps.length, "step")} · {working && steps.some((s) => s.step?.ms == null) ? "working" : duration(ms)}{bad > 0 && <span style={{ color: "var(--danger)" }}>{" "}{t("· {bad} failed", { bad: bad })}</span>}</button>
        {open && steps.length > 1 && <button className="btn btn--ghost btn--sm" aria-pressed={at != null} onClick={() => setAt(at == null ? 0 : null)}>{at == null ? t("Replay") : t("Show list")}</button>}
      </div>
      {open && cur && (
        <div className="bt-replay" tabIndex={0} role="group" aria-label={t("Replay")} onKeyDown={(e) => { if (e.key === "ArrowRight") setAt(Math.min(steps.length - 1, at! + 1)); if (e.key === "ArrowLeft") setAt(Math.max(0, at! - 1)); }}>
          <div className="row" style={{ gap: 8 }}><button className="btn btn--secondary btn--sm" disabled={at === 0} onClick={() => setAt(at! - 1)}>{t("Back")}</button><button className="btn btn--secondary btn--sm" disabled={at === steps.length - 1} onClick={() => setAt(at! + 1)}>{t("Next")}</button><span className="small">{t("Step {n} of {total}", { n: at! + 1, total: steps.length })}</span><span className="small" style={{ marginLeft: "auto" }}>{timeOf(cur.at)}{cur.step?.ms != null ? ` · ${duration(cur.step.ms)}` : ""}</span></div>
          <b>{cur.text}{cur.step?.failed && <span style={{ color: "var(--danger)" }}> {" "}{t("· failed")}</span>}</b>
          {body(cur)}
        </div>
      )}
      {open && !cur && <ol className="bt-steplist">{steps.map((s) => (
        <li key={s.id}><button className="bt-step" aria-expanded={detail === s.id} onClick={() => setDetail(detail === s.id ? null : s.id)}><span className="sx-trunc" style={{ flex: 1, color: s.step?.failed ? "var(--danger)" : undefined }}>{s.text}</span><span className="sx-meta">{s.step?.tool}</span><span className="sx-meta" style={{ minWidth: 64, textAlign: "right" }}>{s.step?.failed ? t("failed · ") : ""}{s.step?.ms == null ? (working ? "running" : "") : duration(s.step.ms)}</span></button>{detail === s.id && body(s)}</li>
      ))}</ol>}
    </div>
  );
}

function Message({ it, b, reactions, pinned, hit, took, mark, quote }: { it: Item; b: BotInfo; reactions: string[]; pinned: boolean; hit: boolean; took?: number; mark: (kind: string, id: string, value?: string) => void; quote: (t: string) => void }) {
  const [copied, setCopied] = useState(false);
  const ch = it.kind === "user" ? CHANNEL.exec(it.text) : null;
  if (it.kind === "bot" && it.text.trim() === "[[no-update]]") return <div className="small bt-msg" id={`m-${it.id}`} data-hit={hit || undefined} style={{ paddingLeft: 40 }}>{t("Nothing to report · {timeOf}", { timeOf: timeOf(it.at) })}</div>;
  const tools = (
    <div className="bt-tools" role="toolbar" aria-label={t("Message actions")}>
      <button title={t("Copy")} onClick={() => navigator.clipboard.writeText(it.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}>{copied ? t("Copied") : t("Copy")}</button>
      <button title={t("Quote in your reply")} onClick={() => quote(it.text)}>{t("Quote")}</button>
      <Menu label={t("React")} icon={<span aria-hidden="true">☺</span>}>{(close) => <div className="bt-emojis">{EMOJI.map((m) => <button key={m} role="menuitemcheckbox" aria-checked={reactions.includes(m)} aria-label={t("React {m}", { m: m })} className="bt-emoji" onClick={() => { close(); mark("react", it.id, m); }}>{m}</button>)}</div>}</Menu>
      <button title={pinned ? t("Unpin") : t("Pin")} aria-pressed={pinned} onClick={() => mark("pin", it.id)}>{pinned ? t("Unpin") : t("Pin")}</button>
      <button title={t("Hide here; the bot still knows it")} onClick={() => mark("hide", it.id)}>{t("Hide")}</button>
      {it.kind === "bot" && voicePref().on && <button title={t("Read this reply aloud")} onClick={() => speak(it.text)}>{t("Read aloud")}</button>}
    </div>
  );
  const foot = reactions.length > 0 && <div className="row" style={{ gap: 4, marginTop: 4 }}>{reactions.map((m) => <button key={m} className="bt-react" aria-label={t("Remove {m}", { m: m })} title={t("Only you see reactions")} onClick={() => mark("react", it.id, m)}>{m}</button>)}</div>;
  if (it.kind === "user") {
    const m = bubble(it.text, it.files);
    return (
      <div className="bt-msg bt-msg--you" id={`m-${it.id}`} data-hit={hit || undefined}>
        <div className="bt-you">{pinned && <span className="bt-pin" title={t("Pinned")}>{t("pinned")}</span>}{ch ? <details><summary>{t("From channel #")}{ch[1]}</summary><span className="small">{m.text.replace(CHANNEL, "").trim()}</span></details> : m.text}<SentFiles slug={b.slug} files={m.files} pictures={m.pictures} /><span className="bt-time">{timeOf(it.at)}</span></div>
        {foot}{tools}
      </div>
    );
  }
  return (
    <div className="bt-msg" id={`m-${it.id}`} data-hit={hit || undefined}>
      <div className="bt-them"><Avatar b={b} size={28} /><div style={{ flex: 1, minWidth: 0 }}>{pinned && <span className="bt-pin" title={t("Pinned")}>{t("pinned")}</span>}<Md text={it.text} /><span className="bt-time">{timeOf(it.at)}{took != null && t(" · replied in {d}", { d: duration(took) })}</span>{foot}</div></div>
      {tools}
    </div>
  );
}

/** A schedule's run: a marker, not a message from you. What it asked opens below it. */
function RunMark({ it, name, how, hit }: { it: Item; name: string; how?: string; hit: boolean }) {
  const asked = it.text.replace(SCHED, "").trim();
  const first = asked.split("\n")[0];
  return (
    <div className="bt-run" id={`m-${it.id}`} data-hit={hit || undefined}>
      <div className="bt-runline"><span className="bt-runtag"><span className="bt-runic" aria-hidden="true">{icons.clock}</span><b>{name}</b><span className="bt-runmeta">{how ? t("· schedule, {how} · {time}", { how, time: timeOf(it.at) }) : t("· schedule · {time}", { time: timeOf(it.at) })}</span></span></div>
      {asked && <details className="bt-asked"><summary>{t("Asked: {x}", { x: first.length > 80 ? `${first.slice(0, 80).trimEnd()}…` : first })}</summary><div className="bt-askedbody">{asked}</div></details>}
    </div>
  );
}

/** The bot is on it: from the moment you send until its reply. Counts seconds from the start of the turn. */
function Working({ b, from, step }: { b: BotInfo; from: number; step?: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  const s = `${Math.max(0, Math.round((now - from) / 1000))} s`;
  return (
    <div className="bt-them bt-working-row"><Avatar b={b} size={28} />
      <div className="bt-working" role="status" aria-label={t("{name} is working on it", { name: b.name })}>
        <span className="bt-dots" aria-hidden="true"><i /><i /><i /></span><span>{t("Working")}</span><span className="bt-el">· {s}</span>{step && <span className="bt-el bt-wstep">· {step}</span>}
      </div>
    </div>
  );
}

/** The bot's chats: search all of them, open, rename, archive, carry on. */
function Chats({ b, view, onOpen, onNew, onError }: { b: BotInfo; view: ChatView | null; onOpen: (r: ChatRow, msg?: string) => void; onNew: () => void; onError: (m: string) => void }) {
  const [rows, setRows] = useState<ChatRow[] | null>(null);
  const [q, setQ] = useState("");
  const [arch, setArch] = useState(false);
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const [past, setPast] = useState<Past[] | null>(null);
  const load = () => invoke<ChatRow[]>("bot_chats", { slug: b.slug, q }).then(setRows).catch((e) => onError(failed(t("list the chats"), e)));
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [b.slug, q]);
  const name = (r: ChatRow, n: string, archived: boolean) => invoke("bot_chat_name", { slug: b.slug, id: r.id, name: n, archived }).then(() => { setEdit(null); load(); }, (e) => onError(failed(t("change the chat"), e)));
  const shown = (rows ?? []).filter((r) => q || r.archived === arch);
  return (
    <div className="bt-chats card" role="dialog" aria-label={t("Chats")}>
      <div className="row" style={{ gap: 8 }}><input className="input sx-search" type="search" autoFocus aria-label={t("Search all chats")} placeholder={t("Search all chats")} value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn btn--secondary btn--sm" onClick={onNew}>{t("New chat")}</button></div>
      <div className="row" style={{ gap: 8 }}><div className="seg sx-seg" role="tablist"><button role="tab" aria-selected={!arch && !past} onClick={() => { setPast(null); setArch(false); }}>{t("Chats")}</button><button role="tab" aria-selected={arch && !past} onClick={() => { setPast(null); setArch(true); }}>{t("Archived")}</button><button role="tab" aria-selected={!!past} onClick={() => invoke<Past[]>("bot_past_chats", { slug: b.slug }).then(setPast, (e) => onError(failed(t("list past conversations"), e)))}>{t("Past")}</button></div></div>
      {past && <div style={{ overflow: "auto", minHeight: 0 }}>
        <p className="small" style={{ padding: "0 8px" }}>{t("Conversations you had with Claude Code in {pop}. Importing one copies it here as a read-only chat; the bot does not continue it.", { pop: b.repo.split("/").pop() })}</p>
        {!past.length && <p className="small" style={{ padding: 8 }}>{t("No Claude Code conversations in this repo yet.")}</p>}
        {past.map((p) => <div key={p.id} className="bt-row"><span className="sx-text" style={{ flex: 1, padding: "6px 8px" }}><span className="sx-trunc" style={{ fontWeight: 500 }}>{p.title}</span><span className="small">{t("{since} ago", { since: since(p.at_ms) })}</span></span>
          {p.imported ? <span className="small" style={{ padding: 8 }}>{t("Imported")}</span> : <button className="btn btn--ghost btn--sm" onClick={() => invoke("bot_past_import", { slug: b.slug, id: p.id }).then(() => { setPast(past.map((x) => (x.id === p.id ? { ...x, imported: true } : x))); load(); }, (e) => onError(failed(t("import the conversation"), e)))}>{t("Import")}</button>}</div>)}
      </div>}
      {!past && <div style={{ overflow: "auto", minHeight: 0 }}>
        {rows && !shown.length && <p className="small" style={{ padding: 8 }}>{q ? t("No chat has these words.") : arch ? t("Nothing archived.") : t("No chats yet.")}</p>}
        {shown.map((r) => (
          <div key={r.id} className="bt-row" aria-current={r.id === view?.id ? "true" : undefined}>
            {edit?.id === r.id ? <input className="input sx-search" autoFocus aria-label={t("Chat name")} maxLength={80} value={edit.name} onChange={(e) => setEdit({ id: r.id, name: e.target.value })} onBlur={() => name(r, edit.name, r.archived)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLElement).blur(); if (e.key === "Escape") setEdit(null); }} /> : <>
              <button className="bt-rowbtn" onClick={() => onOpen(r)}><span className="sx-text"><span className="sx-trunc" style={{ fontWeight: 500 }}>{r.title}</span><span className="small">{r.current ? t("Running chat · ") : ""}{since(r.at_ms)} {" "}{t("ago")}{r.archived ? t(" · archived") : ""}{r.resumable ? "" : t(" · earlier copy, read only")}</span></span></button>
              <Menu label={t("{title}: more", { title: r.title })} icon={icons.more}>{(close) => <>
                <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setEdit({ id: r.id, name: r.title }); }}>{t("Rename")}</button>
                <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); name(r, r.title, !r.archived); }}>{r.archived ? t("Take out of archive") : t("Archive")}</button>
              </>}</Menu></>}
            {r.hits.length > 0 && <div style={{ flexBasis: "100%" }}>{r.hits.map(([id, t]) => <button key={id} className="bt-hit small" onClick={() => onOpen(r, id)}>{t}</button>)}</div>}
          </div>
        ))}
      </div>}
    </div>
  );
}

type Past = { id: string; title: string; at_ms: number; size: number; imported: boolean };

export function Chat({ b, status, waiting, panel, focus, onPanel, onRefresh, onError }: { b: BotInfo; status: Status; waiting: Pending[]; panel: boolean; focus?: RunFocus; onPanel: () => void; onRefresh: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [v, setV] = useState<ChatView | null>(null);
  const [chat, setChat] = useState<string | null>(null); // null = the running chat
  const [loadErr, setLoadErr] = useState("");
  const [text, setText] = useState("");
  const [local, setLocal] = useState<{ text: string; at: number }[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [pop, setPop] = useState<"chats" | "pins" | "side" | "teach" | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [hitAt, setHitAt] = useState(0);
  const [jump, setJump] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [busy, setBusy] = useState("");
  const [sure, setSure] = useState<"new" | { resume: string } | null>(null);
  const [qEdit, setQEdit] = useState<{ id: string; text: string } | null>(null);
  const [side, setSide] = useState<{ q: string; a: string; busy: boolean }>({ q: "", a: "", busy: false });
  const [sentAt, setSentAt] = useState<number | null>(null); // your last send, until its reply (or 20 s of nothing)
  const sawWork = useRef(false);
  const [scheds, setScheds] = useState<ScheduleInfo[]>([]);
  const [hist, setHist] = useState<ScheduleRun[]>([]);
  const [from, setFrom] = useState<RunFocus | null>(focus ?? null);
  const [pick, setPick] = useState<number | null>(null);
  /** Pick mode (make a Harness job from this chat); `kept` is where the chat was scrolled, for Cancel. */
  const [picking, setPicking] = useState(false);
  const kept = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef(true);
  const seenCount = useRef(0);
  const stamp = useRef<string | null>(null);
  const speaking = useSpeaking();
  useEffect(() => hush, []);
  const live = b.state === "live";
  const trust = live && b.activity === "trust"; // Claude Code's folder-trust question is on screen
  const folder = live && b.folder_ask;
  const working = live && b.activity === "working";
  const current = v?.current ?? true;
  const addFiles = (l: string[]) => setFiles((f) => [...f, ...l.filter((x) => !f.includes(x))]);
  const postOnce = useRef(oneAtATime()).current;
  const askOnce = useRef(oneAtATime()).current;

  const load = useRef<() => Promise<unknown>>(async () => {});
  useEffect(() => {
    let on = true;
    stamp.current = null;
    bottom.current = true;
    seenCount.current = 0;
    setFresh(0);
    load.current = () => invoke<ChatView | null>("bot_chat", { slug: b.slug, chat, stamp: stamp.current }).then((c) => {
      if (!on) return;
      setLoadErr("");
      if (c) { stamp.current = c.stamp; setV(c); }
    }).catch((e) => on && setLoadErr(String(e)));
    load.current();
    const t = setInterval(() => load.current(), 2000);
    return () => { on = false; clearInterval(t); };
  }, [b.slug, chat]);

  // Opening a bot, and each new reply while its chat is open in front of you, marks it read.
  useEffect(() => {
    if (b.last_at && chat == null && document.visibilityState === "visible") invoke("bot_roster_set", { slug: b.slug, patch: { seen: b.last_at, unread: false } }).then(onRefresh).catch(() => {});
  }, [b.slug, b.last_at]);
  // A message shows at once, until the transcript has it.
  // Compared as shown: Claude Code may have turned an attached picture's path into "[Image #n]".
  useEffect(() => { setLocal((l) => l.filter((m) => Date.now() - m.at < 30000 && !v?.items.some((i) => i.kind === "user" && bubble(i.text).text === bubble(m.text).text && +new Date(i.at) > m.at - 5000))); }, [v?.items.length]);

  const items = useMemo(() => {
    const all = (v?.items ?? []).filter((i) => !v?.hidden.includes(i.id));
    // Chats from before the job went in the system prompt open with it, as if you had sent it: that turn is not shown.
    const i = all.findIndex((x) => x.kind === "user");
    if (i < 0 || !b.job.trim() || all[i].text.trim() !== b.job.trim()) return all;
    const next = all.findIndex((x, n) => n > i && x.kind === "user");
    return [...all.slice(0, i), ...(next < 0 ? [] : all.slice(next))];
  }, [v, b.job]);
  /** Each schedule's run in this chat, and the bot reply that ended its turn. */
  const runs = useMemo(() => {
    const out: Run[] = [];
    items.forEach((it, i) => {
      const id = it.kind === "user" ? schedOf(it.text) : null;
      if (id == null) return;
      const end = items.findIndex((x, n) => n > i && x.kind === "user");
      const reply = items.slice(i + 1, end < 0 ? undefined : end).filter((x) => x.kind === "bot").pop();
      out.push({ id, mark: it, at: +new Date(it.at), reply });
    });
    return out;
  }, [items]);
  const runIds = [...new Set(runs.map((r) => r.id).filter(Boolean))].join();
  useEffect(() => { invoke<ScheduleInfo[]>("schedule_list").then(setScheds, () => {}); }, [b.slug]);
  useEffect(() => { if (runIds) Promise.all(runIds.split(",").map((id) => invoke<ScheduleRun[]>("schedule_history", { id }))).then((l) => setHist(l.flat()), () => {}); }, [runIds, runs.length]);
  const nameOf = (id: string) => scheds.find((x) => x.id === id)?.name ?? t("A schedule");
  /** How the run nearest this marker was started, in words. */
  const howOf = (r: Run) => { const h = hist.filter((x) => x.id === r.id).sort((x, y) => Math.abs(x.at_ms - r.at) - Math.abs(y.at_ms - r.at))[0]; return h && HOW[h.trigger]; };
  // From Schedules: that schedule's runs here (older prompts that name no schedule count too); the one asked for is
  // the first that came at or after its time (a run is logged once its prompt went out).
  const mine = from ? runs.filter((r) => r.id === from.schedule || r.id === "") : [];
  const show = (i: number) => { setPick(i); setJump((mine[i].reply ?? mine[i].mark).id); };
  useEffect(() => setPick(null), [v?.id]);
  useEffect(() => {
    if (!from || pick != null || !mine.length) return;
    const i = from.run == null ? mine.length - 1 : mine.findIndex((r) => r.at >= from.run! - 120e3);
    if (i >= 0) show(i);
  }, [from, pick, mine.length]);
  const sel = pick != null ? mine[pick] : undefined;
  const lit = sel ? (sel.reply ?? sel.mark).id : null;
  const rows = useMemo(() => rowsOf(items), [items]);
  const nMsg = items.filter((i) => i.kind !== "step").length;
  // The Working bubble: from your send until a reply comes, and while the bot is in a turn. If the bot never says it
  // works and nothing comes back, it goes after 20 s.
  const lastUser = [...items].reverse().find((i) => i.kind === "user");
  const replied = sentAt != null && items.some((i) => i.kind === "bot" && +new Date(i.at) > sentAt);
  useEffect(() => { if (working) sawWork.current = true; else if (sawWork.current) { sawWork.current = false; setSentAt(null); } }, [working]);
  useEffect(() => { if (sentAt == null) return; const k = setTimeout(() => { if (!sawWork.current) setSentAt(null); }, 20000); return () => clearTimeout(k); }, [sentAt]);
  const showWork = current && live && !trust && !folder && !v?.asking && ((sentAt != null && !replied) || (working && items.length > 0));
  const workFrom = sentAt ?? (lastUser ? +new Date(lastUser.at) : Date.now());
  const runningStep = showWork ? items.slice(lastUser ? items.indexOf(lastUser) : 0).filter((i) => i.kind === "step" && i.step?.ms == null).pop()?.text : undefined;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (jump) {
      const m = document.getElementById(`m-${jump}`);
      if (m) { m.scrollIntoView({ block: "center" }); bottom.current = false; setJump(null); }
    } else if (bottom.current) { el.scrollTop = el.scrollHeight; seenCount.current = nMsg; }
    else if (nMsg > seenCount.current) setFresh(nMsg - seenCount.current);
  }, [items.length, nMsg, waiting.length, local.length, v?.asking?.id, trust, folder, jump, showWork]);
  useLayoutEffect(() => { if (!picking && kept.current != null && box.current) { box.current.scrollTop = kept.current; kept.current = null; } }, [picking]);
  const toBottom = () => { bottom.current = true; setFresh(0); seenCount.current = nMsg; box.current?.scrollTo({ top: box.current.scrollHeight }); };

  const words = (find ?? "").trim().toLowerCase();
  const hits = words ? items.filter((i) => i.kind !== "step" && i.text.toLowerCase().includes(words)) : [];
  const toHit = (n: number) => { if (!hits.length) return; const k = (n + hits.length) % hits.length; setHitAt(k); setJump(hits[k].id); };
  useEffect(() => { if (hits.length) { setHitAt(hits.length - 1); setJump(hits[hits.length - 1].id); } }, [words]);

  async function run(cmd: string, args: object, what: string) {
    setBusy(cmd);
    try { await invoke(cmd, { slug: b.slug, ...args }); load.current(); onRefresh(); return true; } catch (e) { onError(failed(what, e)); return false; } finally { setBusy(""); }
  }
  const mark = (kind: string, id: string, value?: string) => { run("bot_mark", { kind, id, value }, t("change the message")); };
  const quote = (t: string) => { setText((x) => `${t.trim().split("\n").slice(0, 12).map((l) => `> ${l}`).join("\n")}\n\n${x}`); area.current?.focus(); };
  // One send at a time. The box empties and the message shows as sending at once; if it fails, both come back.
  const send = () => postOnce(async () => {
    const body = outgoing(text, files);
    if (!body) return;
    const was = { text, files }, at = Date.now();
    setText(""); setFiles([]); bottom.current = true;
    setLocal((l) => [...l, { text: body, at }]);
    setSentAt(at);
    const drop = () => setLocal((l) => l.filter((m) => m.at !== at));
    try {
      const r = await invoke<string>("bot_post", { slug: b.slug, text: body });
      await load.current();
      if (r !== "sent") drop(); // it waits: shown among the waiting messages
      setTimeout(onRefresh, 800); // show that it works now, before the 4 s poll
    } catch (e) {
      drop();
      setSentAt(null);
      setText((x) => (x.trim() ? `${was.text}\n${x}` : was.text));
      setFiles((f) => [...was.files, ...f.filter((x) => !was.files.includes(x))]);
      onError(failed(t("send to {name}", { name: b.name }), e));
    }
  });
  const ask = () => askOnce(async () => {
    setSide({ ...side, a: "", busy: true });
    try { const a = await invoke<string>("bot_side_question", { slug: b.slug, question: side.q }); setSide((s) => ({ ...s, a, busy: false })); } catch (e) { setSide((s) => ({ ...s, busy: false })); onError(failed(t("answer the side question"), e)); }
  });
  const newChat = () => { setPop(null); if (live && (v?.items.length || working)) setSure("new"); else run("bot_new_chat", {}, t("start a new chat")).then(() => setChat(null)); };
  const start = () => run("bot_start", {}, t("start the bot"));
  const pct = v && v.window ? Math.min(100, Math.round((v.used / v.window) * 100)) : 0;
  const pins = (v?.pins ?? []).map((id) => v!.items.find((i) => i.id === id)).filter((x): x is Item => !!x);
  const asking = current && live ? v?.asking : null;
  const blocked = trust || !!folder || !!asking;
  const limit = current && live && v?.limit;
  const over = useDrop(b.slug, current && live && !blocked, addFiles, onError);
  let lastDay = "";

  const head = (
      <header className="bt-head">
        <Avatar b={b} size={40} />
        <div className="sx-text" style={{ flex: "0 1 auto" }}><span className="row" style={{ gap: 8 }}><b className="sx-trunc" style={{ fontSize: 16 }}>{b.name}</b><StatusChip s={status} live /></span>
          <button className="bt-title" aria-haspopup="dialog" aria-expanded={pop === "chats"} title={t("Chats of this bot")} onClick={() => setPop(pop === "chats" ? null : "chats")}><span className="sx-trunc">{[b.role, v?.title].filter(Boolean).join(" · ") || t("Chats")}</span> ▾</button></div>
        <div className="row bt-actions">
          {v && v.used > 0 && <span className="bt-meter" role="meter" aria-label={t("Context used")} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} title={t("{toLocaleString} of about {toLocaleString2} tokens of context used ({model}). When it fills, Claude Code shortens the chat by itself.", { toLocaleString: v.used.toLocaleString(), toLocaleString2: v.window.toLocaleString(), model: v.model })}><span className="bar"><span style={{ width: `${pct}%`, background: pct > 80 ? "var(--danger-dot)" : undefined }} /></span>{pct}%</span>}
          <span className="small bt-model" title={t("Model")}>{modelName(v?.model_now || b.model)}</span>
          {speaking && <button className="btn btn--secondary btn--sm" onClick={hush}>{t("Stop reading")}</button>}
          {pins.length > 0 && <button className="btn btn--ghost btn--sm" aria-expanded={pop === "pins"} onClick={() => setPop(pop === "pins" ? null : "pins")}>{t("Pinned {length}", { length: pins.length })}</button>}
          {items.some((i) => i.kind === "user") && <button className={`btn--icon hfc-make${convertIsNew() ? " hfc-make--new" : ""}`} aria-pressed={picking} aria-label={t("Convert into Harness job")} title={t("Convert into Harness job")} onClick={() => { if (picking) return setPicking(false); setPop(null); kept.current = box.current?.scrollTop ?? null; setPicking(true); }}>{icons.rinne}</button>}
          <button className="btn--icon" aria-label={t("Search in this chat")} title={t("Search in this chat · ⌘F")} aria-pressed={find != null} onClick={() => setFind(find == null ? "" : null)}>{icons.search}</button>
          <button className="btn--icon" aria-label={t("New chat")} title={t("New chat")} disabled={!!busy} onClick={newChat}>{icons.plus}</button>
          <Menu label={t("More")} icon={icons.more}>{(close) => <>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setPop("side"); }}>{t("Side question")}</button>
            {items.some((i) => i.kind === "user") && <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setPop("teach"); }}>{t("Teach a skill from this chat…")}</button>}
            {live && !working && !blocked && <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); run("bot_resume", {}, t("resume the bot")); }}>{t("Resume")}</button>}
            {(v?.hidden.length ?? 0) > 0 && <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); Promise.all(v!.hidden.map((id) => invoke("bot_mark", { slug: b.slug, kind: "hide", id }))).then(() => load.current(), (e) => onError(failed(t("show hidden messages"), e))); }}>{t("Show {length} hidden", { length: v!.hidden.length })}</button>}
          </>}</Menu>
          {live ? <button className="btn btn--secondary btn--sm" disabled={!!busy} title={t("Stops it until you start it again. Its chat and copy stay.")} onClick={() => run("bot_stop", {}, t("stop the bot"))}>{t("Stop")}</button>
            : <button className="btn btn--primary btn--sm" disabled={!!busy} onClick={start}>{t("Start")}</button>}
          {!picking && <button className="btn--icon" aria-label={t("Bot settings")} title={t("Bot settings")} aria-pressed={panel} onClick={onPanel}>{icons.panel}</button>}
        </div>
      </header>
  );
  // Pick mode: the thread as exchanges to tick, the pick pane on the right. Cancel brings the chat back as it was.
  if (picking) return <Pick source={{ kind: "bot", slug: b.slug, chat: current ? undefined : v?.id }} head={head} avatar={<Avatar b={b} size={28} />} name={b.name} onCancel={() => setPicking(false)} />;

  return (
    <div className="bt-chat" onKeyDown={(e) => { if (e.key === "Escape") { if (pop) setPop(null); else if (find != null) setFind(null); } if (e.metaKey && e.key.toLowerCase() === "f") { e.preventDefault(); setFind(find ?? ""); } }}>
      {head}
      {find != null && <div className="bt-find" role="search"><input className="input sx-search" type="search" autoFocus aria-label={t("Search in this chat")} placeholder={t("Search in this chat")} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") toHit(hitAt + (e.shiftKey ? 1 : -1)); }} /><span className="small" aria-live="polite">{words ? (hits.length ? `${hitAt + 1} of ${hits.length}` : t("None")) : ""}</span><button className="btn btn--ghost btn--sm" disabled={!hits.length} onClick={() => toHit(hitAt - 1)}>{t("Older")}</button><button className="btn btn--ghost btn--sm" disabled={!hits.length} onClick={() => toHit(hitAt + 1)}>{t("Newer")}</button><button className="btn--icon" aria-label={t("Close search")} onClick={() => setFind(null)}>{icons.close}</button></div>}
      {from && <div className="bt-from" role="region" aria-label={t("From Schedules")}>
        <span className="bt-fromic" aria-hidden="true">{icons.clock}</span>
        <span className="bt-fromtext">{sel ? t("From Schedules: {name} · run of {when}", { name: <b>{nameOf(from.schedule)}</b>, when: `${dayOf(sel.mark.at)} ${timeOf(sel.mark.at)}` }) : t("This run is not in the open chat.")}</span>
        <span className="bt-fromacts">
          {sel ? <>
            <button className="btn btn--ghost btn--sm" disabled={pick === 0} onClick={() => show(pick! - 1)}>{t("‹ Earlier run")}</button>
            <button className="btn btn--ghost btn--sm" disabled={pick === mine.length - 1} onClick={() => show(pick! + 1)}>{t("Later run ›")}</button>
          </> : <button className="btn btn--ghost btn--sm" aria-haspopup="dialog" onClick={() => setPop("chats")}>{t("Look in other chats")}</button>}
          <button className="btn btn--ghost btn--sm" onClick={() => go({ page: "schedules" })}>{t("Back to Schedules")}</button>
          <button className="btn--icon" aria-label={t("Close")} title={t("Close")} onClick={() => { setFrom(null); setPick(null); }}>{icons.close}</button>
        </span>
      </div>}
      <div className="bt-body">
        {pop === "chats" && <Chats b={b} view={v} onNew={newChat} onError={onError} onOpen={(r, msg) => { setPop(null); setChat(r.current ? null : r.id); if (msg) setJump(msg); }} />}
        {pop === "pins" && <div className="bt-chats card" role="dialog" aria-label={t("Pinned messages")}>{pins.map((p) => <div key={p.id} className="bt-row"><button className="bt-rowbtn" onClick={() => { setPop(null); setJump(p.id); }}><span className="sx-text"><span className="bt-clamp">{p.text}</span><span className="small">{dayOf(p.at)} {timeOf(p.at)}</span></span></button><button className="btn btn--ghost btn--sm" onClick={() => mark("pin", p.id)}>{t("Unpin")}</button></div>)}{!pins.length && <p className="small" style={{ padding: 8 }}>{t("Nothing pinned.")}</p>}</div>}
        {pop === "teach" && <Teach slug={b.slug} chat={current ? null : v?.id ?? null} botName={b.name} onClose={() => setPop(null)} onError={onError} />}
        {pop === "side" && <form className="bt-chats card" role="dialog" aria-label={t("Side question")} onSubmit={(e) => { e.preventDefault(); if (side.q.trim() && !side.busy) ask(); }}>
          <b>{t("Side question")}</b><span className="small">{t("One quick answer from this chat’s context. It does not enter the chat, and uses no tools.")}</span>
          <textarea className="textarea" rows={2} autoFocus aria-label={t("Side question")} value={side.q} onChange={(e) => setSide({ ...side, q: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (side.q.trim() && !side.busy) ask(); } }} />
          <div className="row"><button className="btn btn--primary btn--sm" disabled={!side.q.trim() || side.busy}>{side.busy ? t("Asking…") : t("Ask")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setPop(null)}>{t("Close")}</button></div>
          {side.a && <div style={{ overflow: "auto", minHeight: 0 }}><Md text={side.a} /></div>}
        </form>}
        {!current && v && <div className="banner banner--warn row" style={{ gap: 8 }}><span style={{ flex: 1 }}>{t("You are reading an earlier chat: {title}", { title: v.title })}</span><button className="btn btn--secondary btn--sm" onClick={() => setSure({ resume: v.id })}>{t("Carry on here")}</button><button className="btn btn--ghost btn--sm" onClick={() => setChat(null)}>{t("Back to the running chat")}</button></div>}
        <div className="scroll" ref={box} style={{ background: "var(--canvas)" }} onScroll={(e) => { const t = e.currentTarget; bottom.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60; if (bottom.current) { seenCount.current = nMsg; setFresh(0); } }}>
          <div className="bt-thread" aria-busy={!v}>
            {loadErr && <p className="small" role="alert">{t("Could not read the chat. {loadErr} Rinne tries again by itself.", { loadErr: loadErr })}</p>}
            {v && !items.length && !trust && !folder && <div className="empty"><h2 style={{ color: "var(--ink)" }}>{live ? t("New chat") : b.stopped ? t("Stopped") : t("Starting…")}</h2><p style={{ maxWidth: 520 }}>{live ? t("Write to {name} below.", { name: b.name }) : b.stopped ? t("You stopped {name}. It stays stopped until you start it.", { name: b.name }) : b.job}</p>{!live && b.stopped && <button className="btn btn--primary" disabled={!!busy} onClick={start}>{t("Start {name}", { name: b.name })}</button>}</div>}
            {rows.map((r, ri) => {
              const it = r[0];
              const d = dayOf(it.at);
              const sep = !!d && d !== lastDay;
              if (sep) lastDay = d;
              const lastTurn = working && current && !rows.slice(ri + 1).some((x) => x[0].kind === "user");
              const run = runs.find((x) => x.mark === it || x.reply === it);
              return (
                <Fragment key={it.id}>
                  {sep && <div role="separator" className="bt-day">{d}</div>}
                  {it.kind === "step" ? <Steps steps={r} working={lastTurn} /> : run?.mark === it ? <RunMark it={it} name={run.id ? nameOf(run.id) : t("A schedule")} how={howOf(run)} hit={lit === it.id} />
                    : <Message it={it} b={b} reactions={v?.reactions[it.id] ?? []} pinned={!!v?.pins.includes(it.id)} hit={(words !== "" && hits[hitAt]?.id === it.id) || lit === it.id} took={run?.reply === it && it.text.trim() !== "[[no-update]]" ? +new Date(it.at) - run.at : undefined} mark={mark} quote={quote} />}
                </Fragment>
              );
            })}
            {current && local.map((m) => { const s = bubble(m.text); return <div key={m.at} className="bt-msg bt-msg--you"><div className="bt-you" style={{ opacity: 0.7 }}>{s.text}<SentFiles slug={b.slug} files={s.files} pictures={0} /><span className="bt-time">{t("sending")}</span></div></div>; })}
            {trust && b.terminal && <TrustCard id={b.terminal} copy={b.copy ?? ""} onError={onError} />}
            {folder && <FolderCard slug={b.slug} folder={folder} onDone={onRefresh} onError={onError} />}
            {showWork && <Working b={b} from={workFrom} step={runningStep} />}
            {waiting.map((p) => <ApprovalCard key={p.id} p={p} onError={onError} />)}
            {asking && (asking.plan != null ? <PlanCard key={asking.id} slug={b.slug} ask={asking} onDone={() => load.current()} onError={onError} /> : <QuestionCard key={asking.id} slug={b.slug} ask={asking} onDone={() => load.current()} onError={onError} />)}
            {limit && <div className="card card--pad card--attn" style={{ gap: 8 }}><b>{t("{name} reached a usage limit", { name: b.name })}</b><span className="small">{limit}</span>
              {b.backup_model && v?.model_now !== b.backup_model ? <div className="row"><button className="btn btn--primary btn--sm" disabled={!!busy} onClick={() => run("bot_use_backup", {}, t("switch the model"))}>{t("Switch to {modelName}", { modelName: modelName(b.backup_model) })}</button><span className="small">{t("This chat goes on with it, until you start a new chat. Or wait for the limit to reset.")}</span></div> : <span className="small">{t("Wait for it to reset")}{b.backup_model ? "." : t(", or pick a backup model in settings.")}</span>}</div>}
          </div>
        </div>
        {fresh > 0 && <button className="btn btn--primary btn--sm bt-jump" onClick={toBottom}>{count(fresh, "new message")} ↓</button>}
      </div>
      {current && (v?.queue.length ?? 0) > 0 && <section className="bt-queue" aria-label={t("Waiting messages")}><span className="small">{working ? t("Sent one by one when its turn ends") : live ? t("Sending…") : t("Sent when {name} runs again", { name: b.name })}</span>
        {v!.queue.map((q) => qEdit?.id === q.id
          ? <form key={q.id} className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); run("bot_queue_set", { id: q.id, text: qEdit.text }, t("change the message")).then(() => setQEdit(null)); }}><textarea className="textarea" rows={2} autoFocus aria-label={t("Waiting message")} value={qEdit.text} onChange={(e) => setQEdit({ id: q.id, text: e.target.value })} /><button className="btn btn--primary btn--sm">{t("Save")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setQEdit(null)}>{t("Cancel")}</button></form>
          : <div key={q.id} className="bt-mem"><span className="bt-clamp" style={{ flex: 1, minWidth: 0 }}>{q.schedule && <span className="bt-pin">{q.schedule.startsWith("flow ") ? t("From a flow") : t("From a schedule")}{q.separate ? t(" · in a new chat") : ""}</span>}{q.text.replace(SCHED, "")}</span>{live && !blocked && <button className="btn btn--ghost btn--sm" title={working ? t("Stops what it is doing and sends this") : t("Send this now")} onClick={() => run("bot_queue_now", { id: q.id }, t("send the message"))}>{t("Send now")}</button>}<button className="btn btn--ghost btn--sm" onClick={() => setQEdit({ ...q })}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" onClick={() => run("bot_queue_set", { id: q.id, text: null }, t("remove the message"))}>{t("Remove")}</button></div>)}
      </section>}
      {current && <form className="bt-composer" data-over={over || undefined} onSubmit={(e) => { e.preventDefault(); send(); }}>
        {over && <span className="bt-dropnote" role="status">{t("Drop to attach")}</span>}
        {files.length > 0 && <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>{files.map((f) => <AttachChip key={f} slug={b.slug} path={f} onRemove={() => setFiles(files.filter((x) => x !== f))} />)}</div>}
        <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
          <button type="button" className="btn--icon" style={{ height: 40 }} aria-label={t("Attach files")} title={t("Attach files (or drop them here, or paste)")} disabled={!live || blocked} onClick={() => invoke<string[]>("bot_attach", { slug: b.slug }).then(addFiles, (e) => onError(failed("attach", e)))}>{icons.files}</button>
          <button type="button" className="btn--icon" style={{ height: 40 }} aria-label={t("Dictate")} title={t("Dictate with macOS (it types into the box; nothing is sent until you press Send)")} disabled={!live || blocked} onClick={() => { area.current?.focus(); invoke("bot_dictate").catch((e) => onError(failed(t("start dictation"), e))); }}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" /><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" strokeLinecap="round" /></svg></button>
          <textarea ref={area} className="textarea" rows={Math.min(8, text.split("\n").length)} aria-label={t("Message {name}", { name: b.name })} title={t("Enter to send · Shift+Enter for a new line")} placeholder={trust ? t("Answer the trust question above first") : folder ? t("Answer the folder question above first") : asking ? t("Answer or skip its question first") : live ? t("Message {name}", { name: b.name }) : b.stopped ? t("Start {name} to message it", { name: b.name }) : t("{name} is starting…", { name: b.name })} disabled={!live || blocked} value={text} onChange={(e) => setText(e.target.value)} onPaste={(e) => pasteFiles(b.slug, e, addFiles, onError)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || !e.shiftKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          {working && !text.trim() && !files.length
            ? <button type="button" className="btn btn--secondary btn--sm" style={{ minHeight: 40 }} title={t("Interrupt what it is doing now. It keeps its chat; type to carry on.")} onClick={() => run("bot_pause", {}, t("interrupt the bot"))}>{t("Interrupt")}</button>
            : <button className={`btn btn--sm ${waiting.length ? "btn--secondary" : "btn--primary"}`} style={{ minHeight: 40 }} disabled={!live || blocked || (!text.trim() && !files.length)} title={working ? (b.when_busy === "interrupt" ? t("Stops what it is doing and sends now") : t("Waits until its turn ends")) : t("Enter to send · Shift+Enter for a new line")}>{working ? (b.when_busy === "interrupt" ? t("Send now") : t("Queue")) : t("Send")}</button>}
        </div>
      </form>}
      {sure === "new" && <Confirm title={t("Start a new chat?")} action={t("New chat")} onNo={() => setSure(null)} onYes={() => { setSure(null); run("bot_new_chat", {}, t("start a new chat")).then((ok) => { if (ok) setChat(null); }); }} body={<span>{working ? t("What it is doing now stops. ") : ""}{t("This chat stays in the list, and you can carry on with it later.")}</span>} />}
      {sure && sure !== "new" && <Confirm title={t("Carry on with this chat?")} action={t("Carry on")} onNo={() => setSure(null)} onYes={() => { const id = sure.resume; setSure(null); run("bot_chat_open", { id }, t("open the chat")).then((ok) => { if (ok) setChat(null); }); }} body={<span>{working ? t("What it is doing now stops. ") : ""}{b.name} {" "}{t("runs one chat at a time; the other stays in the list.")}</span>} />}
    </div>
  );
}

export const panelPref = (on?: boolean) => pref("bot-panel", on == null ? undefined : on ? "1" : "") === "1";
