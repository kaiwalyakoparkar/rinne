import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav, Route } from "../shell/nav";
import { icons } from "../shell/Shell";
import { listWorkspaces, WsInfo } from "./Sessions";
import { BotInfo, listBots } from "./Bots";
import { count, failed } from "../api";
import { t, t as tr, current } from "../i18n";
import { duration } from "./bots/rows";
import { inline, Inline } from "./bots/md";

export type When = { kind: "every"; minutes: number } | { kind: "hourly"; minute: number } | { kind: "daily" | "weekdays"; time: number } | { kind: "weekly"; days: number[]; time: number } | { kind: "manual" };
export type Target = { kind: "project"; slug: string; track: string } | { kind: "bot"; slug: string; separate: boolean } | { kind: "flow"; slug: string } | { kind: "harness"; name: string; slug?: undefined };
export type ScheduleDef = { id: string; name: string; prompt: string; target: Target; when: When; model: string; effort: string; on: boolean; missed: "skip" | "run"; keep?: number };
export type KeptRun = { name: string; terminal: string; why: string };
export type GhWatch = { repo: string; issues: boolean; prs: boolean; comments: boolean; every: number };
export type ScheduleRun = { id: string; name: string; at_ms: number; result: "started" | "skipped" | "failed"; reason: string; trigger: "timer" | "late" | "manual" | "webhook" | "github"; terminal: string | null; bot: string | null; flow?: string | null; harness?: string | null; answer?: string | null;
  /** A bot run that started: how it ended, worked out from the bot's chat (not stored). */
  outcome?: "working" | "replied" | "quiet"; reply?: string | null; took_ms?: number | null };
export type ScheduleInfo = ScheduleDef & { next_ms: number | null; last: ScheduleRun | null; webhook: string | null; kept?: KeptRun[]; github?: GhWatch | null };
type Cal = { runs: ScheduleRun[]; coming: [string, number][] };

const DAYS = [t("Monday"), t("Tuesday"), t("Wednesday"), t("Thursday"), t("Friday"), t("Saturday"), t("Sunday")];
const DAY = 86400e3;
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const clock = (ms: number | Date) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const midnight = (d: Date, plus = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus);
/** Monday = 0. */
const dow = (d: Date) => (d.getDay() + 6) % 7;
const stamp = (ms: number) => {
  const d = new Date(ms), n = Math.round((+midnight(d) - +midnight(new Date())) / DAY);
  return `${n === 0 ? t("Today") : n === 1 ? t("Tomorrow") : n === -1 ? t("Yesterday") : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${clock(ms)}`;
};

/** When a schedule runs, in words. */
export function whenWords(w: When): string {
  if (w.kind === "manual") return t("Only by hand or webhook");
  if (w.kind === "every") return t("Every {minutes} minutes", { minutes: w.minutes });
  if (w.kind === "hourly") return w.minute === 0 ? t("Every hour, on the hour") : t("Every hour at {minute} past", { minute: w.minute });
  const at = `at ${clock(new Date(2000, 0, 1, 0, w.time))}`;
  if (w.kind === "daily") return t("Every day {at}", { at: at });
  if (w.kind === "weekdays") return t("Every weekday {at}", { at: at });
  if (w.kind !== "weekly") return at;
  const d = [...w.days].sort((a, b) => a - b).map((i) => DAYS[i]);
  return d.length === 0 ? t("Pick at least one day") : t("Every {x} {at}", { x: d.length === 1 ? d[0] : `${d.slice(0, -1).join(", ")} and ${d[d.length - 1]}`, at: at });
}

const RESULT = { started: [t("Started"), "chip--ok"], skipped: [t("Skipped"), "chip--neutral"], failed: [t("Failed"), "chip--danger"] } as const;
const TRIGGER = { timer: t("On time"), late: t("Late: Rinne was closed or the Mac was asleep"), manual: t("Run by you"), webhook: t("Webhook"), github: t("New on GitHub") };
const runRoute = (r: ScheduleRun): Route | null => (r.harness ? { page: "workflow", name: r.harness } : r.flow ? { page: "flows", flow: r.flow } : r.bot ? { page: "bots", bot: r.bot, ...(r.result === "started" ? { run: r.at_ms, schedule: r.id } : {}) } : r.terminal ? { page: "sessions", session: r.terminal } : null);
/** A reply excerpt as plain text: the bot chat's Markdown reader, flattened; line marks (#, >, -, 1.) and _x_ go too. */
const flat = (l: Inline[]): string => l.map((x) => (typeof x === "string" ? x : flat(x.c))).join("");
const plain = (s: string) => flat(inline(s.replace(/^\s*(?:#{1,6}|>|[-*+]|\d{1,9}[.)])\s+/, "").replace(/(^|\W)_([^_\s][^_]*?)_(?=\W|$)/g, "$1$2")));
/** A run's result; a bot run that started says how it ended. `short`: "Replied" without how long it took. */
const RunChip = ({ r, short }: { r: ScheduleRun; short?: boolean }) =>
  r.outcome === "working" ? <span className="chip chip--warn"><span className="dot live-dot" style={{ background: "var(--warn-dot)", width: 7, height: 7 }} />{t("Working")}</span>
  : r.outcome === "replied" ? <span className="chip chip--ok">{short || r.took_ms == null ? t("Replied") : t("Replied in {took}", { took: duration(r.took_ms) })}</span>
  : r.outcome === "quiet" ? <span className="chip chip--neutral">{t("Nothing to report")}</span>
  : <span className={`chip ${RESULT[r.result][1]}`}>{RESULT[r.result][0]}</span>;
/** The name a target is filed under: a Harness job by its name, the others by their slug. */
const key = (t: Target) => (t.kind === "harness" ? t.name : t.slug);
const sameTarget = (a: Target, b: Target) => a.kind === b.kind && key(a) === key(b);

/** "Keep the last N finished runs", for a project schedule and a flow's session step. */
export function KeepField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <label className="field">{t("Keep the last finished runs")}<input className="input" type="number" min={0} max={500} value={value} onChange={(e) => onChange(Math.max(0, Math.min(500, Math.floor(Number(e.target.value) || 0))))} />
      <span className="small" style={{ fontWeight: 400 }}>{value === 0 ? t("0 keeps every run. With a number, the copy and branch of older finished runs without any changes are removed.") : t("Removes the copy and branch of older finished runs without any changes. Runs you pinned or wrote in stay.")}</span></label>
  );
}

/** Runs past that limit that stay, and why. */
export function KeptRuns({ kept }: { kept?: KeptRun[] }) {
  const go = useNav();
  if (!kept?.length) return null;
  return (
    <details className="small"><summary style={{ cursor: "pointer" }}>{kept.length === 1 ? t("1 older run was kept") : t("{length} older runs were kept", { length: kept.length })}</summary>
      {kept.map((k) => <div key={k.terminal} className="row" style={{ gap: 8 }}><button className="btn btn--ghost btn--sm mono" onClick={() => go({ page: "sessions", session: k.terminal })}>{k.name}</button><span>{k.why}</span></div>)}
    </details>
  );
}

/** The clock on a session a schedule started. `on` = SessInfo.scheduled. */
export function ScheduleMark({ on }: { on?: boolean }) {
  return on ? <span className="sc-mark" role="img" aria-label={t("Started by a schedule")} title={t("Started by a schedule")}>{icons.clock}</span> : null;
}

function useSchedules(onError: (m: string) => void) {
  const [list, setList] = useState<ScheduleInfo[] | null>(null);
  const [broken, setBroken] = useState("");
  const refresh = () => invoke<ScheduleInfo[]>("schedule_list").then((l) => { setList(l); setBroken(""); }, (e) => setBroken(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, []);
  async function act(what: string, cmd: string, args: Record<string, unknown>) {
    try { return await invoke(cmd, args); } catch (e) { onError(failed(what, e)); } finally { refresh(); }
  }
  return { list, broken, refresh, act };
}

type FlowRef = { id: string; name: string };
const listFlows = () => invoke<FlowRef[]>("flow_list");

type Edit = { schedule?: ScheduleInfo; at?: Date };

/** The schedules of one project or bot, with New schedule: for a bot's settings or a project's page. */
export function RoutineList({ target, onError }: { target: Target; onError: (m: string) => void }) {
  const s = useSchedules(onError);
  const [edit, setEdit] = useState<Edit | null>(null);
  const mine = s.list?.filter((x) => sameTarget(x.target, target));
  return (
    <div className="stack">
      {s.broken && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{s.broken}</p>}
      {mine?.length === 0 && <p className="small">{t("No schedules yet. Make one to run a prompt here at set times.")}</p>}
      {!!mine?.length && <section className="card card--list">{mine.map((x) => <Row key={x.id} s={x} act={s.act} onEdit={() => setEdit({ schedule: x })} />)}</section>}
      <div><button className="btn btn--secondary btn--sm" onClick={() => setEdit({})}>{t("{plus}New schedule", { plus: icons.plus })}</button></div>
      {edit && <ScheduleDialog schedule={edit.schedule} target={target} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); s.refresh(); }} onError={onError} />}
    </div>
  );
}

export function BotRoutines({ bot, onError }: { bot: string; onError: (m: string) => void }) {
  return <RoutineList target={{ kind: "bot", slug: bot, separate: false }} onError={onError} />;
}

/** Schedules: the list and the calendar. */
export default function Schedules({ onError }: { onError: (m: string) => void }) {
  const s = useSchedules(onError);
  const [view, setView] = useState<"list" | "calendar">("list");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [wss, setWss] = useState<WsInfo[] | null>(null);
  const [flows, setFlows] = useState<FlowRef[]>([]);
  useEffect(() => { listBots().then(setBots).catch(() => {}); listWorkspaces().then(setWss).catch(() => setWss([])); listFlows().then(setFlows).catch(() => {}); }, []);
  const groups = new Map<string, ScheduleInfo[]>();
  for (const x of s.list ?? []) { const k = `${x.target.kind} ${key(x.target)}`; groups.set(k, [...(groups.get(k) ?? []), x]); }
  const groupName = (t: Target) => (t.kind === "bot" ? bots.find((b) => b.slug === t.slug)?.name ?? t.slug : t.kind === "flow" ? flows.find((f) => f.id === t.slug)?.name ?? tr("A deleted flow") : key(t));
  const missing = (t: Target) => t.kind === "project" && wss !== null && !wss.some((w) => w.slug === t.slug);
  const nothingToRun = wss !== null && wss.length === 0 && bots.length === 0 && flows.length === 0;
  return (
    <div className="main">
      <header className="header">
        <div className="titles"><h1>{t("Schedules")}</h1><p className="sub">{t("Run a prompt at set times: in a new session of a project, or with a bot. Rinne has to be open; what happens to a run it missed is up to you.")}</p></div>
        <div className="actions">
          <div className="seg" role="tablist" aria-label={t("View")}>{(["list", "calendar"] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v === "list" ? t("List") : t("Calendar")}</button>)}</div>
          <button className="btn btn--primary" disabled={nothingToRun} title={nothingToRun ? t("Add a project or a bot first") : undefined} onClick={() => setEdit({})}>{t("{plus}New schedule", { plus: icons.plus })}</button>
        </div>
      </header>
      {s.broken && <section className="card card--pad card--bad" role="alert"><h2>{t("Schedules can’t be read")}</h2><p className="small">{t("{broken} Nothing runs until then.", { broken: s.broken })}</p></section>}
      {!s.list && !s.broken && <p className="sub">{t("Loading schedules…")}</p>}
      {view === "list" && s.list?.length === 0 && (
        <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("No schedules yet")}</h2>
          <p style={{ maxWidth: 520 }}>{nothingToRun ? t("A schedule starts sessions in a project or sends a prompt to a bot. Add a project in Sessions or make a bot first.") : t("For example: every weekday at 09:00, look at new issues and suggest labels. Press New schedule, or click a time in the calendar.")}</p>
          {!nothingToRun && <button className="btn btn--primary" onClick={() => setEdit({})}>{t("New schedule")}</button>}</section>
      )}
      {view === "list" && [...groups.values()].map((g) => (
        <section key={g[0].target.kind + key(g[0].target)} className="card card--list" aria-label={groupName(g[0].target)}>
          <div className="li" style={{ minHeight: 44 }}><span className="sc-mark">{g[0].target.kind === "bot" ? icons.bots : g[0].target.kind === "flow" ? icons.flow : g[0].target.kind === "harness" ? icons.harness : icons.sessions}</span><h2 className="sx-trunc">{groupName(g[0].target)}</h2><span className="small">{g[0].target.kind === "bot" ? t("Bot") : g[0].target.kind === "flow" ? t("Flow") : g[0].target.kind === "harness" ? t("Harness job") : t("Project")}</span>
            {missing(g[0].target) && <span className="chip chip--danger">{t("No longer in Rinne")}</span>}</div>
          {g.map((x) => <Row key={x.id} s={x} act={s.act} onEdit={() => setEdit({ schedule: x })} />)}
        </section>
      ))}
      {view === "calendar" && s.list && <Calendar list={s.list} onNew={(at) => nothingToRun ? onError(t("Add a project or a bot first; a schedule needs one to run in.")) : setEdit({ at })} onEdit={(x) => setEdit({ schedule: x })} onError={onError} />}
      {edit && <ScheduleDialog schedule={edit.schedule} at={edit.at} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); s.refresh(); }} onError={onError} />}
    </div>
  );
}

function Row({ s, act, onEdit }: { s: ScheduleInfo; act: (what: string, cmd: string, args: Record<string, unknown>) => Promise<unknown>; onEdit: () => void }) {
  const go = useNav();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ran, setRan] = useState<ScheduleRun | null>(null);
  async function runNow() {
    setBusy(true); setRan(null);
    const r = (await act(`run ${s.name}`, "schedule_run", { id: s.id })) as ScheduleRun | undefined;
    setBusy(false); if (r) setRan(r);
  }
  const route = ran && runRoute(ran);
  return (
    <div className="li sc-row">
      <div className="sc-line">
        <input type="checkbox" role="switch" aria-label={`${s.name} is ${s.on ? "on" : "off"}`} title={s.on ? t("On. Click to turn off.") : t("Off. Click to turn on.")} checked={s.on} onChange={() => act(`turn ${s.name} ${s.on ? "off" : "on"}`, "schedule_save", { schedule: { ...s, on: !s.on } })} />
        <div className="sc-what">
          <b className="sx-trunc" title={s.prompt}>{s.name}</b>
          <span className="small">{whenWords(s.when)}{s.target.kind === "project" && s.target.track ? <> {" "}{t("· track")}{" "}<span className="mono">{s.target.track}</span></> : ""}{s.model ? ` · ${s.model}` : ""}{s.webhook ? t(" · webhook") : ""}</span>
        </div>
        <div className="sc-when">
          <span className="small">{s.next_ms ? <>{t("Next:")}{" "}<b style={{ color: "var(--ink)" }}>{stamp(s.next_ms)}</b></> : s.on ? t("No set time") : t("Off")}</span>
          {s.last && <span className="small" title={s.last.reason || TRIGGER[s.last.trigger]}><RunChip r={s.last} short /> {stamp(s.last.at_ms)}</span>}
        </div>
        <div className="row sc-acts">
          <button className="btn btn--secondary btn--sm" disabled={busy} onClick={runNow}>{busy ? t("Starting…") : t("Run now")}</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={open} onClick={() => setOpen(!open)}>{t("History")}</button>
          <button className="btn btn--ghost btn--sm" onClick={onEdit}>{t("Edit")}</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={deleting} onClick={() => setDeleting(!deleting)}>{t("Delete")}</button>
        </div>
      </div>
      {ran && <p role="status" className="small" style={{ color: ran.result === "failed" ? "var(--danger)" : undefined }}>{RESULT[ran.result][0]}. {ran.reason} {route && <a role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go(route)} onClick={() => go(route)}>{t("Open")}</a>}</p>}
      {deleting && (
        <div role="alert" className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="small" style={{ flex: 1, minWidth: 200 }}>{s.webhook ? t("Delete {name}? It stops running and its webhook address stops working. Sessions it started stay, and so does its history in the calendar.", { name: s.name }) : t("Delete {name}? It stops running. Sessions it started stay, and so does its history in the calendar.", { name: s.name })}</span>
          <button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={() => act(`delete ${s.name}`, "schedule_delete", { id: s.id })}>{t("Delete schedule")}</button>
          <button className="btn btn--ghost btn--sm" onClick={() => setDeleting(false)}>{t("Keep it")}</button>
        </div>
      )}
      <KeptRuns kept={s.kept} />
      {open && <History id={s.id} />}
    </div>
  );
}

function History({ id }: { id: string }) {
  const go = useNav();
  const [runs, setRuns] = useState<ScheduleRun[] | null>(null);
  useEffect(() => {
    const load = () => invoke<ScheduleRun[]>("schedule_history", { id }).then(setRuns).catch(() => setRuns([]));
    load(); const t = setInterval(load, 4000); return () => clearInterval(t);
  }, [id]);
  if (!runs) return <p className="small">{t("Loading…")}</p>;
  if (!runs.length) return <p className="small">{t("It has not run yet.")}</p>;
  return (
    <div className="sc-history"><table className="t">
      <thead><tr><th>{t("Time")}</th><th>{t("Result")}</th><th>{t("Why")}</th><th /></tr></thead>
      <tbody>{runs.map((r, i) => {
        const to = runRoute(r);
        return <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{stamp(r.at_ms)}</td><td><RunChip r={r} /></td><td className="small">{r.reason || TRIGGER[r.trigger]}{r.answer && <div className="sc-answer">{t("Its answer: {x}", { x: r.answer })}</div>}{r.reply && <div className="sc-answer sc-reply" title={plain(r.reply)}>{plain(r.reply)}</div>}</td>
          <td>{to && <button className="btn btn--ghost btn--sm" onClick={() => go(to)}>{r.harness ? t("Open the job") : r.flow ? t("Open flow") : r.bot ? (r.result === "started" ? t("Open in chat") : t("Open bot")) : t("Open session")}</button>}</td></tr>;
      })}</tbody>
    </table></div>
  );
}

type Kind = "every15" | "every30" | "hourly" | "daily" | "weekdays" | "weekly" | "manual";
const KINDS: [Kind, string, string][] = [
  ["every15", t("Every 15 minutes"), t("Round the clock, while Rinne is open")], ["every30", t("Every 30 minutes"), t("Round the clock, while Rinne is open")],
  ["hourly", t("Every hour"), t("At the minute you pick")], ["daily", t("Every day"), t("At the time you pick")], ["weekdays", t("Every weekday"), t("Monday to Friday")],
  ["weekly", t("On some days"), t("The days you pick")], ["manual", t("When you press Run now"), t("Or when a program calls its webhook")],
];
const MODELS: Record<string, string> = { opus: t("Opus"), sonnet: t("Sonnet"), haiku: t("Haiku") };
const dayList = (days: number[]) => { const d = [...days].sort((a, b) => a - b).map((i) => DAYS[i]); return d.length < 2 ? d[0] ?? "" : `${d.slice(0, -1).join(", ")} ${t("and")} ${d[d.length - 1]}`; };

/** The first run after `after` on this Mac's clock. ponytail: mirrors When::next_after in core/src/schedule.rs without its
 * clock-change handling; it only shows the coming runs in the dialog, the engine decides the real times. */
function nextAfter(w: When, after: Date): Date | null {
  if (w.kind === "manual") return null;
  if (w.kind === "every" || w.kind === "hourly") {
    const step = w.kind === "every" ? w.minutes : 60, phase = w.kind === "hourly" ? w.minute : 0;
    const d = new Date(after); d.setSeconds(0, 0);
    const m = d.getHours() * 60 + d.getMinutes();
    d.setMinutes(d.getMinutes() + step - ((((m - phase) % step) + step) % step));
    return d;
  }
  for (let i = 0; i < 9; i++) {
    const d = midnight(after, i); d.setMinutes(w.time);
    if (d > after && (w.kind === "weekly" ? w.days.includes(dow(d)) : w.kind === "daily" || dow(d) < 5)) return d;
  }
  return null;
}
const nextRuns = (w: When, n: number) => { const out: Date[] = []; for (let d = nextAfter(w, new Date()); d && out.length < n; d = nextAfter(w, d)) out.push(d); return out; };

/** One underlined part of the sentence. Opens its choices below it. */
function Blank({ open, onOpen, label, title, children }: { open: boolean; onOpen: (o: boolean) => void; label: ReactNode; title: string; children: ReactNode }) {
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) (pop.current?.querySelector<HTMLElement>("[aria-pressed=true]") ?? pop.current?.querySelector<HTMLElement>("button"))?.focus(); }, [open]);
  return (
    <span className="sc-bw" data-open={open || undefined}>
      <button type="button" className="sc-b" aria-expanded={open} aria-haspopup="dialog" onClick={() => onOpen(!open)}>{label}<span className="sc-caret" aria-hidden>{icons.down}</span></button>
      {open && <div ref={pop} className="sc-pop" role="dialog" aria-label={title}>{children}</div>}
    </span>
  );
}

/** New or edit, as one sentence you fill in: when, who runs it and where, what it asks. The rest waits under More options.
 * `target` fixes where it runs (else it is asked for); `at` prefills the day and time. */
export function ScheduleDialog({ schedule, target, at, name: name0, onClose, onSaved, onError }: { schedule?: ScheduleInfo; target?: Target; at?: Date; name?: string; onClose: () => void; onSaved: (id: string) => void; onError: (m: string) => void }) {
  const w0 = schedule?.when;
  const [name, setName] = useState(schedule?.name ?? name0 ?? "");
  const [named, setNamed] = useState(!!(schedule || name0));
  const [prompt, setPrompt] = useState(schedule?.prompt ?? "");
  const [to, setTo] = useState<Target | null>(schedule?.target ?? target ?? null);
  const [kind, setKind] = useState<Kind>(w0 ? (w0.kind === "every" ? (w0.minutes === 30 ? "every30" : "every15") : w0.kind) : at ? "weekly" : "weekdays");
  const [time, setTime] = useState(w0 && "time" in w0 ? w0.time : at ? at.getHours() * 60 + at.getMinutes() : 540);
  const [minute, setMinute] = useState(w0?.kind === "hourly" ? w0.minute : 0);
  const [days, setDays] = useState<number[]>(w0?.kind === "weekly" ? w0.days : at ? [dow(at)] : [0]);
  const [model, setModel] = useState(schedule?.model ?? "");
  const [effort, setEffort] = useState(schedule?.effort ?? "");
  const [missed, setMissed] = useState(schedule?.missed ?? "skip");
  const [on, setOn] = useState(schedule?.on ?? true);
  const [keep, setKeep] = useState(schedule?.keep ?? 0);
  const [wss, setWss] = useState<WsInfo[]>([]);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [flows, setFlows] = useState<FlowRef[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [pop, setPop] = useState<"" | "when" | "who">("");
  const task = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    listWorkspaces().then((l) => { setWss(l); setTo((t) => t ?? (l.length ? { kind: "project", slug: l[0].slug, track: "" } : null)); }).catch((e) => onError(String(e)));
    listBots().then((l) => { setBots(l); setTo((t) => t ?? (l.length ? { kind: "bot", slug: l[0].slug, separate: false } : null)); }).catch(() => {});
    listFlows().then(setFlows).catch(() => {});
  }, []);
  // A click outside an open blank closes it.
  useEffect(() => {
    if (!pop) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".sc-bw[data-open]")) setPop(""); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [pop]);
  const when: When = kind === "every15" ? { kind: "every", minutes: 15 } : kind === "every30" ? { kind: "every", minutes: 30 } : kind === "manual" ? { kind } : kind === "hourly" ? { kind, minute } : kind === "weekly" ? { kind, days, time } : { kind, time };
  const label = (x: Target | null) => !x ? "" : x.kind === "flow" ? flows.find((f) => f.id === x.slug)?.name ?? x.slug : x.kind === "bot" ? bots.find((b) => b.slug === x.slug)?.name ?? x.slug : x.kind === "harness" ? x.name : x.slug;
  /** Until you type a name, it is the first words of what it asks (a flow or a job: its own name). */
  const shown = named ? name : prompt.trim().split(/\s+/).slice(0, 5).join(" ").replace(/[.,;:!?]+$/, "").slice(0, 60) || (to?.kind === "flow" || to?.kind === "harness" ? label(to) : "");
  const need = !prompt.trim() && to?.kind !== "flow" ? t("Write what it should do.") : !to ? t("Pick a project, a bot or a flow.") : kind === "weekly" && !days.length ? t("Pick at least one day.") : !shown.trim() ? t("Give it a name.") : "";
  async function save() {
    if (need || busy || !to) return;
    setBusy(true); setProblem("");
    try { onSaved(await invoke<string>("schedule_save", { schedule: { id: schedule?.id ?? "", name: shown.trim(), prompt, target: to, when, model: to.kind === "project" ? model : "", effort: to.kind === "project" ? effort : "", on, missed, keep } })); }
    catch (e) { setProblem(failed(t("save the schedule"), e)); setBusy(false); }
  }
  const tracks = to?.kind === "project" ? [...new Set(wss.find((x) => x.slug === to.slug)?.sessions.map((x) => x.track).filter(Boolean))] : [];
  const runs = on ? nextRuns(when, 5) : [];
  const diff = [
    to?.kind === "project" && to.track,
    to?.kind === "project" && MODELS[model],
    to?.kind === "project" && effort && t("{x} effort", { x: effort }),
    to?.kind === "project" && keep > 0 && t("Keep: {n}", { n: keep }),
    to?.kind === "bot" && to.separate && t("New chat each run"),
    kind !== "manual" && missed === "run" && t("Runs a missed time once"),
    schedule?.webhook && t("Webhook on"),
    schedule?.github && t("Watches {repo}", { repo: schedule.github.repo }),
  ].filter(Boolean);
  const pickKind = (k: Kind) => { setKind(k); if (k !== "weekly") setPop(""); };
  const pickTo = (x: Target) => { setTo(x); setPop(""); };

  const kindLabel = kind === "weekly" ? (days.length ? t("Every {x}", { x: dayList(days) }) : t("On some days")) : KINDS.find(([k]) => k === kind)![1];
  const whenBlank = (
    <Blank open={pop === "when"} onOpen={(o) => setPop(o ? "when" : "")} label={kindLabel} title={t("When it runs")}>
      {kind === "weekly" && <div className="row sc-days" role="group" aria-label={t("Days")}>{DAYS.map((d, i) => <button key={d} type="button" className="ac-chip" aria-pressed={days.includes(i)} aria-label={d} onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])}>{d.slice(0, 3)}</button>)}</div>}
      {KINDS.map(([k, l, d]) => <button key={k} type="button" className="sc-opt" aria-pressed={kind === k} onClick={() => pickKind(k)}><span><b>{l}</b><span className="small">{d}</span></span></button>)}
    </Blank>
  );
  const timeIn = <input className="sc-time" type="time" aria-label={t("Time")} value={hhmm(time)} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); if (!isNaN(h) && !isNaN(m)) setTime(h * 60 + m); }} />;
  const minuteIn = <input className="sc-time sc-min" type="number" min={0} max={59} aria-label={t("Minutes past the hour")} value={minute} onChange={(e) => setMinute(Math.max(0, Math.min(59, Math.floor(Number(e.target.value) || 0))))} />;
  const whenPart = kind === "hourly" ? t("{every}, at minute {minute}", { every: whenBlank, minute: minuteIn }) : kind === "daily" || kind === "weekdays" || kind === "weekly" ? t("{every} at {time}", { every: whenBlank, time: timeIn }) : whenBlank;

  const whoText = !to ? t("pick who runs it") : to.kind === "project" ? t("Claude in {project}", { project: to.slug }) : to.kind === "bot" ? t("the bot {bot}", { bot: label(to) }) : to.kind === "flow" ? t("the flow {flow}", { flow: label(to) }) : t("the job {job}", { job: to.name });
  const row = (key: string, on: boolean, icon: ReactNode, title: ReactNode, sub: ReactNode, x: Target) => <button key={key} type="button" className="sc-opt" aria-pressed={on} onClick={() => pickTo(x)}><span className="sc-ico">{icon}</span><span><b>{title}</b>{sub}</span></button>;
  const whoBlank = target ? <span className="sc-b sc-b--fixed">{whoText}</span> : (
    <Blank open={pop === "who"} onOpen={(o) => setPop(o ? "who" : "")} label={whoText} title={t("Who runs it, and where")}>
      <p className="sc-pt">{t("Claude, in one of your projects")}</p>
      <p className="small sc-pn">{t("A project is a repo on this Mac that you added to Rinne. Each run starts a new session there, with its own copy of the repo.")}</p>
      {wss.length ? wss.map((x) => row(`p${x.slug}`, to?.kind === "project" && to.slug === x.slug, icons.sessions, x.slug, <><span className="mono small sc-path">{x.repo}</span><span className="small">{t("Branch {x}", { x: x.base })}</span></>, { kind: "project", slug: x.slug, track: "" }))
        : <p className="small sc-pn">{t("No projects yet. Add one in Sessions.")}</p>}
      {bots.length > 0 && <><p className="sc-pt">{t("One of your bots")}</p><p className="small sc-pn">{t("The text goes to the bot's chat, in the repo the bot works in.")}</p>
        {bots.map((b) => row(`b${b.slug}`, to?.kind === "bot" && to.slug === b.slug, icons.bots, b.name, null, { kind: "bot", slug: b.slug, separate: false }))}</>}
      {flows.length > 0 && <><p className="sc-pt">{t("One of your flows")}</p>
        {flows.map((f) => row(`f${f.id}`, to?.kind === "flow" && to.slug === f.id, icons.flow, f.name, null, { kind: "flow", slug: f.id }))}</>}
    </Blank>
  );
  // The task's first sentence, at most ten words, read as part of the sentence above it.
  const first = prompt.trim().split(/(?<=[.!?])\s/)[0].split(/\s+/).filter(Boolean);
  const cut = first.length > 10 || prompt.trim().length > first.join(" ").length;
  const words = first.slice(0, 10).join(" ").replace(/[.,;:!?]+$/, "");
  const excerpt = !words ? "" : (current === "en" && /^[A-Z][a-z]/.test(words) ? words[0].toLowerCase() + words.slice(1) : words) + (cut ? "…" : "");
  const taskBlank = <button type="button" className={`sc-b ${excerpt ? "" : "sc-b--empty"}`} onClick={() => task.current?.focus()}>{excerpt || (to?.kind === "flow" ? t("no input") : t("do what?"))}</button>;
  const sentence = !to || to.kind === "project" ? t("{when}, start {who} and ask it to {task}", { when: whenPart, who: whoBlank, task: taskBlank })
    : to.kind === "bot" ? t("{when}, send {who} this message: {task}", { when: whenPart, who: whoBlank, task: taskBlank })
    : to.kind === "flow" ? t("{when}, run {who} with this input: {task}", { when: whenPart, who: whoBlank, task: taskBlank })
    : t("{when}, run {who} on {task}", { when: whenPart, who: whoBlank, task: taskBlank });
  const box = useRef<HTMLDivElement>(null);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="sc-h" className="sc-overlay" onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); if (pop) setPop(""); else onClose(); }
      if (e.key === "Enter" && e.metaKey) save();
      if (e.key === "Tab" && box.current) { // keep Tab inside the dialog
        const f = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled),input,select,textarea,summary")].filter((x) => x.offsetParent);
        const edge = e.shiftKey ? f[0] : f[f.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      }
    }}>
      <div ref={box} className="card card--pad sc-dialog">
        <div className="row"><h2 id="sc-h">{schedule ? t("Edit schedule") : t("New schedule")}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={onClose} aria-label={t("Close")}>✕</button></div>
        <p className="sc-sent">{sentence}</p>
        <label className="field">{to?.kind === "flow" ? t("Input for the flow (optional)") : to?.kind === "harness" ? t("What the job runs on each time") : t("What it asks, in full")}
          <textarea ref={task} className="textarea" autoFocus={!!schedule || !!target} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={to?.kind === "flow" ? t("Goes where a step says {{input}}") : to?.kind === "harness" ? t("Paste the text it should work on each time.") : t("Read issues opened since yesterday and suggest labels.")} /></label>
        <div className="sc-q" role="status">
          <span className="bs-lbl">{t("Next runs, your Mac’s time")}</span>
          {runs.length ? <div className="sc-runs">{runs.map((d, i) => <span key={+d} className="sc-run" data-next={i === 0 || undefined}><b>{stamp(+d).replace(` ${clock(d)}`, "")}</b><span>{clock(d)}</span></span>)}</div>
            : <p className="small">{!on ? t("It is off, so it does not run on its own.") : kind === "manual" ? t("It runs only when you press Run now, or when a program calls its webhook.") : t("Pick at least one day.")}</p>}
        </div>
        <details className="sc-opts">
          <summary><b>{t("More options")}</b><span>{diff.length ? diff.join(" · ") : t("All at their defaults")}</span></summary>
          <div>
            {to?.kind === "project" && <label className="field">{t("Part of the repo")}<input className="input mono" list="sc-tracks" value={to.track} onChange={(e) => setTo({ ...to, track: e.target.value })} placeholder={t("Whole project")} /><datalist id="sc-tracks">{tracks.map((t) => <option key={t} value={t} />)}</datalist>
              <span className="small" style={{ fontWeight: 400 }}>{t("Its session is told to work in this part. Empty means the whole repo.")}</span></label>}
            {to?.kind === "bot" && <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={to.separate} onChange={(e) => setTo({ ...to, separate: e.target.checked })} />{t("Start a new chat for each run (when the bot is free; the chat before it stays in the list)")}</label>}
            {to?.kind === "project" && <div className="sc-two">
              <label className="field">{t("Model")}<select className="input" value={model} onChange={(e) => setModel(e.target.value)}>{[["", t("Default")], ["opus", t("Opus")], ["sonnet", t("Sonnet")], ["haiku", t("Haiku")]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label className="field">{t("Effort")}<select className="input" value={effort} onChange={(e) => setEffort(e.target.value)}>{["", "low", "medium", "high", "xhigh", "max"].map((v) => <option key={v} value={v}>{v || t("Default")}</option>)}</select></label>
            </div>}
            {to?.kind === "project" && <KeepField value={keep} onChange={setKeep} />}
            {kind !== "manual" && <label className="field">{t("If Rinne was closed or the Mac was asleep at that time")}<select className="input" value={missed} onChange={(e) => setMissed(e.target.value as "skip" | "run")}><option value="skip">{t("Skip it")}</option><option value="run">{t("Run once, next time Rinne is open")}</option></select>
              <span className="small" style={{ fontWeight: 400 }}>{t("If the last run is still working, the next one is skipped.")}</span></label>}
            {schedule && <Webhook id={schedule.id} url={schedule.webhook} on={on} onError={setProblem} />}
            {schedule && <GitHubWatch id={schedule.id} watch={schedule.github ?? null} onError={setProblem} />}
            {!schedule && <p className="small">{t("Webhook: save first, then Edit, to let a program on this Mac start it.")}</p>}
          </div>
        </details>
        {problem && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{problem}</p>}
        <div className="sc-foot">
          <label className="sc-name">{t("Name")}<input className="input" maxLength={60} value={shown} placeholder={t("Filled in from the task")} onChange={(e) => { setNamed(true); setName(e.target.value); }} /></label>
          <label className="row small" style={{ gap: 8 }}><input type="checkbox" role="switch" checked={on} onChange={(e) => setOn(e.target.checked)} />{on ? t("On") : t("Off")}</label>
          <button className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn btn--primary" disabled={busy || !!need} title={need || undefined} onClick={save}>{schedule ? t("Save") : t("Create schedule")} <kbd style={{ border: 0, color: "inherit" }}>⌘↵</kbd></button>
        </div>
      </div>
    </div>
  );
}

/** New issues, pull requests or review comments of a repo start it. Off until you turn it on. */
function GitHubWatch({ id, watch, onError }: { id: string; watch: GhWatch | null; onError: (m: string) => void }) {
  const [w, setW] = useState<GhWatch>(watch ?? { repo: "", issues: true, prs: false, comments: false, every: 15 });
  const [on, setOn] = useState(!!watch);
  const [note, setNote] = useState("");
  const save = (v: GhWatch | null) => invoke("schedule_github", { id, watch: v }).then(() => { setOn(!!v); setNote(v ? t("Watching. What is already there does not start it; only what is new from now on.") : ""); }, (e) => onError(failed(v ? t("watch the repository") : t("stop watching"), e)));
  const box = (k: "issues" | "prs" | "comments", label: string) => <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.checked })} />{label}</label>;
  return (
    <div className="sc-hook">
      <label className="row small" style={{ gap: 8, color: "var(--ink)" }}><input type="checkbox" role="switch" checked={on} onChange={(e) => (e.target.checked ? save(w) : save(null))} disabled={!on && !w.repo.trim()} /><b>{t("GitHub")}</b></label>
      <span className="small">{t("Starts it when something new appears in a repository, looked up with your GitHub CLI (read only). Each item once; its text is added as untrusted data.")}</span>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input className="input mono" aria-label={t("Repository")} placeholder="owner/name" value={w.repo} style={{ flex: "1 1 180px" }} onChange={(e) => setW({ ...w, repo: e.target.value.trim() })} />
        <label className="row small" style={{ gap: 6 }}>{t("every")}<select className="input" aria-label={t("Look every")} value={w.every} onChange={(e) => setW({ ...w, every: Number(e.target.value) })}>{[5, 15, 30, 60, 240, 1440].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : m === 1440 ? "day" : `${m / 60} h`}</option>)}</select></label>
      </div>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>{box("issues", t("New issues"))}{box("prs", t("New pull requests"))}{box("comments", t("Review comments"))}{on && <button className="btn btn--secondary btn--sm" onClick={() => save(w)}>{t("Save watch")}</button>}</div>
      {note && <span className="small" role="status">{note}</span>}
    </div>
  );
}

function Webhook({ id, url, on, onError }: { id: string; url: string | null; on: boolean; onError: (m: string) => void }) {
  const [now, setNow] = useState(url);
  const [copied, setCopied] = useState(false);
  const set = (v: boolean) => invoke<string | null>("schedule_webhook", { id, on: v }).then((u) => { setNow(u); setCopied(false); }, (e) => onError(failed(v ? t("turn the webhook on") : t("turn the webhook off"), e)));
  return (
    <div className="sc-hook">
      <label className="row small" style={{ gap: 8, color: "var(--ink)" }}><input type="checkbox" role="switch" checked={!!now} onChange={(e) => set(e.target.checked)} /><b>{t("Webhook")}</b></label>
      <span className="small">{t("A program on this Mac can start it with a POST to a secret address. What it sends (up to 64 KB) is added to the prompt, marked as untrusted data. At most one call every 10 seconds.")}</span>
      {now && <>
        <div className="row" style={{ gap: 8 }}><input className="input mono" readOnly aria-label={t("Webhook address")} value={now} style={{ flex: 1, minWidth: 0 }} onFocus={(e) => e.target.select()} />
          <button className="btn btn--secondary btn--sm" onClick={() => navigator.clipboard.writeText(now).then(() => setCopied(true), () => onError(t("Could not copy. Select the address and press ⌘C.")))}>{copied ? t("Copied") : t("Copy")}</button></div>
        <span className="small">{t("Keep it secret: whoever has it can start this. Turning it off and on makes a new address.")}{on ? "" : t(" It answers only while the schedule is on.")}</span>
      </>}
    </div>
  );
}

type Entry = { key: string; id: string; name: string; at: number; run?: ScheduleRun };

/** Past runs and coming runs. Click a free slot to make a schedule then. */
function Calendar({ list, onNew, onEdit, onError }: { list: ScheduleInfo[]; onNew: (at: Date) => void; onEdit: (s: ScheduleInfo) => void; onError: (m: string) => void }) {
  const go = useNav();
  const [view, setView] = useState<"day" | "week" | "month">("week");
  const [day, setDay] = useState(midnight(new Date()));
  const [cal, setCal] = useState<Cal>({ runs: [], coming: [] });
  const first = view === "day" ? day : view === "week" ? midnight(day, -dow(day)) : (() => { const m = new Date(day.getFullYear(), day.getMonth(), 1); return midnight(m, -dow(m)); })();
  const n = view === "day" ? 1 : view === "week" ? 7 : 42;
  const days = Array.from({ length: n }, (_, i) => midnight(first, i));
  const end = midnight(first, n);
  const sig = list.map((s) => `${s.id}${s.on}${s.next_ms}${s.last?.at_ms}`).join();
  useEffect(() => {
    let live = true;
    invoke<Cal>("schedule_calendar", { fromMs: +first, toMs: +end }).then((c) => live && setCal(c), (e) => onError(failed(t("load the calendar"), e)));
    return () => { live = false; };
  }, [+first, +end, sig]);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { if (view !== "month" && scroller.current) scroller.current.scrollTop = 7 * 44; }, [view]);

  const step = (d: number) => setDay(view === "month" ? new Date(day.getFullYear(), day.getMonth() + d, 1) : midnight(day, d * n));
  const today = +midnight(new Date());
  const nameOf = (id: string) => list.find((s) => s.id === id)?.name ?? "";
  const byDay = new Map<number, Entry[]>();
  const add = (e: Entry) => { const k = +midnight(new Date(e.at)); byDay.set(k, [...(byDay.get(k) ?? []), e]); };
  cal.runs.forEach((r, i) => add({ key: `r${i}`, id: r.id, name: r.name, at: r.at_ms, run: r }));
  cal.coming.forEach(([id, at]) => add({ key: `${id}${at}`, id, name: nameOf(id), at }));
  /** More than three of one schedule on a day (every 15 minutes…) become one line, so they don't bury the rest. */
  const split = (d: Date) => {
    const all = (byDay.get(+d) ?? []).sort((a, b) => a.at - b.at);
    const per = new Map<string, Entry[]>();
    for (const e of all) per.set(e.id, [...(per.get(e.id) ?? []), e]);
    return { single: all.filter((e) => per.get(e.id)!.length <= 3), many: [...per.values()].filter((v) => v.length > 3) };
  };
  const chip = (e: Entry) => {
    const s = list.find((x) => x.id === e.id), to = e.run && runRoute(e.run);
    const label = `${clock(e.at)} ${e.name}${e.run ? `, ${RESULT[e.run.result][0]}${e.run.reason ? `: ${e.run.reason}` : ""}` : t(", coming")}`;
    return <button key={e.key} className={`sc-ev ${e.run ? `sc-ev--${e.run.result}` : ""}`} title={label} aria-label={label} onClick={() => (to ? go(to) : s && onEdit(s))}><span className="sc-evt">{clock(e.at)}</span> {e.name}</button>;
  };
  const band = (v: Entry[]) => {
    const s = list.find((x) => x.id === v[0].id), ran = v.filter((e) => e.run?.result === "started").length, bad = v.filter((e) => e.run?.result === "failed").length, skip = v.filter((e) => e.run?.result === "skipped").length, next = v.filter((e) => !e.run).length;
    const text = [ran && `${ran} ran`, bad && `${bad} failed`, skip && `${skip} skipped`, next && t("{next} to come", { next: next })].filter(Boolean).join(", ");
    return <button key={v[0].id} className={`sc-ev ${bad ? "sc-ev--failed" : ran || skip ? "sc-ev--started" : ""}`} title={`${v[0].name}: ${text}`} onClick={() => s && onEdit(s)}>{v[0].name} · {text}</button>;
  };
  /** Arrow keys move between slots; only one is in the Tab order. */
  const [at, setAt] = useState<[number, number]>([0, 9]);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const b = e.target as HTMLElement, d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d || !b.dataset.slot) return;
    const [c, r] = b.dataset.slot.split(",").map(Number);
    const next = e.currentTarget.querySelector<HTMLElement>(`[data-slot="${c + d[0]},${r + d[1]}"]`);
    if (next) { e.preventDefault(); setAt([c + d[0], r + d[1]]); next.focus(); }
  };
  const slot = (c: number, r: number, when: Date, body: ReactNode, cls = "", head?: ReactNode) => {
    const label = t("New schedule on {x} at {clock}", { x: DAYS[dow(when)], clock: clock(when) });
    const cols = view === "month" ? 7 : n, rows = view === "month" ? 6 : 24;
    const tab = c === Math.min(at[0], cols - 1) && r === Math.min(at[1], rows - 1);
    return <div key={`${c},${r}`} className={`sc-cell ${cls}`}><button className="sc-slot" data-slot={`${c},${r}`} tabIndex={tab ? 0 : -1} aria-label={label} title={label} onClick={() => onNew(when)} />{head}{body}</div>;
  };
  const title = view === "day" ? day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : view === "month" ? day.toLocaleDateString([], { month: "long", year: "numeric" }) : `${first.toLocaleDateString([], { day: "numeric", month: "short" })} – ${midnight(end, -1).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}`;
  const parts = days.map(split);
  return (
    <section className="card sc-cal" aria-label={t("Calendar")}>
      <div className="row sc-calhead">
        <button className="btn--icon" aria-label={t("Earlier")} onClick={() => step(-1)}>{icons.back}</button>
        <button className="btn--icon" aria-label={t("Later")} onClick={() => step(1)}><span style={{ display: "inline-flex", transform: "rotate(180deg)" }}>{icons.back}</span></button>
        <button className="btn btn--ghost btn--sm" onClick={() => setDay(midnight(new Date()))}>{t("Today")}</button>
        <h2 aria-live="polite">{title}</h2>
        <div className="seg sx-seg" role="tablist" aria-label={t("Calendar range")} style={{ marginLeft: "auto" }}>{(["day", "week", "month"] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>)}</div>
      </div>
      {view === "month" ? (
        <div className="sc-month" onKeyDown={keys}>
          {DAYS.map((d) => <span key={d} className="eyebrow sc-dayname">{d.slice(0, 3)}</span>)}
          {days.map((d, i) => {
            const { single, many } = parts[i], room = Math.max(0, 3 - many.length), more = single.length - room + Math.max(0, many.length - 3);
            return slot(i % 7, Math.floor(i / 7), new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9), <>
              {many.slice(0, 3).map(band)}{single.slice(0, room).map(chip)}
              {more > 0 && <button className="sc-more" onClick={() => { setDay(d); setView("day"); }}>{count(more, "more run")}</button>}
            </>, d.getMonth() === day.getMonth() ? "" : "sc-cell--out", <span className={`sc-num ${+d === today ? "sc-num--today" : ""}`}>{d.getDate()}</span>);
          })}
        </div>
      ) : (
        <div className="sc-scroll" ref={scroller}>
          <div className="sc-week" style={{ gridTemplateColumns: `72px repeat(${n}, minmax(0, 1fr))` }} onKeyDown={keys}>
            <span className="sc-corner" />
            {days.map((d, i) => <div key={+d} className="sc-dayhead"><span className={+d === today ? "sc-num--today" : undefined}>{d.toLocaleDateString([], { weekday: "short", day: "numeric" })}</span>{parts[i].many.map(band)}</div>)}
            {Array.from({ length: 24 }, (_, h) => [
              <span key={`h${h}`} className="sc-hour">{clock(new Date(2000, 0, 1, h))}</span>,
              ...days.map((d, c) => slot(c, h, new Date(d.getFullYear(), d.getMonth(), d.getDate(), h), parts[c].single.filter((e) => new Date(e.at).getHours() === h).map(chip))),
            ])}
          </div>
        </div>
      )}
    </section>
  );
}
