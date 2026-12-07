import { CSSProperties, KeyboardEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SessionView, { DropPane, TrustCard } from "./SessionView";
import { useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { usePending } from "./Inbox";
import { ScheduleDialog, ScheduleMark } from "./Schedule";
import { pick } from "../pick";
import { agentStatus, byStatus, RANK, since, Status, STATUS, StatusChip } from "../status";
import { api, count, failed, Hit, insight, WorkflowInfo } from "../api";
import { Conversation, Marked, Over } from "./Search";
import { NewSession, nameRoom } from "./sessions/NewSession";
import { AskLine, RowMenu } from "./sessions/RowMenu";
import type { Template } from "./project/client";
import { CallDiff, FILE_TOOLS } from "./project/Changes";
import { FilePanel, isDone as projectDone, proj, ProjectFiles, ProjectGit, ProjectMenuItems, ProjectOverview, ProjectPlan, ProjectSettings, ProjectTasks, ProjState, TabProps } from "./Project";
import { Pick } from "./harness/Pick";
import { t, t as tr } from "../i18n";

export type SessInfo = { name: string; task: string; status: string; created_ms: number; terminal: string; state: string | null; activity: string | null; changes: string[]; ahead: number; copy: string; track: string; last_ms?: number | null; scheduled?: boolean; title?: string; star?: boolean; archived?: boolean; mark?: string; kind?: string; bot?: string | null; branch?: string; cc_title?: string };
export type WsInfo = { slug: string; repo: string; base: string; sessions: SessInfo[]; overlaps: Record<string, string[]>; escalations: unknown[] };

export const listWorkspaces = () => invoke<WsInfo[]>("workspace_list");
/** Bots run by themselves and live on the Bots page: no row, pane or terminal for them here. */
const withoutBots = (l: WsInfo[]) => l.map((w) => ({ ...w, sessions: w.sessions.filter((s) => !s.bot) }));

const initials = (s: string) => s.split(/[-_ ]/).map((w) => w[0]?.toUpperCase()).join("").slice(0, 2);
/** Project badge colours: token pairs that hold in light and dark. Picked by name, so a project keeps its colour. */
const TINTS = [["--blue-bg", "--blue"], ["--ok-bg", "--ok"], ["--lock-bg", "--lock"], ["--warn-bg", "--warn"], ["--surface-3", "--ink-2"]];
function Badge({ slug, size = 32 }: { slug: string; size?: number }) {
  const [bg, fg] = TINTS[[...slug].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
  return <span aria-hidden="true" className="sx-badge" style={{ width: size, height: size, background: `var(${bg})`, color: `var(${fg})`, fontSize: size < 28 ? 11 : 12 }}>{initials(slug)}</span>;
}
const DOT: Record<Status, string> = { needs: "var(--warn-dot)", working: "var(--accent)", finished: "var(--ok)", idle: "var(--line-strong)", new: "var(--line-strong)", starting: "var(--line-strong)", stopped: "var(--danger-dot)", merged: "var(--ok)" };
/** Last sign of life: Claude Code's transcript, else when the session started. */
const lastMs = (s: SessInfo) => s.last_ms ?? s.created_ms;
/** Your Rinne rename, else Claude Code's title, else the first message (until Claude names it); never the name. */
export const sessTitle = (s: SessInfo) => s.title || s.cc_title || s.task || (s.kind === "shell" ? t("Plain terminal") : t("New session"));
/** A stable hue per name, so a name chip keeps its colour everywhere. */
export const nameHue = (s: string) => { let h = 0; for (const c of s) h = (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0; return h % 360; };
const title = sessTitle;

export const sessStatus = (s: SessInfo, waiting: boolean): Status => (s.status === "merged" ? "merged" : agentStatus(s.state, s.activity, waiting));
export function stateChip(s: SessInfo, waiting: boolean) {
  return <StatusChip s={sessStatus(s, waiting)} title={s.state === "live" && s.activity === "trust" ? t("Claude Code asks whether to trust this folder") : undefined} />;
}

type Group = "time" | "track" | "state";
type View = "sessions" | "overview" | "plan" | "files" | "git" | "settings";
const TABS: [View, string, string][] = [["overview", t("Overview"), t("Tracks and every session in this project")], ["plan", t("Plan"), t("Phases and what is left")], ["files", t("Files"), t("Files of the repo and of each session’s copy")], ["git", t("Git"), t("Branches, changed files, merge and pull requests")], ["settings", t("Settings"), t("This project’s name, notes and settings")]];
type Filter = "" | "running" | "pinned" | "today" | "archived";
const FILTERS: [Filter, string][] = [["running", t("Running")], ["pinned", t("Pinned")], ["today", t("Today")], ["archived", t("Archived")]];
type Sort = "last" | "new" | "name";
const loadSort = (): Sort => { try { const v = localStorage.getItem("sessions-sort"); return v === "new" || v === "name" ? v : "last"; } catch { return "last"; } };
/** What the window showed when the page was last open, so ⌘-click in All sessions can add to it. */
let lastPanes: string[] = [];
const starIcon = (on: boolean) => <svg width="14" height="14" viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" aria-hidden="true"><path d="M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z" /></svg>;
const refreshIcon = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6" /></svg>;
const loadGroup = (): Group => { try { const g = localStorage.getItem("sessions-group"); return g === "track" || g === "state" ? g : "time"; } catch { return "time"; } };
/** Like icons.panel, with rows in its side: the sessions list, not the projects. */
const listIcon = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16M6 8.5h3M6 12h3M6 15.5h3" /></svg>;
const DAY = 86400e3;
const TIME_GROUPS = [t("Now"), t("Earlier this week"), t("Earlier this month"), t("Older")];
/** Now = busy, waiting on you, or active in the last hour; then by the age of its last activity. */
const timeGroup = (s: SessInfo, k: Status) => { const age = Date.now() - lastMs(s); return k === "working" || k === "needs" || age < 3600e3 ? 0 : age < 7 * DAY ? 1 : age < 30 * DAY ? 2 : 3; };

/** A side column takes at most 30% of the window, so the terminal always keeps the larger part. Pane shares are percent. */
const PROJECTS = { min: 160, def: 200 }, SESSIONS = { min: 180, def: 240 }, MIN_SHARE = 15;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** Column widths (px), pane shares (by number of panes) and what is hidden: kept on this Mac. Missing = default. */
type Layout = { projects?: number; sessions?: number; panes?: Record<number, number[]>; fold?: boolean; hideList?: boolean };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
function loadLayout(): Layout {
  try {
    const l = JSON.parse(localStorage.getItem("sessions-layout") ?? "{}");
    const panes = Object.fromEntries(Object.entries(l.panes ?? {}).filter(([n, v]) => Array.isArray(v) && v.length === Number(n) && v.every((x) => (num(x) ?? 0) >= MIN_SHARE - 0.01) && Math.abs(v.reduce((a, b) => a + b, 0) - 100) < 1)) as Layout["panes"];
    return { projects: num(l.projects), sessions: num(l.sessions), panes, fold: bool(l.fold), hideList: bool(l.hideList) };
  } catch { return {}; }
}

function useWidth() {
  const [w, setW] = useState(innerWidth);
  useEffect(() => { const f = () => setW(innerWidth); addEventListener("resize", f); return () => removeEventListener("resize", f); }, []);
  return w;
}

/** Drag to resize what is on its left; ←/→ when focused, double-click to reset. `percent`: value is a share of the row. */
function Divider({ label, value, min, max, percent, onChange, onReset }: { label: string; value: number; min: number; max: number; percent?: boolean; onChange: (v: number) => void; onReset: () => void }) {
  const drag = useRef<{ x: number; value: number; unit: number; next: number; frame: number } | null>(null);
  const apply = useRef(onChange);
  apply.current = onChange;
  useEffect(() => () => cancelAnimationFrame(drag.current?.frame ?? 0), []);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, value, unit: percent ? 100 / e.currentTarget.parentElement!.clientWidth : 1, next: value, frame: 0 };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.next = clamp(d.value + (e.clientX - d.x) * d.unit, min, max);
    d.frame ||= requestAnimationFrame(() => { d.frame = 0; apply.current(d.next); }); // one layout (and terminal fit) per frame
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.frame) { cancelAnimationFrame(d.frame); apply.current(d.next); }
  };
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} tabIndex={0} className="sx-divider" title={t("Drag to resize. Double-click to reset.")}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={onReset}
      onKeyDown={(e) => {
        const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (d) { e.preventDefault(); onChange(clamp(value + d * (percent ? 2 : 16), min, max)); }
      }} />
  );
}

/** S1–S4 · Sessions: projects › sessions › session window. Overview, Files and Git open in place of the last two. */
export default function Sessions({ open, create, beside: openBeside, pick: openPicking, onError }: { open?: string; create?: boolean; beside?: boolean; pick?: boolean; onError: (m: string) => void }) {
  const go = useNav();
  const pending = usePending();
  const [list, setList] = useState<WsInfo[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<View>("sessions");
  /** Terminals shown in the window, across projects; each project shows its own (by the `<slug>--` prefix). */
  const [panes, setPanes] = useState<string[]>(openBeside ? lastPanes : open?.includes("--") ? [open] : []);
  /** The session in pick mode (its terminal): the window shows it as a conversation to pick a Harness job from. */
  const [picking, setPicking] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  /** The New session popover: "list" = dropped from the list's +, "float" = under the top bar's New session. */
  const [dialog, setDialog] = useState<false | "list" | "float">(create ? "float" : false);
  const [note, setNote] = useState("");
  /** Asked for from a row: the Git tab opens with this question. */
  const [discarding, setDiscarding] = useState<string | null>(null);
  /** The branch the Git tab picks when it opens (Review in Git, Open in Git). */
  const [gitPick, setGitPick] = useState<string | null>(null);
  /** The file the Files tab opens. */
  const [file, setFile] = useState<{ at: string; rel: string } | undefined>();
  const [marks, setMarks] = useState<Record<string, ProjState>>({});
  const [naming, setNaming] = useState(false);
  const [tasks, setTasks] = useState(false);
  /** The waiting file change shown under a pane's "Needs you" bar. */
  const [peek, setPeek] = useState<number | null>(null);
  const [newTrack, setNewTrack] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const newSession = (o?: { track?: string; prompt?: string }, at: "list" | "float" = "float") => { setNewTrack(o?.track ?? ""); setNewPrompt(o?.prompt ?? ""); setDialog(at); started.current?.(null); return new Promise<string | null>((r) => { started.current = r; }); };
  /** Who asked for the New session form: told its terminal, or null when it is closed. */
  const started = useRef<((term: string | null) => void) | null>(null);
  const closeNew = (term: string | null) => { setDialog(false); started.current?.(term); started.current = null; };
  const plus = useRef<HTMLButtonElement>(null);
  /** The row of a session just started: a short glow where it lands in the list. */
  const [glow, setGlow] = useState("");
  /** A session just started or resumed: its terminal shows at once, not after the list has caught up with it. */
  const [fresh, setFresh] = useState("");
  const startedNew = (term: string) => { setGlow(term); setTimeout(() => setGlow((g) => (g === term ? "" : g)), 3000); setFresh(term); refresh().then(() => setFresh((f) => (f === term ? "" : f))); show(term); };
  // ⌘N from the menu bar while this page is open (App.tsx): open here, in the project shown.
  useEffect(() => { const f = () => newSession(); window.addEventListener("rinne-new-session", f); return () => window.removeEventListener("rinne-new-session", f); }, []);
  const [filter, setFilter] = useState<Filter>("");
  const [sort, setSortState] = useState<Sort>(loadSort);
  const setSort = (v: Sort) => { setSortState(v); try { localStorage.setItem("sessions-sort", v); } catch {} };
  const [older, setOlder] = useState(false);
  const [titlesOnly, setTitlesOnly] = useState(false);
  const [hits, setHits] = useState<{ q: string; list: Hit[] } | null>(null);
  const [talk, setTalk] = useState<{ path: string; at?: number } | null>(null);
  const [ask, setAsk] = useState<{ kind: "title" | "track"; s: SessInfo } | null>(null);
  const [resuming, setResuming] = useState<SessInfo | null>(null);
  /** What Resume with options hangs from: the button that opened it, or the session's row (from its ⋯ menu). */
  const resumeFrom = useRef<HTMLElement | null>(null);
  const resumeAt = (s: SessInfo, from?: HTMLElement) => { resumeFrom.current = from ?? document.querySelector<HTMLElement>(`.sx-rowbtn[title="${s.name}"], .sx-rowbtn[title^="${s.name} · "]`); setResuming(s); };
  /** F stores `list_limits` in settings.json. */
  const [limits, setLimits] = useState({ count: 30, days: 30 });
  useEffect(() => { invoke<{ list_limits?: { count?: number; days?: number } }>("settings_get").then((v) => setLimits((l) => ({ count: num(v?.list_limits?.count) ?? l.count, days: num(v?.list_limits?.days) ?? l.days }))).catch(() => {}); }, []);
  const [group, setGroupState] = useState<Group>(loadGroup);
  const setGroup = (g: Group) => { setGroupState(g); try { localStorage.setItem("sessions-group", g); } catch {} };
  const [qProj, setQProj] = useState("");
  const [qSess, setQSess] = useState("");
  const [doneOpen, setDoneOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const width = useWidth();
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const setLayout = (p: Partial<Layout>) => setLayoutState((l) => ({ ...l, ...p }));
  useEffect(() => { try { localStorage.setItem("sessions-layout", JSON.stringify(layout)); } catch {} }, [layout]);
  const folded = layout.fold ?? (width < 1440 && !!list?.length); // with no project yet, keep New project spelled out
  const setFoldPref = (fold: boolean) => setLayout({ fold });
  const sideMax = Math.floor(width * 0.3);
  const projW = clamp(layout.projects ?? PROJECTS.def, PROJECTS.min, sideMax), sessW = clamp(layout.sessions ?? SESSIONS.def, SESSIONS.min, sideMax);
  // ⌘\ hides or shows the sessions list, from the terminal too (capture: before xterm sees the key).
  useEffect(() => {
    if (view !== "sessions") return;
    const f = (e: globalThis.KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.code !== "Backslash" || document.querySelector("[role=dialog]")) return;
      e.preventDefault(); e.stopPropagation();
      setLayoutState((l) => ({ ...l, hideList: !l.hideList }));
    };
    addEventListener("keydown", f, true);
    return () => removeEventListener("keydown", f, true);
  }, [view]);
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);

  /** The first project that is neither done nor snoozed. */
  const firstProject = (l: WsInfo[], m: Record<string, ProjState> | null) => l.find((w) => !projectDone(w, m?.[w.slug]) && !((m?.[w.slug]?.snooze_until ?? 0) > Date.now())) ?? l[0];
  const refresh = () => Promise.all([listWorkspaces().then(withoutBots), proj.marks().catch(() => null)]).then(([l, m]) => { setList(l); if (m) setMarks(m); setSel((cur) => (cur && l.some((w) => w.slug === cur) ? cur : null) ?? (l.length ? (open ? l.find((w) => w.sessions.some((s) => s.terminal === open))?.slug ?? firstProject(l, m).slug : firstProject(l, m).slug) : null)); }).catch((e) => onError(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, []);
  useEffect(() => { api.workflowList().then(setWorkflows).catch(() => {}); }, []);
  useEffect(() => { if (open) setView("sessions"); }, [open]);
  // ⌘N belongs to the menu bar (App.tsx opens this page with create). After Trust and continue, look again soon.
  useEffect(() => { const f = () => setTimeout(refresh, 800); window.addEventListener("rinne-trusted", f); return () => window.removeEventListener("rinne-trusted", f); }, []);

  useEffect(() => {
    if (!open || !list) return;
    const hit = list.flatMap((w) => w.sessions.map((s) => [w, s] as const)).find(([, s]) => s.terminal === open || s.name === open);
    if (!hit) return;
    setSel(hit[0].slug);
    const t = hit[1].terminal;
    if (!openBeside) { show(t); if (openPicking) setPicking(t); return; }
    setView("sessions");
    setPanes((p) => { const same = p.filter((x) => prefix(x) === prefix(t)); return same.includes(t) ? p : same.length >= 4 ? [t, ...p.filter((x) => prefix(x) !== prefix(t))] : [...p, t]; });
  }, [open, list === null]);
  const ws = list?.find((w) => w.slug === sel);
  // A session that did a job well (Git tab): pick mode in the session window, to make a Harness job from its parts.
  const makeJob = (session: string) => { const s = ws?.sessions.find((x) => x.name === session); if (s) { setView("sessions"); setPicking(s.terminal); } };
  const pickS = ws?.sessions.find((x) => x.terminal === picking);
  const waitingOn = new Set(pending.map((p) => p.session));
  const isWaiting = (s: SessInfo) => waitingOn.has(s.terminal);
  const st = (s: SessInfo) => sessStatus(s, isWaiting(s));
  const active = ws?.sessions.filter((s) => s.status === "active") ?? [];

  const [notGit, setNotGit] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  async function detach() {
    try { await proj.remove(ws!.slug); setRemoving(false); setSel(null); refresh(); } catch (e) { setRemoving(false); onError(failed(t("remove the project"), e)); }
  }
  /** Starter notes for the project being added: a template's name, "" = none. */
  const [tpl, setTpl] = useState("");
  const [tpls, setTpls] = useState<Template[]>([]);
  useEffect(() => { if (addOpen) proj.templates().then(setTpls).catch(() => setTpls([])); }, [addOpen]);
  const added = (slug: string) => {
    setAdding(""); setAddOpen(false); setSel(slug); setView("sessions"); refresh();
    if (tpl) proj.templateApply(slug, tpl).then((w) => w.length && setNote(t("Started the project’s notes from “{tpl}”: {join}. See them on the Settings tab.", { tpl: tpl, join: w.join(", ") })), (e) => onError(failed(t("use the template"), e)));
  };
  async function addRepo(path = adding) {
    setNotGit(null);
    try { added(await invoke<string>("workspace_add", { repo: path })); }
    catch (e) { const m = String(e); if (m.includes("not a git repository")) setNotGit(path); else onError(failed(t("add the repo"), e)); }
  }
  async function setUpGit() {
    try { const slug = await invoke<string>("workspace_init", { path: notGit }); setNotGit(null); added(slug); } catch (e) { onError(failed(t("set up git"), e)); }
  }
  async function chooseRepo() {
    const p = await pick("folder", t("Choose a git repository")).catch(() => null);
    if (p) addRepo(p);
  }
  const prefix = (term: string) => term.slice(0, term.indexOf("--") + 2);
  /** Show one session in the window, in place of whatever its project showed. */
  function show(term: string) { kept.current.delete(term); setPicking(null); setPanes((p) => [term, ...p.filter((x) => prefix(x) !== prefix(term))]); setView("sessions"); }
  // ponytail: side by side caps at 4, like before; more would leave each terminal too narrow to use.
  const beside = (term: string) => setPanes((p) => (shown.includes(term) || shown.length >= 4 ? p : [...p.filter((x) => prefix(x) !== prefix(term)), ...shown, term]));
  const closePane = (term: string) => setPanes((p) => p.filter((x) => x !== term));

  // What the window shows: this project's chosen sessions, else the one that needs you, else its newest active one.
  const mine = ws ? panes.filter((t) => prefix(t) === `${ws.slug}--`) : [];
  const fallback = [...active].sort((a, b) => Number(st(b) === "needs") - Number(st(a) === "needs") || b.created_ms - a.created_ms)[0]?.terminal;
  const shown = mine.length ? mine : fallback ? [fallback] : [];

  const shares = layout.panes?.[shown.length] ?? shown.map(() => 100 / shown.length);
  const setShares = (s: number[]) => setLayout({ panes: { ...layout.panes, [shown.length]: s } });

  useEffect(() => { lastPanes = [...panes.filter((t) => !ws || prefix(t) !== `${ws.slug}--`), ...shown]; });
  // Opening a session clears its mark, once you can see it. One you marked unread by hand keeps it until you open it again.
  const kept = useRef(new Set<string>());
  const edit = (s: SessInfo, change: Partial<Pick<SessInfo, "star" | "archived" | "title" | "track" | "mark">>) =>
    invoke("session_edit", { slug: ws!.slug, name: s.name, change }).then(refresh).catch((e) => onError(failed(`change ${s.name}`, e)));
  useEffect(() => {
    if (view !== "sessions" || !document.hasFocus()) return;
    for (const s of ws?.sessions ?? []) if (s.mark && shown.includes(s.terminal) && !kept.current.has(s.terminal)) edit(s, { mark: "" });
  }, [list, shown.join(), view]);

  async function fork(s: SessInfo) {
    const taken = new Set(ws!.sessions.map((x) => x.name));
    const room = nameRoom(ws!.slug);
    const make = (n: number) => { const end = n > 1 ? `-fork-${n}` : "-fork"; return (s.name.replace(/^(bot-)+/, "") || "session").slice(0, Math.max(1, room - end.length)).replace(/-+$/, "") + end; };
    let n = 1;
    while (taken.has(make(n))) n++;
    try { const t = await invoke<string>("session_fork", { slug: ws!.slug, name: s.name, newName: make(n) }); await refresh(); show(t); } catch (e) { onError(failed(`fork ${s.name}`, e)); }
  }
  const transcript = (s: SessInfo) => invoke<string | null>("session_transcript", { slug: ws!.slug, name: s.name });
  async function messages(s: SessInfo) {
    try { const p = await transcript(s); if (p) setTalk({ path: p }); else setNote(t("{name} has no conversation yet.", { name: s.name })); } catch (e) { onError(failed(t("open the conversation"), e)); }
  }
  async function copyId(s: SessInfo) {
    try {
      const id = (await transcript(s))?.split("/").pop()?.replace(/\.jsonl$/, "");
      if (!id) return setNote(t("{name} has no conversation yet, so it has no id.", { name: s.name }));
      await navigator.clipboard.writeText(id);
      setNote(t("Copied the session id {id}.", { id: id }));
    } catch (e) { onError(failed(t("copy the session id"), e)); }
  }

  // Sessions list: search (titles here, conversations from the backend), then the filter, sort and grouping.
  const q = qSess.trim().toLowerCase();
  useEffect(() => {
    if (q.length < 2 || titlesOnly) { setHits(null); return; }
    let on = true;
    const t = setTimeout(() => insight.search(q, false).then((l) => { if (on) setHits({ q, list: l.filter((h) => h.kind === "message") }); }).catch((e) => { if (on) onError(failed(tr("search the conversations"), e)); }), 250);
    return () => { on = false; clearTimeout(t); };
  }, [q, titlesOnly]);
  const said = (s: SessInfo) => (hits?.q === q && q ? hits.list.find((h) => h.terminal === s.terminal) : undefined);
  const inTitle = (s: SessInfo) => q.split(/\s+/).every((w) => `${s.title ?? ""} ${s.name} ${s.task} ${s.track}`.toLowerCase().includes(w));
  const midnight = new Date().setHours(0, 0, 0, 0);
  const passes = (s: SessInfo) => filter === "archived" ? s.archived : (!!q || !s.archived) && (filter === "running" ? s.state === "live" : filter === "pinned" ? s.star : filter === "today" ? lastMs(s) >= midnight : true);
  const all = (ws?.sessions ?? []).filter((s) => passes(s) && (!q || inTitle(s) || !!said(s)))
    .sort((a, b) => (sort === "name" ? title(a).localeCompare(title(b)) : sort === "new" ? b.created_ms - a.created_ms : lastMs(b) - lastMs(a)));
  const pinned = filter === "archived" ? [] : all.filter((s) => s.star);
  // "+N older": idle, unmarked sessions past the count or the age. A search or a filter shows everything it finds.
  const rank = new Map([...all].sort((a, b) => lastMs(b) - lastMs(a)).map((s, i) => [s.name, i]));
  const isOld = (s: SessInfo) => !q && !filter && !s.star && !s.mark && s.state !== "live" && !shown.includes(s.terminal) && (Date.now() - lastMs(s) > limits.days * DAY || rank.get(s.name)! >= limits.count);
  const nOlder = all.filter(isOld).length;
  const found = all.filter((s) => !pinned.includes(s) && (older || !isOld(s)));
  const groups: [string, SessInfo[]][] = [[t("Pinned"), pinned] as [string, SessInfo[]]].concat(
    group === "time" ? TIME_GROUPS.map((g, i) => [g, found.filter((s) => timeGroup(s, st(s)) === i)])
      : group === "track" ? [...new Set(found.map((s) => s.track))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((t) => [t || tr("No track"), found.filter((s) => s.track === t)])
        : (Object.keys(RANK) as Status[]).sort((a, b) => RANK[a] - RANK[b]).map((k) => [STATUS[k].label, found.filter((s) => st(s) === k)]));

  // A session started from a workflow (workflow_run names its task "<workflow>: <inputs>"): show where the run is.
  const first = ws?.sessions.find((s) => s.terminal === shown[0]);
  const wf = first && workflows.find((w) => first.task.startsWith(`${w.name}: `));
  const [prog, setProg] = useState<{ steps: string[]; step: number } | null>(null);
  useEffect(() => {
    setProg(null);
    if (!wf || !ws || !first) return;
    const tick = () => api.progress(wf.name, ws.slug, first.name).then(setProg).catch(() => setProg(null));
    tick(); const t = setInterval(tick, 4000); return () => clearInterval(t);
  }, [wf?.name, ws?.slug, first?.name]);

  /** ↑/↓ move between rows while the list has focus; ↵ opens (a row is a button). The terminal keeps every other key. */
  const listKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[e.key === "ArrowDown" ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)];
    if (next) { e.preventDefault(); next.focus(); next.scrollIntoView({ block: "nearest" }); }
  };

  const label = (slug: string) => marks[slug]?.label || slug;
  const projects = (list ?? []).filter((w) => !qProj.trim() || `${w.slug} ${label(w.slug)}`.toLowerCase().includes(qProj.trim().toLowerCase()));
  const isDone = (w: WsInfo) => projectDone(w, marks[w.slug]);
  const isSnoozed = (w: WsInfo) => !isDone(w) && (marks[w.slug]?.snooze_until ?? 0) > Date.now();
  const projectRow = (w: WsInfo) => {
    const needs = w.sessions.filter((s) => st(s) === "needs").length;
    const working = w.sessions.filter((s) => st(s) === "working").length;
    const tracks = new Set(w.sessions.map((s) => s.track).filter(Boolean)).size;
    const last = Math.max(0, ...w.sessions.map(lastMs));
    const on = w.slug === sel;
    const flag = needs ? <span className="sx-count" style={{ color: "var(--warn)" }} title={t("{plural} need you", { plural: count(needs, "session") })}><span className="dot" style={{ background: "var(--warn-dot)" }} />{needs}</span>
      : working ? <span className="sx-count" title={`${working} working`}><span className="dot live-dot" style={{ background: "var(--accent)" }} />{working}</span> : null;
    return folded ? (
      <button key={w.slug} className="sx-proj sx-proj--icon" aria-current={on ? "true" : undefined} aria-label={label(w.slug)} title={label(w.slug)} onClick={() => { setSel(w.slug); setView("sessions"); }}>
        <Badge slug={w.slug} />{(needs > 0 || working > 0) && <span className="dot sx-corner" style={{ background: needs ? "var(--warn-dot)" : "var(--accent)" }} />}
      </button>
    ) : (
      <button key={w.slug} className="sx-proj" aria-current={on ? "true" : undefined} onClick={() => { setSel(w.slug); setView("sessions"); }}>
        <Badge slug={w.slug} />
        <span className="sx-text"><b className="sx-trunc" title={label(w.slug) === w.slug ? undefined : w.slug}>{label(w.slug)}</b><span className="sx-meta sx-trunc">{tracks ? `${count(tracks, "track")} · ` : ""}{count(w.sessions.length, "session")}</span></span>
        <span className="sx-side">{flag}{last > 0 && <span className="sx-meta" title={t("Since the last activity in this project")}>{since(last)}</span>}</span>
      </button>
    );
  };
  const activeProjects = projects.filter((w) => !isDone(w) && !isSnoozed(w)), snoozedProjects = projects.filter(isSnoozed), doneProjects = projects.filter(isDone);
  const fold = (name: string, l: WsInfo[], on: boolean, set: (o: boolean) => void) => l.length > 0 && <>
    <button className="eyebrow sx-gh sx-fold" aria-expanded={on} onClick={() => set(!on)}>{on ? "▾" : "▸"} {name} · {l.length}</button>
    {on && l.map(projectRow)}
  </>;

  const addForm = addOpen && (
    <div className="card sx-add">
      <button className="btn btn--primary btn--sm" onClick={chooseRepo}>{t("Choose folder…")}</button>
      <label className="field" style={{ gap: 4 }}>{t("Or type its path")}<div className="row" style={{ gap: 4 }}>
          <input className="input mono" style={{ flex: 1, minWidth: 0, minHeight: 32 }} placeholder="/path/to/repo" value={adding} autoFocus onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && adding.trim()) addRepo(); if (e.key === "Escape") setAddOpen(false); }} />
          <button className="btn btn--secondary btn--sm" disabled={!adding.trim()} onClick={() => addRepo()}>{t("Add")}</button>
        </div>
      </label>
      <span className="small" style={{ fontSize: 12 }}>{t("A git repository on this Mac. ~ works.")}</span>
      <label className="field" style={{ gap: 4 }}>{t("Starter notes")}<select className="input" style={{ minHeight: 32, minWidth: 0 }} value={tpl} onChange={(e) => setTpl(e.target.value)}>
          <option value="">{t("None")}</option>{tpls.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
      </label>
      {tpl && <span className="small" style={{ fontSize: 12 }}>{t("Adds {join} to the project’s notes, if it has none of its own yet.", { join: tpls.find((t) => t.name === tpl)?.files.join(", ") })}</span>}
      {notGit && (
        <div className="card card--attn" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <b style={{ fontSize: 13 }}>{t("That folder isn’t a git repository")}</b>
          <span className="small" style={{ wordBreak: "break-all" }}>{notGit}</span>
          <span className="small">{t("Sessions need git to give each agent its own copy. Set it up here? This runs git init and saves what’s in the folder as a first commit. Nothing is uploaded.")}</span>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}><button className="btn btn--primary btn--sm" onClick={setUpGit}>{t("Set up git here")}</button><button className="btn btn--ghost btn--sm" onClick={() => setNotGit(null)}>{t("Cancel")}</button></div>
        </div>
      )}
    </div>
  );

  const sessionRow = (s: SessInfo) => {
    const k = st(s), on = shown.includes(s.terminal), live = s.state === "live", shell = s.kind === "shell";
    const hit = said(s), marked = !!s.mark && (!on || kept.current.has(s.terminal));
    const gone = s.status !== "active" && t("Its copy was merged.");
    const menuItems = () => [
      ...(live ? [{ label: t("Stop"), run: () => { invoke("session_stop", { slug: ws!.slug, name: s.name }).then(refresh).catch((e) => onError(failed(`stop ${s.name}`, e))); } }] : s.status === "active" ? [{ label: t("Resume with options…"), run: () => resumeAt(s) }] : []),
      ...(shell ? [] : [{ label: t("Fork"), run: () => { fork(s); }, off: gone || undefined }, { label: t("View messages"), run: () => { messages(s); } }, { label: t("Copy session id"), run: () => { copyId(s); } }, { label: t("Make a Harness job from this"), run: () => { show(s.terminal); setPicking(s.terminal); } }]),
      null,
      { label: s.mark ? t("Mark read") : t("Mark unread"), run: () => { if (!s.mark) kept.current.add(s.terminal); edit(s, { mark: s.mark ? "" : "unread" }); } },
      { label: t("Rename…"), run: () => setAsk({ kind: "title", s }) },
      { label: t("Move to track…"), run: () => setAsk({ kind: "track", s }) },
      { label: s.archived ? t("Unarchive") : t("Archive"), run: () => { edit(s, { archived: !s.archived }); }, off: live && !s.archived ? t("Stop it first") : undefined },
      ...(s.status === "active" ? [null, { label: t("Discard…"), danger: true, run: () => { setDiscarding(s.name); setView("git"); } }] : []),
    ];
    return (
      <div key={s.name} className={s.terminal === glow ? "sx-row sx-row--new" : "sx-row"} aria-current={on ? "true" : undefined}>
        <button data-row className="sx-rowbtn" title={s.task ? `${s.name} · ${s.task}` : s.name} onClick={(e) => (e.metaKey && s.status === "active" && shown.length > 0 ? beside(s.terminal) : show(s.terminal))}>
          <span className="sx-trunc sx-title" style={marked ? { fontWeight: 700 } : undefined}>{s.star && <span title={t("Pinned")} aria-label={t("Pinned")} style={{ color: "var(--accent)", marginRight: 6, verticalAlign: -2 }}>{starIcon(true)}</span>}{title(s)}</span>
          <span className="sx-meta2">
            {live ? <span className={`dot ${k === "working" ? "live-dot" : ""}`} title={STATUS[k].label} style={{ background: DOT[k] }} /> : <span style={{ color: k === "stopped" ? "var(--danger)" : k === "merged" ? "var(--ok)" : undefined }}>{STATUS[k].label}</span>}
            {k === "needs" && <span style={{ color: "var(--warn)", fontWeight: 600 }}>{t("Needs you")}</span>}
            {marked && k !== "needs" && <span style={{ color: s.mark === "needs" ? "var(--warn)" : "var(--blue)", fontWeight: 600 }} title={s.mark === "needs" ? t("It asked you something since you last opened it") : t("Not opened since it last finished")}>{s.mark === "needs" ? t("Asked you") : t("Unread")}</span>}
            {s.archived && <span>{t("Archived")}</span>}
            {s.track && <span className="sx-tag sx-trunc" title={t("Track {track}", { track: s.track })}>{s.track}</span>}
            {shell ? <span title={t("Plain terminal")} aria-label={t("Plain terminal")} className="mono">&gt;_</span> : <span className="sx-agent" title={t("Claude Code")} aria-label={t("Claude Code")}>✳</span>}
            <ScheduleMark on={s.scheduled} />
            <span title={s.last_ms ? t("Since its last activity") : t("Since it started")}>{since(lastMs(s))}</span>
            {/* Always shown, even when it repeats the title: it is the name other sessions call it by (@name). */}
            <span className="sx-name sx-hue sx-trunc" style={{ "--h": nameHue(s.name) } as CSSProperties}>{s.name}</span>
          </span>
        </button>
        {hit && <button className="sx-hit" title={t("Open the conversation here")} onClick={() => setTalk({ path: hit.path, at: hit.entry ?? undefined })}><Marked text={hit.snippet} q={q} /></button>}
        <div className="sx-acts">
        <button className="btn--icon" aria-label={s.star ? t("Unpin {name}", { name: s.name }) : t("Pin {name}", { name: s.name })} aria-pressed={!!s.star} title={s.star ? t("Unpin") : t("Pin to the top")} onClick={() => edit(s, { star: !s.star })}>{starIcon(!!s.star)}</button>
        {!on && shown.length > 0 && shown.length < 4 && s.status === "active" && (
          <button className="btn--icon" aria-label={t("Open beside")} title={t("Open beside the session in the window · ⌘-click")} onClick={() => beside(s.terminal)}>{icons.beside}</button>
        )}
        <RowMenu label={t("More for {name}", { name: s.name })} items={menuItems} />
        </div>
      </div>
    );
  };

  const pane = (term: string) => {
    const s = ws?.sessions.find((x) => x.terminal === term);
    const picked = !!s && term === picking;
    return (
      <DropPane key={term} id={term} className="sx-pane" known={!!s} ready={!!s && s.state === "live" && s.activity !== "trust"} files={!s || s.state === "live"} onError={onError}>
        <div className="sx-panehead">
          {(!s || title(s) !== s.name) && <b className="sx-trunc" title={s ? title(s) : term} style={{ fontSize: 14, minWidth: 0 }}>{s ? title(s) : term}</b>}
          {s && <button className="sx-name sx-hue" style={{ "--h": nameHue(s.name) } as CSSProperties} title={t("Copy session name")} onClick={() => navigator.clipboard.writeText(s.name).catch(() => {})}>{s.name}</button>}
          <span className="sx-trunc sx-id small" title={s ? `${s.kind === "shell" ? t("Plain terminal") : t("Claude Code")} · ${s.copy}` : term} style={{ minWidth: 40, flexShrink: 2 }}>{s?.kind === "shell" ? t("Plain terminal") : t("Claude Code")}</span>
          {s && <span style={{ flex: "none" }}>{stateChip(s, isWaiting(s))}</span>}
          <div className="row" style={{ marginLeft: "auto", gap: 4, flex: "none" }}>
            {s && s.kind !== "shell" && <button className="hfc-make" aria-pressed={picked} title={t("Make a Harness job from this")} onClick={() => setPicking(picked ? null : term)}>{icons.harness}<span className="hfc-make-l">{t("Make a Harness job")}</span></button>}
            {s && s.state === "live" && <button className="btn--icon" aria-label={t("Open in Terminal")} title="Open in Terminal. It keeps showing here too; ctrl+\ in Terminal detaches." onClick={() => invoke("session_terminal", { id: term }).catch((e) => onError(String(e)))}>{icons.sessions}</button>}
            {!picked && shown.length < 4 && <RowMenu label={t("Open beside")} tip={t("Open beside")} icon={icons.beside} items={() => {
              const rest = active.filter((x) => !shown.includes(x.terminal)).map((x) => ({ label: x.name, run: () => beside(x.terminal) }));
              // A new session first opens alone (startedNew → show); beside() then puts the panes shown now back next to it.
              return [...rest, ...(rest.length ? [null] : []), { label: t("New session"), run: () => { newSession().then((n) => n && beside(n)); } }];
            }} />}
            {!picked && shown.length > 1 && <button className="btn--icon" aria-label={t("Close pane")} title={t("Close this pane. The session keeps running.")} onClick={() => closePane(term)}>{icons.close}</button>}
          </div>
        </div>
        {picked ? <Pick source={{ kind: "session", slug: ws!.slug, name: s!.name }} onCancel={() => setPicking(null)} /> : <>
        {s && isWaiting(s) && (() => {
          const call = pending.find((p) => p.session === s.terminal && FILE_TOOLS.includes(p.tool_name));
          return <>
            <div role="alert" className="row" style={{ padding: "8px 12px", background: "var(--warn-bg)", color: "var(--warn)", fontSize: 13 }}>
              <span style={{ flex: 1, minWidth: 0 }}><b>{t("Needs you.")}</b> {call ? t("It wants to change {pop}.", { pop: String(call.tool_input.file_path ?? t("a file")).split("/").pop() }) : t("A call is waiting for your approval.")}</span>
              {call && <button className="btn btn--ghost btn--sm" style={{ flex: "none" }} aria-expanded={peek === call.id} onClick={() => setPeek(peek === call.id ? null : call.id)}>{peek === call.id ? t("Hide change") : t("Show change")}</button>}
              <button className="btn btn--secondary btn--sm" style={{ flex: "none" }} onClick={() => go({ page: "inbox", approve: s.terminal })}>{t("Review")}</button>
            </div>
            {call && peek === call.id && <div style={{ padding: "8px 12px", borderBottom: "1px solid var(--line)", background: "var(--surface)" }}><CallDiff session={call.session} tool={call.tool_name} input={call.tool_input} plain={null} /></div>}
          </>;
        })()}
        {s && s.state === "live" && s.activity === "trust" && <div style={{ padding: 12, minWidth: 0 }}><TrustCard id={term} copy={s.copy} onError={onError} /></div>}
        {s?.state === "live" || fresh === term
          ? <div style={{ flex: 1, minHeight: s?.activity === "trust" ? 120 : 200, display: "flex" }}><SessionView id={term} onError={onError} files /></div>
          : !s ? <div className="empty" style={{ flex: 1 }}><p>{t("Starting…")}</p></div>
            : <div className="empty" style={{ flex: 1 }}><h2 style={{ color: "var(--ink)" }}>{s.status === "merged" ? t("This session is merged") : s.state === "finished" ? t("This session ended") : t("This session stopped")}</h2><p>{s.status === "merged" ? t("Its work is in {base}.", { base: ws!.base }) : t("Its own copy and branch are kept.")}</p>
                {s.status === "active" && <button className="btn btn--primary" onClick={() => invoke<string>("session_resume", { slug: ws!.slug, name: s.name }).then(refresh).catch((e) => onError(failed(`resume ${s.name}`, e)))}>{t("Resume")}</button>}
                {s.status === "active" && s.kind !== "shell" && <button className="btn btn--ghost btn--sm" onClick={(e) => resumeAt(s, e.currentTarget)}>{t("Resume with options…")}</button>}</div>}
        </>}
      </DropPane>
    );
  };

  const goTab = (v: View) => { setDiscarding(null); setFile(undefined); setGitPick(null); setView(v); };
  const tab: TabProps = { ws: ws!, onError, onOpenSession: show, onNewSession: newSession, waiting: isWaiting, onOpenGit: (s) => { goTab("git"); setGitPick(s ?? null); } };
  const openFile = (at: string, rel: string) => { setFile({ at, rel }); setView("files"); };
  /** ←/→/Home/End move to a tab and show it, as a click on it would (one tab is in the Tab order at a time). */
  const tabKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")], i = all.indexOf(e.target as HTMLElement), n = all.length;
    const j = ({ ArrowRight: i + 1, ArrowLeft: i + n - 1, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
    if (i < 0 || j === undefined) return;
    e.preventDefault();
    all[j % n].focus();
    goTab(TABS[j % n][0]);
  };
  return (
    <div className="sx">
      <aside className={`sx-projects ${folded ? "sx-projects--folded" : ""}`} style={folded ? undefined : { width: projW }} aria-label={t("Projects")}>
        <div className="row" style={{ gap: 8, flexDirection: folded ? "column" : "row" }}>
          {!folded && <input className="input sx-search" aria-label={t("Search projects")} placeholder={t("Search projects…")} value={qProj} onChange={(e) => setQProj(e.target.value)} />}
          <button className="btn--icon" aria-label={folded ? t("Show projects") : t("Hide projects")} title={folded ? t("Show projects") : t("Hide projects")} aria-expanded={!folded} onClick={() => setFoldPref(!folded)}>{icons.panel}</button>
          {folded && <button className="btn--icon" aria-label={t("New project")} title={t("New project")} onClick={() => { setFoldPref(false); setAddOpen(true); }}>{icons.plus}</button>}
        </div>
        {!folded && <button className="btn btn--secondary btn--sm" style={{ width: "100%" }} aria-expanded={addOpen} onClick={() => setAddOpen(!addOpen)}>{t("{plus}New project", { plus: icons.plus })}</button>}
        {!folded && addForm}
        <div className="sx-projlist">
          {!folded && activeProjects.length > 0 && <span className="eyebrow sx-gh">{t("Active")}</span>}
          {activeProjects.map(projectRow)}
          {folded ? <>{snoozedProjects.filter((w) => w.slug === sel).map(projectRow)}{doneProjects.map(projectRow)}</> : <>
            {fold(t("Snoozed"), snoozedProjects, snoozeOpen || !!qProj.trim(), setSnoozeOpen)}
            {fold(t("Done"), doneProjects, doneOpen || !!qProj.trim(), setDoneOpen)}
          </>}
          {!folded && list && list.length > 0 && projects.length === 0 && <span className="small" style={{ padding: "0 8px" }}>{t("No project matches “{qProj}”.", { qProj: qProj })}</span>}
        </div>
      </aside>
      {!folded && <Divider label={t("Resize projects")} value={projW} min={PROJECTS.min} max={sideMax} onChange={(v) => setLayout({ projects: v })} onReset={() => setLayout({ projects: undefined })} />}

      {!ws ? (
        <div className="sx-main"><div className="main" style={{ flex: 1, justifyContent: "center" }}>
          <div className="card empty"><h2 style={{ color: "var(--ink)" }}>{list ? t("Add a project to start") : t("Loading…")}</h2>
            {list && <><p>{t("A project is a git repository on this Mac. Click New project on the left, or choose its folder here. Each session then works in its own copy of the repo, on its own branch, and you merge it back when it’s ready.")}</p><button className="btn btn--primary" onClick={chooseRepo}>{t("Choose a repo folder…")}</button></>}</div>
        </div></div>
      ) : (
        <div className="sx-main">
          <header className="sx-top">
            {view === "sessions" && <button className="btn--icon" style={{ flex: "none" }} aria-label={layout.hideList ? t("Show sessions list") : t("Hide sessions list")} title={`${layout.hideList ? t("Show") : t("Hide")} sessions list · ⌘\\`} aria-expanded={!layout.hideList} onClick={() => setLayout({ hideList: !layout.hideList })}>{listIcon}</button>}
            {view === "sessions"
              ? null
              : <button className="btn btn--ghost btn--sm" onClick={() => setView("sessions")}>{t("{back}Back to sessions", { back: icons.back })}</button>}
            <Badge slug={ws.slug} size={24} />
            <b className="sx-trunc" title={`${ws.repo} · ${ws.base}`} style={{ minWidth: 0, fontSize: 15 }}>{label(ws.slug)}</b>
            <div className="row" style={{ marginLeft: "auto", gap: 8, flex: "none" }}>
              <div className="sx-tabs" role="tablist" aria-label={t("Project")} onKeyDown={tabKeys}>
                {TABS.map(([v, l, t], i) => <button key={v} role="tab" aria-selected={view === v} tabIndex={view === v || (view === "sessions" && i === 0) ? 0 : -1} title={t} onClick={() => goTab(view === v ? "sessions" : v)}>{l}</button>)}
              </div>
              <button data-ns-anchor data-ns-toggle className={`btn btn--sm ${view === "git" ? "btn--secondary" : "btn--primary"}`} aria-expanded={dialog === "float"} onClick={() => (dialog === "float" ? closeNew(null) : newSession())}>{icons.plus}<span className="sx-nslabel">{t("New session")}</span>{" "}<kbd style={{ border: 0, color: "inherit", opacity: 0.7 }}>⌘N</kbd></button>
              <span style={{ position: "relative" }}>
                <button className="btn--icon" aria-label={t("More")} title={t("More")} aria-expanded={menu} onClick={() => setMenu(!menu)}>{icons.more}</button>
                {menu && <>
                  <div style={{ position: "fixed", inset: 0, zIndex: 5 }} onMouseDown={() => setMenu(false)} />
                  <div className="card sx-menu" role="menu">
                    <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--ink)" }} title={t("Start sessions in {slug} at set times", { slug: ws.slug })} onClick={() => { setMenu(false); setScheduling(true); }}>{t("Schedules")}</button>
                    <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--ink)" }} title={t("Every live session, with the end of its screen")} onClick={() => { setMenu(false); window.dispatchEvent(new Event("rinne-all-sessions")); }}>{t("All live sessions")}{" "}<kbd style={{ border: 0 }}>⌘⇧G</kbd></button>
                    <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--ink)" }} title={t("The repo’s own .vscode tasks")} onClick={() => { setMenu(false); setTasks(true); }}>{t("Tasks")}</button>
                    <ProjectMenuItems slug={ws.slug} done={isDone(ws)} snoozed={isSnoozed(ws)} onClose={() => setMenu(false)} onChanged={refresh} onError={onError} onRename={() => setNaming(true)} onRemove={() => setRemoving(true)} />
                  </div>
                </>}
              </span>
            </div>
          </header>
          {scheduling && <ScheduleDialog target={{ kind: "project", slug: ws.slug, track: "" }} onClose={() => setScheduling(false)} onSaved={() => { setScheduling(false); setNote(t("Schedule saved. See and change it on the Schedules page.")); }} onError={onError} />}
          {(removing || note || (view === "sessions" && Object.keys(ws.overlaps).length > 0)) && (
            <div className="sx-notes">
              {removing && (
                <div role="alert" className="card card--attn" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
                  <b>{t("Remove {label} from Rinne?", { label: label(ws.slug) })}</b>
                  <span className="small">{t("Your repo at")}{" "}<span className="mono">{ws.repo}</span>{t(", its files and its branches stay exactly as they are. Rinne forgets it and deletes only its own copies of finished sessions. The project’s notes go to the Trash. You can add it again any time.")}</span>
                  <div className="row"><button className="btn btn--secondary btn--sm" onClick={detach}>{t("Remove from Rinne")}</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>{t("Keep it")}</button></div>
                </div>
              )}
              {note && <div className="card row" style={{ padding: "8px 16px", fontSize: 13 }}><span style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{note}</span><button className="btn btn--ghost btn--sm" aria-label={t("Dismiss note")} onClick={() => setNote("")}>✕</button></div>}
              {view === "sessions" && Object.keys(ws.overlaps).length > 0 && (
                <div className="card card--attn row" style={{ padding: "6px 12px", fontSize: 13, gap: 8 }}>
                  <span className="sx-trunc" style={{ flex: 1, minWidth: 0 }}><b>{t("Changed elsewhere")}</b> {Object.entries(ws.overlaps).map(([f, ss]) => <span key={f} className="mono" style={{ marginLeft: 12 }}>{f} · {ss.join(", ")}</span>)}</span>
                  <button className="btn btn--ghost btn--sm" style={{ flex: "none" }} onClick={() => setView("git")}>{t("See files")}</button>
                </div>
              )}
            </div>
          )}

          {view === "sessions" && (
            <div className="sx-body">
              {!layout.hideList && <section className="sx-sessions" style={{ width: sessW }} aria-label={t("Sessions")}>
                <div className="sx-shead">
                  <div className="seg sx-seg" role="tablist" aria-label={t("Group sessions by")}>
                    {([["time", t("Time")], ["track", t("Track")], ["state", t("State")]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={group === k} onClick={() => setGroup(k)}>{l}</button>)}
                  </div>
                  <button ref={plus} data-ns-toggle className="btn--icon ns-plus" aria-label={t("New session")} title={t("New session · ⌘N")} aria-expanded={dialog === "list"} onClick={() => (dialog === "list" ? closeNew(null) : newSession(undefined, "list"))}>{icons.plus}</button>
                </div>
                {dialog === "list" && <NewSession ws={ws} track={newTrack} prompt={newPrompt} place="list" anchor={plus.current} onClose={() => closeNew(null)} onStarted={(t) => { closeNew(t); startedNew(t); }} />}
                <div style={{ padding: "0 12px 8px" }}><input className="input sx-search" style={{ width: "100%" }} aria-label={t("Search sessions")} placeholder={t("Search active & archived…")} value={qSess} onChange={(e) => setQSess(e.target.value)} /></div>
                <div className="sx-filters">
                  <div role="group" aria-label={t("Show only")} style={{ display: "contents" }}>{FILTERS.map(([f, l]) => <button key={f} className="sx-chip" aria-pressed={filter === f} onClick={() => setFilter(filter === f ? "" : f)}>{l}</button>)}</div>
                  <select className="sx-sort" aria-label={t("Sort by")} title={t("Sort by")} value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="last">{t("Last activity")}</option><option value="new">{t("Newest first")}</option><option value="name">{t("Name")}</option></select>
                  <button className="btn--icon" style={{ width: 24, height: 24 }} aria-label={t("Refresh")} title={t("Refresh")} onClick={refresh}>{refreshIcon}</button>
                  {q && <label className="row small" style={{ gap: 6, fontSize: 12 }}><input type="checkbox" checked={titlesOnly} onChange={(e) => setTitlesOnly(e.target.checked)} />{t("Titles only")}</label>}
                </div>
                <div className="sx-list" onKeyDown={listKeys}>
                  {ws.sessions.length === 0 && <p className="small" style={{ padding: "8px 16px" }}>{t("No sessions yet. Start one with New session.")}</p>}
                  {ws.sessions.length > 0 && all.length === 0 && <p className="small" style={{ padding: "8px 16px" }}>{q ? (titlesOnly || hits?.q === q || q.length < 2 ? t("No session matches “{qSess}”.{x}", { qSess: qSess, x: titlesOnly ? t(" Turn off Titles only to look inside conversations.") : "" }) : t("Searching the conversations…")) : filter === "archived" ? t("Nothing is archived here. Archive a session from its ⋯ menu.") : filter ? filter === "running" ? t("No session is running.") : filter === "pinned" ? t("No session is pinned. Use the star on a row.") : t("No session was active today.") : t("Every session here is archived.")}</p>}
                  {groups.filter(([, ss]) => ss.length).map(([g, ss]) => (
                    <div key={g} role="group" aria-label={g}>
                      <div className="eyebrow sx-gh" style={{ textTransform: group === "track" && g !== t("No track") ? "none" : undefined, fontFamily: group === "track" && g !== t("No track") ? "'JetBrains Mono', monospace" : undefined }}>{g} <span style={{ color: "var(--ink-4)" }}>{ss.length}</span></div>
                      {(group === "time" || g === t("Pinned") ? ss : [...ss].sort(byStatus(st))).map(sessionRow)}
                    </div>
                  ))}
                  {nOlder > 0 && <button className="sx-older" aria-expanded={older} onClick={() => setOlder(!older)}>{older ? t("Hide older") : t("+{nOlder} older", { nOlder: nOlder })}</button>}
                </div>
                {prog && prog.steps.length > 0 && wf && (
                  <div className="sx-progress" title={prog.steps[prog.step - 1] ?? t("Not started")}>
                    <span className="sx-trunc" style={{ flex: "none", maxWidth: "45%" }}>{wf.name}</span>
                    <div className="bar" style={{ flex: 1 }}><span style={{ width: `${Math.min(100, (100 * prog.step) / prog.steps.length)}%` }} /></div>
                    <span className="mono" style={{ flex: "none" }}>{Math.min(prog.step, prog.steps.length)}/{prog.steps.length}</span>
                  </div>
                )}
              </section>}
              {!layout.hideList && <Divider label={t("Resize sessions list")} value={sessW} min={SESSIONS.min} max={sideMax} onChange={(v) => setLayout({ sessions: v })} onReset={() => setLayout({ sessions: undefined })} />}
              <section className="sx-window" aria-label={t("Session window")} style={{ gridTemplateColumns: !pickS && shown.length ? shares.map((s) => `minmax(0, ${s}fr)`).join(" 1px ") : "minmax(0, 1fr)" }}>
                {pickS ? pane(pickS.terminal) : <>
                {shown.length === 0 && (
                  <div className="empty" style={{ margin: "auto" }}>
                    <h2 style={{ color: "var(--ink)" }}>{ws.sessions.length ? t("No session open") : t("No sessions in this project yet")}</h2>
                    <p>{ws.sessions.length ? t("Pick a session on the left to open it here, or start one with New session.") : t("Start one with New session. It gets its own copy of the repo and its own branch.")}</p>
                    <button className="btn btn--primary" onClick={() => newSession()}>{t("{plus}New session", { plus: icons.plus })}</button>
                  </div>
                )}
                {shown.flatMap((t, i) => [
                  i > 0 && <Divider key={`d${i}`} label={tr("Resize pane {i}", { i: i })} percent value={shares[i - 1]} min={MIN_SHARE} max={shares[i - 1] + shares[i] - MIN_SHARE} onChange={(v) => setShares(shares.map((s, j) => (j === i - 1 ? v : j === i ? shares[i - 1] + shares[i] - v : s)))} onReset={() => setShares(shown.map(() => 100 / shown.length))} />,
                  pane(t),
                ])}
                </>}
              </section>
              <FilePanel onError={onError} />
            </div>
          )}

          {view === "overview" && <ProjectOverview key={ws.slug} {...tab} onOpenFile={openFile} />}
          {view === "plan" && <ProjectPlan key={ws.slug} {...tab} />}
          {view === "files" && <ProjectFiles key={ws.slug} {...tab} show={file} />}
          {view === "git" && <ProjectGit key={ws.slug} {...tab} onOpenFile={openFile} picked={gitPick} discard={discarding} onChanged={refresh} onSaveWorkflow={makeJob} onDiscarded={(s) => { setDiscarding(null); setPanes((p) => p.filter((x) => x !== s.terminal)); }} />}
          {view === "settings" && <ProjectSettings key={ws.slug} {...tab} onChanged={refresh} onRemoved={() => { setSel(null); setView("sessions"); refresh(); }} />}
        </div>
      )}

      {dialog === "float" && ws && <NewSession ws={ws} track={newTrack} prompt={newPrompt} place="float" onClose={() => closeNew(null)} onStarted={(t) => { closeNew(t); startedNew(t); }} />}
      {resuming && ws && <NewSession key={resuming.name} ws={ws} track="" resume={resuming} place="float" anchor={resumeFrom.current} onClose={() => setResuming(null)} onStarted={(t) => { setResuming(null); startedNew(t); }} />}
      {tasks && ws && <Over title={t("Tasks of {label}", { label: label(ws.slug) })} onClose={() => setTasks(false)}><div className="in-dbody"><ProjectTasks slug={ws.slug} onError={onError} bare /></div></Over>}
      {naming && ws && <AskLine title={t("Rename {label}", { label: label(ws.slug) })} label={t("Name")} value={label(ws.slug)} hint={t("Only what Rinne shows. The folder and its branches keep theirs. Empty = the folder’s name.")}
        onSave={(v) => { setNaming(false); proj.label(ws.slug, v === ws.slug ? "" : v).then(refresh).catch((e) => onError(failed(t("rename the project"), e))); }} onClose={() => setNaming(false)} />}
      {talk && <Conversation key={talk.path + talk.at} path={talk.path} at={talk.at} q={q} onClose={() => setTalk(null)} onError={onError} />}
      {ask && ws && <AskLine title={ask.kind === "title" ? t("Rename {name}", { name: ask.s.name }) : t("Move {name} to a track", { name: ask.s.name })} label={ask.kind === "title" ? t("Title") : t("Track")} value={ask.kind === "title" ? title(ask.s) : ask.s.track}
        hint={ask.kind === "title" ? t("Only what Rinne shows. Its branch stays {x}. Empty = its own title again.", { x: ask.s.branch ?? `rinne/${ask.s.name}` }) : t("A part of the repo, like src/upload/. Empty = no track.")}
        options={ask.kind === "track" ? [...new Set(ws.sessions.map((s) => s.track).filter(Boolean))] : undefined}
        onSave={(v) => { const a = ask; setAsk(null); edit(a.s, a.kind === "title" ? { title: v === sessTitle({ ...a.s, title: "" }) ? "" : v } : { track: v }); }} onClose={() => setAsk(null)} />}
    </div>
  );
}
