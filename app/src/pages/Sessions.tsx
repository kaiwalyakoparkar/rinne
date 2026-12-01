import { KeyboardEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SessionView, { TrustCard } from "./SessionView";
import { useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { usePending } from "./Inbox";
import { SaveWorkflow } from "./SaveWorkflow";
import { ScheduleDialog, ScheduleMark } from "./Schedule";
import { pick } from "../pick";
import { agentStatus, byStatus, RANK, since, Status, STATUS, StatusChip } from "../status";
import { api, failed, Hit, insight, WorkflowInfo } from "../api";
import { Conversation, Marked } from "./Search";
import { NewSession, nameRoom } from "./sessions/NewSession";
import { AskLine, RowMenu } from "./sessions/RowMenu";
import { ProjectPlan, ProjectSettings, TabProps } from "./sessions/ProjectTabs";

export type SessInfo = { name: string; task: string; status: string; created_ms: number; terminal: string; state: string | null; activity: string | null; changes: string[]; ahead: number; copy: string; track: string; last_ms?: number | null; scheduled?: boolean; title?: string; star?: boolean; archived?: boolean; mark?: string; kind?: string };
export type WsInfo = { slug: string; repo: string; base: string; sessions: SessInfo[]; overlaps: Record<string, string[]>; escalations: unknown[] };

export const listWorkspaces = () => invoke<WsInfo[]>("workspace_list");

const initials = (s: string) => s.split(/[-_ ]/).map((w) => w[0]?.toUpperCase()).join("").slice(0, 2);
/** Project badge colours: token pairs that hold in light and dark. Picked by name, so a project keeps its colour. */
const TINTS = [["--blue-bg", "--blue"], ["--ok-bg", "--ok"], ["--lock-bg", "--lock"], ["--warn-bg", "--warn"], ["--surface-3", "--ink-2"]];
function Badge({ slug, size = 32 }: { slug: string; size?: number }) {
  const [bg, fg] = TINTS[[...slug].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
  return <span aria-hidden="true" className="sx-badge" style={{ width: size, height: size, background: `var(${bg})`, color: `var(${fg})`, fontSize: size < 28 ? 11 : 12 }}>{initials(slug)}</span>;
}
const DOT: Record<Status, string> = { needs: "var(--warn-dot)", working: "var(--accent)", finished: "var(--ok)", idle: "var(--line-strong)", new: "var(--line-strong)", stopped: "var(--danger-dot)", merged: "var(--ok)" };
/** Last sign of life: Claude Code's transcript, else when the session started. */
const lastMs = (s: SessInfo) => s.last_ms ?? s.created_ms;
export const sessTitle = (s: SessInfo) => s.title || s.task || s.name;
const title = sessTitle;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export const sessStatus = (s: SessInfo, waiting: boolean): Status => (s.status === "merged" ? "merged" : agentStatus(s.state, s.activity, waiting));
export function stateChip(s: SessInfo, waiting: boolean) {
  return <StatusChip s={sessStatus(s, waiting)} title={s.state === "live" && s.activity === "trust" ? "Claude Code asks whether to trust this folder" : undefined} />;
}

type Group = "time" | "track" | "state";
type View = "sessions" | "overview" | "plan" | "files" | "git" | "settings";
const TABS: [View, string, string][] = [["overview", "Overview", "Tracks and every session in this project"], ["plan", "Plan", "Phases and what is left"], ["files", "Files", "Files the sessions changed"], ["git", "Git", "Branches, merge and pull requests"], ["settings", "Settings", "This project’s settings"]];
type Filter = "" | "running" | "pinned" | "today" | "archived";
const FILTERS: [Filter, string][] = [["running", "Running"], ["pinned", "Pinned"], ["today", "Today"], ["archived", "Archived"]];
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
const TIME_GROUPS = ["Now", "Earlier this week", "Earlier this month", "Older"];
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
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} tabIndex={0} className="sx-divider" title="Drag to resize. Double-click to reset."
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={onReset}
      onKeyDown={(e) => {
        const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (d) { e.preventDefault(); onChange(clamp(value + d * (percent ? 2 : 16), min, max)); }
      }} />
  );
}

/** S1–S4 · Sessions: projects › sessions › session window. Overview, Files and Git open in place of the last two. */
export default function Sessions({ open, create, beside: openBeside, onError }: { open?: string; create?: boolean; beside?: boolean; onError: (m: string) => void }) {
  const go = useNav();
  const pending = usePending();
  const [list, setList] = useState<WsInfo[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<View>("sessions");
  /** Terminals shown in the window, across projects; each project shows its own (by the `<slug>--` prefix). */
  const [panes, setPanes] = useState<string[]>(openBeside ? lastPanes : open?.includes("--") ? [open] : []);
  const [adding, setAdding] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [dialog, setDialog] = useState(!!create);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [merging, setMerging] = useState<string | null>(null);
  const [newTrack, setNewTrack] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const newSession = (o?: { track?: string; prompt?: string }) => { setNewTrack(o?.track ?? ""); setNewPrompt(o?.prompt ?? ""); setDialog(true); };
  const [filter, setFilter] = useState<Filter>("");
  const [sort, setSortState] = useState<Sort>(loadSort);
  const setSort = (v: Sort) => { setSortState(v); try { localStorage.setItem("sessions-sort", v); } catch {} };
  const [older, setOlder] = useState(false);
  const [titlesOnly, setTitlesOnly] = useState(false);
  const [hits, setHits] = useState<{ q: string; list: Hit[] } | null>(null);
  const [talk, setTalk] = useState<{ path: string; at?: number } | null>(null);
  const [ask, setAsk] = useState<{ kind: "title" | "track"; s: SessInfo } | null>(null);
  const [resuming, setResuming] = useState<SessInfo | null>(null);
  /** F stores `list_limits` in settings.json. */
  const [limits, setLimits] = useState({ count: 30, days: 30 });
  useEffect(() => { invoke<{ list_limits?: { count?: number; days?: number } }>("settings_get").then((v) => setLimits((l) => ({ count: num(v?.list_limits?.count) ?? l.count, days: num(v?.list_limits?.days) ?? l.days }))).catch(() => {}); }, []);
  const [group, setGroupState] = useState<Group>(loadGroup);
  const setGroup = (g: Group) => { setGroupState(g); try { localStorage.setItem("sessions-group", g); } catch {} };
  const [qProj, setQProj] = useState("");
  const [qSess, setQSess] = useState("");
  const [doneOpen, setDoneOpen] = useState(false);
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

  const refresh = () => listWorkspaces().then((l) => { setList(l); setSel((cur) => (cur && l.some((w) => w.slug === cur) ? cur : null) ?? (l.length ? (open ? l.find((w) => w.sessions.some((s) => s.terminal === open))?.slug ?? l[0].slug : l[0].slug) : null)); }).catch((e) => onError(String(e)));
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
    if (!openBeside) return show(t);
    setView("sessions");
    setPanes((p) => { const same = p.filter((x) => prefix(x) === prefix(t)); return same.includes(t) ? p : same.length >= 4 ? [t, ...p.filter((x) => prefix(x) !== prefix(t))] : [...p, t]; });
  }, [open, list === null]);
  const ws = list?.find((w) => w.slug === sel);
  const waitingOn = new Set(pending.map((p) => p.session));
  const isWaiting = (s: SessInfo) => waitingOn.has(s.terminal);
  const st = (s: SessInfo) => sessStatus(s, isWaiting(s));
  const active = ws?.sessions.filter((s) => s.status === "active") ?? [];

  const [notGit, setNotGit] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  async function detach() {
    try { await invoke("workspace_detach", { slug: ws!.slug }); setRemoving(false); setSel(null); refresh(); } catch (e) { setRemoving(false); onError(failed("remove the project", e)); }
  }
  async function addRepo(path = adding) {
    setNotGit(null);
    try { const slug = await invoke<string>("workspace_add", { repo: path }); setAdding(""); setAddOpen(false); setSel(slug); setView("sessions"); refresh(); }
    catch (e) { const m = String(e); if (m.includes("not a git repository")) setNotGit(path); else onError(failed("add the repo", e)); }
  }
  async function setUpGit() {
    try { const slug = await invoke<string>("workspace_init", { path: notGit }); setNotGit(null); setAdding(""); setAddOpen(false); setSel(slug); refresh(); } catch (e) { onError(failed("set up git", e)); }
  }
  async function chooseRepo() {
    const p = await pick("folder", "Choose a git repository").catch(() => null);
    if (p) addRepo(p);
  }
  async function act(cmd: "session_merge" | "session_update", s: SessInfo) {
    try { setNote(await invoke<string>(cmd, { slug: ws!.slug, name: s.name })); refresh(); } catch (e) { onError(failed(cmd === "session_merge" ? `merge ${s.name}` : `update ${s.name} from ${ws!.base}`, e)); }
  }
  async function discard(s: SessInfo) {
    setConfirming(null);
    try { await invoke("session_discard", { slug: ws!.slug, name: s.name }); setPanes((p) => p.filter((x) => x !== s.terminal)); refresh(); } catch (e) { onError(failed(`discard ${s.name}`, e)); }
  }
  const prefix = (term: string) => term.slice(0, term.indexOf("--") + 2);
  /** Show one session in the window, in place of whatever its project showed. */
  function show(term: string) { kept.current.delete(term); setPanes((p) => [term, ...p.filter((x) => prefix(x) !== prefix(term))]); setView("sessions"); }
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
    const make = (n: number) => { const end = n > 1 ? `-fork-${n}` : "-fork"; return s.name.slice(0, Math.max(1, room - end.length)).replace(/-+$/, "") + end; };
    let n = 1;
    while (taken.has(make(n))) n++;
    try { const t = await invoke<string>("session_fork", { slug: ws!.slug, name: s.name, newName: make(n) }); await refresh(); show(t); } catch (e) { onError(failed(`fork ${s.name}`, e)); }
  }
  const transcript = (s: SessInfo) => invoke<string | null>("session_transcript", { slug: ws!.slug, name: s.name });
  async function messages(s: SessInfo) {
    try { const p = await transcript(s); if (p) setTalk({ path: p }); else setNote(`${s.name} has no conversation yet.`); } catch (e) { onError(failed("open the conversation", e)); }
  }
  async function copyId(s: SessInfo) {
    try {
      const id = (await transcript(s))?.split("/").pop()?.replace(/\.jsonl$/, "");
      if (!id) return setNote(`${s.name} has no conversation yet, so it has no id.`);
      await navigator.clipboard.writeText(id);
      setNote(`Copied the session id ${id}.`);
    } catch (e) { onError(failed("copy the session id", e)); }
  }

  // Sessions list: search (titles here, conversations from the backend), then the filter, sort and grouping.
  const q = qSess.trim().toLowerCase();
  useEffect(() => {
    if (q.length < 2 || titlesOnly) { setHits(null); return; }
    let on = true;
    const t = setTimeout(() => insight.search(q, false).then((l) => { if (on) setHits({ q, list: l.filter((h) => h.kind === "message") }); }).catch((e) => { if (on) onError(failed("search the conversations", e)); }), 250);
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
  const groups: [string, SessInfo[]][] = [["Pinned", pinned] as [string, SessInfo[]]].concat(
    group === "time" ? TIME_GROUPS.map((g, i) => [g, found.filter((s) => timeGroup(s, st(s)) === i)])
      : group === "track" ? [...new Set(found.map((s) => s.track))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((t) => [t || "No track", found.filter((s) => s.track === t)])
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

  const projects = (list ?? []).filter((w) => !qProj.trim() || w.slug.toLowerCase().includes(qProj.trim().toLowerCase()));
  const isDone = (w: WsInfo) => w.sessions.length > 0 && !w.sessions.some((s) => s.status === "active");
  const projectRow = (w: WsInfo) => {
    const needs = w.sessions.filter((s) => st(s) === "needs").length;
    const working = w.sessions.filter((s) => st(s) === "working").length;
    const tracks = new Set(w.sessions.map((s) => s.track).filter(Boolean)).size;
    const last = Math.max(0, ...w.sessions.map(lastMs));
    const on = w.slug === sel;
    const flag = needs ? <span className="sx-count" style={{ color: "var(--warn)" }} title={`${plural(needs, "session")} need you`}><span className="dot" style={{ background: "var(--warn-dot)" }} />{needs}</span>
      : working ? <span className="sx-count" title={`${working} working`}><span className="dot live-dot" style={{ background: "var(--accent)" }} />{working}</span> : null;
    return folded ? (
      <button key={w.slug} className="sx-proj sx-proj--icon" aria-current={on ? "true" : undefined} aria-label={w.slug} title={w.slug} onClick={() => { setSel(w.slug); setView("sessions"); }}>
        <Badge slug={w.slug} />{(needs > 0 || working > 0) && <span className="dot sx-corner" style={{ background: needs ? "var(--warn-dot)" : "var(--accent)" }} />}
      </button>
    ) : (
      <button key={w.slug} className="sx-proj" aria-current={on ? "true" : undefined} onClick={() => { setSel(w.slug); setView("sessions"); }}>
        <Badge slug={w.slug} />
        <span className="sx-text"><b className="sx-trunc">{w.slug}</b><span className="sx-meta sx-trunc">{tracks ? `${plural(tracks, "track")} · ` : ""}{plural(w.sessions.length, "session")}</span></span>
        <span className="sx-side">{flag}{last > 0 && <span className="sx-meta" title="Since the last activity in this project">{since(last)}</span>}</span>
      </button>
    );
  };
  const activeProjects = projects.filter((w) => !isDone(w)), doneProjects = projects.filter(isDone);

  const addForm = addOpen && (
    <div className="card sx-add">
      <button className="btn btn--primary btn--sm" onClick={chooseRepo}>Choose folder…</button>
      <label className="field" style={{ gap: 4 }}>Or type its path
        <div className="row" style={{ gap: 4 }}>
          <input className="input mono" style={{ flex: 1, minWidth: 0, minHeight: 32 }} placeholder="/path/to/repo" value={adding} autoFocus onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && adding.trim()) addRepo(); if (e.key === "Escape") setAddOpen(false); }} />
          <button className="btn btn--secondary btn--sm" disabled={!adding.trim()} onClick={() => addRepo()}>Add</button>
        </div>
      </label>
      <span className="small" style={{ fontSize: 12 }}>A git repository on this Mac. ~ works.</span>
      {notGit && (
        <div className="card card--attn" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <b style={{ fontSize: 13 }}>That folder isn’t a git repository</b>
          <span className="small" style={{ wordBreak: "break-all" }}>{notGit}</span>
          <span className="small">Sessions need git to give each agent its own copy. Set it up here? This runs git init and saves what’s in the folder as a first commit. Nothing is uploaded.</span>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}><button className="btn btn--primary btn--sm" onClick={setUpGit}>Set up git here</button><button className="btn btn--ghost btn--sm" onClick={() => setNotGit(null)}>Cancel</button></div>
        </div>
      )}
    </div>
  );

  const sessionRow = (s: SessInfo) => {
    const k = st(s), on = shown.includes(s.terminal), live = s.state === "live", shell = s.kind === "shell";
    const hit = said(s), marked = !!s.mark && (!on || kept.current.has(s.terminal));
    const gone = s.status !== "active" && "Its copy was merged.";
    const menuItems = () => [
      ...(live ? [{ label: "Stop", run: () => { invoke("session_stop", { slug: ws!.slug, name: s.name }).then(refresh).catch((e) => onError(failed(`stop ${s.name}`, e))); } }] : s.status === "active" ? [{ label: "Resume with options…", run: () => setResuming(s) }] : []),
      ...(shell ? [] : [{ label: "Fork", run: () => { fork(s); }, off: gone || undefined }, { label: "View messages", run: () => { messages(s); } }, { label: "Copy session id", run: () => { copyId(s); } }]),
      null,
      { label: s.mark ? "Mark read" : "Mark unread", run: () => { if (!s.mark) kept.current.add(s.terminal); edit(s, { mark: s.mark ? "" : "unread" }); } },
      { label: "Rename…", run: () => setAsk({ kind: "title", s }) },
      { label: "Move to track…", run: () => setAsk({ kind: "track", s }) },
      { label: s.archived ? "Unarchive" : "Archive", run: () => { edit(s, { archived: !s.archived }); }, off: live && !s.archived ? "Stop it first" : undefined },
      ...(s.status === "active" ? [null, { label: "Discard…", danger: true, run: () => { setView("git"); setConfirming(s.name); } }] : []),
    ];
    return (
      <div key={s.name} className="sx-row" aria-current={on ? "true" : undefined}>
        <button data-row className="sx-rowbtn" title={s.task ? `${s.name} · ${s.task}` : s.name} onClick={(e) => (e.metaKey && s.status === "active" && shown.length > 0 ? beside(s.terminal) : show(s.terminal))}>
          <span className="sx-trunc sx-title" style={marked ? { fontWeight: 700 } : undefined}>{s.star && <span title="Pinned" aria-label="Pinned" style={{ color: "var(--accent)", marginRight: 6, verticalAlign: -2 }}>{starIcon(true)}</span>}{title(s)}</span>
          <span className="sx-meta2">
            {live ? <span className={`dot ${k === "working" ? "live-dot" : ""}`} title={STATUS[k].label} style={{ background: DOT[k] }} /> : <span style={{ color: k === "stopped" ? "var(--danger)" : k === "merged" ? "var(--ok)" : undefined }}>{STATUS[k].label}</span>}
            {k === "needs" && <span style={{ color: "var(--warn)", fontWeight: 600 }}>Needs you</span>}
            {marked && k !== "needs" && <span style={{ color: s.mark === "needs" ? "var(--warn)" : "var(--blue)", fontWeight: 600 }} title={s.mark === "needs" ? "It asked you something since you last opened it" : "Not opened since it last finished"}>{s.mark === "needs" ? "Asked you" : "Unread"}</span>}
            {s.archived && <span>Archived</span>}
            {s.track && <span className="sx-tag sx-trunc" title={`Track ${s.track}`}>{s.track}</span>}
            {shell ? <span title="Plain terminal" aria-label="Plain terminal" className="mono">&gt;_</span> : <span className="sx-agent" title="Claude Code" aria-label="Claude Code">✳</span>}
            <ScheduleMark on={s.scheduled} />
            <span title={s.last_ms ? "Since its last activity" : "Since it started"}>{since(lastMs(s))}</span>
            {title(s) !== s.name && <span className="sx-name sx-trunc">{s.name}</span>}
          </span>
        </button>
        {hit && <button className="sx-hit" title="Open the conversation here" onClick={() => setTalk({ path: hit.path, at: hit.entry ?? undefined })}><Marked text={hit.snippet} q={q} /></button>}
        <div className="sx-acts">
        <button className="btn--icon" aria-label={s.star ? `Unpin ${s.name}` : `Pin ${s.name}`} aria-pressed={!!s.star} title={s.star ? "Unpin" : "Pin to the top"} onClick={() => edit(s, { star: !s.star })}>{starIcon(!!s.star)}</button>
        {!on && shown.length > 0 && shown.length < 4 && s.status === "active" && (
          <button className="btn--icon" aria-label="Open beside" title="Open beside the session in the window · ⌘-click" onClick={() => beside(s.terminal)}>{icons.beside}</button>
        )}
        <RowMenu label={`More for ${s.name}`} items={menuItems} />
        </div>
      </div>
    );
  };

  const pane = (term: string) => {
    const s = ws?.sessions.find((x) => x.terminal === term);
    return (
      <div key={term} className="sx-pane">
        <div className="sx-panehead">
          {(!s || title(s) !== s.name) && <b className="sx-trunc" title={s ? title(s) : term} style={{ fontSize: 14, minWidth: 0 }}>{s ? title(s) : term}</b>}
          {s && <button className="sx-name" title="Copy session name" onClick={() => navigator.clipboard.writeText(s.name).catch(() => {})}>{s.name}</button>}
          <span className="sx-trunc sx-id small" title={s ? `${s.kind === "shell" ? "Plain terminal" : "Claude Code"} · ${s.copy}` : term} style={{ minWidth: 40, flexShrink: 2 }}>{s?.kind === "shell" ? "Plain terminal" : "Claude Code"}</span>
          {s && <span style={{ flex: "none" }}>{stateChip(s, isWaiting(s))}</span>}
          <div className="row" style={{ marginLeft: "auto", gap: 4, flex: "none" }}>
            {s && s.kind !== "shell" && <button className="btn--icon" aria-label="Save as workflow" title="Save as workflow" onClick={() => setSaving(s.name)}>{icons.bookmark}</button>}
            {s && s.state === "live" && <button className="btn--icon" aria-label="Open in Terminal" title="Open in Terminal. It keeps showing here too; ctrl+\ in Terminal detaches." onClick={() => invoke("session_terminal", { id: term }).catch((e) => onError(String(e)))}>{icons.sessions}</button>}
            {shown.length > 1 && <button className="btn--icon" aria-label="Close pane" title="Close this pane. The session keeps running." onClick={() => closePane(term)}>{icons.close}</button>}
          </div>
        </div>
        {s && isWaiting(s) && (
          <div role="alert" className="row" style={{ padding: "8px 12px", background: "var(--warn-bg)", color: "var(--warn)", fontSize: 13 }}>
            <span style={{ flex: 1, minWidth: 0 }}><b>Needs you.</b> A call is waiting for your approval.</span>
            <button className="btn btn--secondary btn--sm" style={{ flex: "none" }} onClick={() => go({ page: "inbox", approve: s.terminal })}>Review</button>
          </div>
        )}
        {s && s.state === "live" && s.activity === "trust" && <div style={{ padding: 12, minWidth: 0 }}><TrustCard id={term} copy={s.copy} onError={onError} /></div>}
        {!s ? <div className="empty" style={{ flex: 1 }}><p>Starting…</p></div>
          : s.state === "live"
            ? <div style={{ flex: 1, minHeight: s.activity === "trust" ? 120 : 200, display: "flex", background: "#000" }}><SessionView id={term} onError={onError} /></div>
            : <div className="empty" style={{ flex: 1 }}><h2 style={{ color: "var(--ink)" }}>{s.status === "merged" ? "This session is merged" : s.state === "finished" ? "This session ended" : "This session stopped"}</h2><p>{s.status === "merged" ? `Its work is in ${ws!.base}.` : "Its own copy and branch are kept."}</p>
                {s.status === "active" && <button className="btn btn--primary" onClick={() => invoke<string>("session_resume", { slug: ws!.slug, name: s.name }).then(refresh).catch((e) => onError(failed(`resume ${s.name}`, e)))}>Resume</button>}
                {s.status === "active" && s.kind !== "shell" && <button className="btn btn--ghost btn--sm" onClick={() => setResuming(s)}>Resume with options…</button>}</div>}
      </div>
    );
  };

  const tab: TabProps = { ws: ws!, onError, onOpenSession: show, onNewSession: newSession };
  return (
    <div className="sx">
      <aside className={`sx-projects ${folded ? "sx-projects--folded" : ""}`} style={folded ? undefined : { width: projW }} aria-label="Projects">
        <div className="row" style={{ gap: 8, flexDirection: folded ? "column" : "row" }}>
          {!folded && <input className="input sx-search" aria-label="Search projects" placeholder="Search projects…" value={qProj} onChange={(e) => setQProj(e.target.value)} />}
          <button className="btn--icon" aria-label={folded ? "Show projects" : "Hide projects"} title={folded ? "Show projects" : "Hide projects"} aria-expanded={!folded} onClick={() => setFoldPref(!folded)}>{icons.panel}</button>
          {folded && <button className="btn--icon" aria-label="New project" title="New project" onClick={() => { setFoldPref(false); setAddOpen(true); }}>{icons.plus}</button>}
        </div>
        {!folded && <button className="btn btn--secondary btn--sm" style={{ width: "100%" }} aria-expanded={addOpen} onClick={() => setAddOpen(!addOpen)}>{icons.plus}New project</button>}
        {!folded && addForm}
        <div className="sx-projlist">
          {!folded && activeProjects.length > 0 && <span className="eyebrow sx-gh">Active</span>}
          {activeProjects.map(projectRow)}
          {doneProjects.length > 0 && (folded ? doneProjects.map(projectRow) : <>
            <button className="eyebrow sx-gh sx-fold" aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)}>{doneOpen ? "▾" : "▸"} Done · {doneProjects.length}</button>
            {doneOpen && doneProjects.map(projectRow)}
          </>)}
          {!folded && list && list.length > 0 && projects.length === 0 && <span className="small" style={{ padding: "0 8px" }}>No project matches “{qProj}”.</span>}
        </div>
      </aside>
      {!folded && <Divider label="Resize projects" value={projW} min={PROJECTS.min} max={sideMax} onChange={(v) => setLayout({ projects: v })} onReset={() => setLayout({ projects: undefined })} />}

      {!ws ? (
        <div className="sx-main"><div className="main" style={{ flex: 1, justifyContent: "center" }}>
          <div className="card empty"><h2 style={{ color: "var(--ink)" }}>{list ? "Add a project to start" : "Loading…"}</h2>
            {list && <><p>A project is a git repository on this Mac. Click New project on the left, or choose its folder here. Each session then works in its own copy of the repo, on its own branch, and you merge it back when it’s ready.</p><button className="btn btn--primary" onClick={chooseRepo}>Choose a repo folder…</button></>}</div>
        </div></div>
      ) : (
        <div className="sx-main">
          <header className="sx-top">
            {view === "sessions" && <button className="btn--icon" style={{ flex: "none" }} aria-label={layout.hideList ? "Show sessions list" : "Hide sessions list"} title={`${layout.hideList ? "Show" : "Hide"} sessions list · ⌘\\`} aria-expanded={!layout.hideList} onClick={() => setLayout({ hideList: !layout.hideList })}>{listIcon}</button>}
            {view === "sessions"
              ? null
              : <button className="btn btn--ghost btn--sm" onClick={() => setView("sessions")}>{icons.back}Back to sessions</button>}
            <Badge slug={ws.slug} size={24} />
            <b className="sx-trunc" title={`${ws.repo} · ${ws.base}`} style={{ minWidth: 0, fontSize: 15 }}>{ws.slug}</b>
            <div className="row" style={{ marginLeft: "auto", gap: 8, flex: "none" }}>
              <div className="sx-tabs" role="tablist" aria-label="Project">
                {TABS.map(([v, l, t]) => <button key={v} role="tab" className={`btn btn--sm ${view === v ? "btn--secondary" : "btn--ghost"}`} aria-selected={view === v} title={t} onClick={() => setView(view === v ? "sessions" : v)}>{l}</button>)}
              </div>
              <button className={`btn btn--sm ${view === "git" ? "btn--secondary" : "btn--primary"}`} onClick={() => newSession()}>{icons.plus}New session <kbd style={{ border: 0, color: "inherit", opacity: 0.7 }}>⌘N</kbd></button>
              <span style={{ position: "relative" }}>
                <button className="btn--icon" aria-label="More" title="More" aria-expanded={menu} onClick={() => setMenu(!menu)}>{icons.more}</button>
                {menu && <>
                  <div style={{ position: "fixed", inset: 0, zIndex: 5 }} onMouseDown={() => setMenu(false)} />
                  <div className="card sx-menu" role="menu">
                    <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--ink)" }} title={`Start sessions in ${ws.slug} at set times`} onClick={() => { setMenu(false); setScheduling(true); }}>Schedules</button>
                    <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--ink)" }} title="Every live session, with the end of its screen" onClick={() => { setMenu(false); window.dispatchEvent(new Event("rinne-all-sessions")); }}>All live sessions <kbd style={{ border: 0 }}>⌘⇧G</kbd></button>
                    <button role="menuitem" className="btn btn--ghost btn--sm" title={`Remove ${ws.slug} from Rinne. Your repo is not touched.`} onClick={() => { setMenu(false); setRemoving(true); }}>Remove project</button>
                  </div>
                </>}
              </span>
            </div>
          </header>
          {scheduling && <ScheduleDialog target={{ kind: "project", slug: ws.slug, track: "" }} onClose={() => setScheduling(false)} onSaved={() => { setScheduling(false); setNote("Schedule saved. See and change it on the Schedules page."); }} onError={onError} />}
          {(removing || note || (view === "sessions" && Object.keys(ws.overlaps).length > 0)) && (
            <div className="sx-notes">
              {removing && (
                <div role="alert" className="card card--attn" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
                  <b>Remove {ws.slug} from Rinne?</b>
                  <span className="small">Your repo at <span className="mono">{ws.repo}</span>, its files and its branches stay exactly as they are. Rinne forgets it and deletes only its own copies of finished sessions. You can add it again any time.</span>
                  <div className="row"><button className="btn btn--secondary btn--sm" onClick={detach}>Remove from Rinne</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>Keep it</button></div>
                </div>
              )}
              {note && !note.startsWith("sent:") && <div className="card row" style={{ padding: "8px 16px", fontSize: 13 }}><span style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{note}</span><button className="btn btn--ghost btn--sm" aria-label="Dismiss note" onClick={() => setNote("")}>✕</button></div>}
              {view === "sessions" && Object.keys(ws.overlaps).length > 0 && (
                <div className="card card--attn row" style={{ padding: "6px 12px", fontSize: 13, gap: 8 }}>
                  <span className="sx-trunc" style={{ flex: 1, minWidth: 0 }}><b>Changed elsewhere</b> {Object.entries(ws.overlaps).map(([f, ss]) => <span key={f} className="mono" style={{ marginLeft: 12 }}>{f} · {ss.join(", ")}</span>)}</span>
                  <button className="btn btn--ghost btn--sm" style={{ flex: "none" }} onClick={() => setView("files")}>See files</button>
                </div>
              )}
            </div>
          )}

          {view === "sessions" && (
            <div className="sx-body">
              {!layout.hideList && <section className="sx-sessions" style={{ width: sessW }} aria-label="Sessions">
                <div className="sx-shead">
                  <div className="seg sx-seg" role="tablist" aria-label="Group sessions by">
                    {([["time", "Time"], ["track", "Track"], ["state", "State"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={group === k} onClick={() => setGroup(k)}>{l}</button>)}
                  </div>
                  <button className="btn--icon" aria-label="New session" title="New session · ⌘N" onClick={() => newSession()}>{icons.plus}</button>
                </div>
                <div style={{ padding: "0 12px 8px" }}><input className="input sx-search" style={{ width: "100%" }} aria-label="Search sessions" placeholder="Search active & archived…" value={qSess} onChange={(e) => setQSess(e.target.value)} /></div>
                <div className="sx-filters">
                  <div role="group" aria-label="Show only" style={{ display: "contents" }}>{FILTERS.map(([f, l]) => <button key={f} className="sx-chip" aria-pressed={filter === f} onClick={() => setFilter(filter === f ? "" : f)}>{l}</button>)}</div>
                  <select className="sx-sort" aria-label="Sort by" title="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="last">Last activity</option><option value="new">Newest first</option><option value="name">Name</option></select>
                  <button className="btn--icon" style={{ width: 24, height: 24 }} aria-label="Refresh" title="Refresh" onClick={refresh}>{refreshIcon}</button>
                  {q && <label className="row small" style={{ gap: 6, fontSize: 12 }}><input type="checkbox" checked={titlesOnly} onChange={(e) => setTitlesOnly(e.target.checked)} />Titles only</label>}
                </div>
                <div className="sx-list" onKeyDown={listKeys}>
                  {ws.sessions.length === 0 && <p className="small" style={{ padding: "8px 16px" }}>No sessions yet. Start one with New session.</p>}
                  {ws.sessions.length > 0 && all.length === 0 && <p className="small" style={{ padding: "8px 16px" }}>{q ? (titlesOnly || hits?.q === q || q.length < 2 ? `No session matches “${qSess}”.${titlesOnly ? " Turn off Titles only to look inside conversations." : ""}` : "Searching the conversations…") : filter === "archived" ? "Nothing is archived here. Archive a session from its ⋯ menu." : filter ? filter === "running" ? "No session is running." : filter === "pinned" ? "No session is pinned. Use the star on a row." : "No session was active today." : "Every session here is archived."}</p>}
                  {groups.filter(([, ss]) => ss.length).map(([g, ss]) => (
                    <div key={g} role="group" aria-label={g}>
                      <div className="eyebrow sx-gh" style={{ textTransform: group === "track" && g !== "No track" ? "none" : undefined, fontFamily: group === "track" && g !== "No track" ? "'JetBrains Mono', monospace" : undefined }}>{g} <span style={{ color: "var(--ink-4)" }}>{ss.length}</span></div>
                      {(group === "time" || g === "Pinned" ? ss : [...ss].sort(byStatus(st))).map(sessionRow)}
                    </div>
                  ))}
                  {nOlder > 0 && <button className="sx-older" aria-expanded={older} onClick={() => setOlder(!older)}>{older ? "Hide older" : `+${nOlder} older`}</button>}
                </div>
                {prog && prog.steps.length > 0 && wf && (
                  <div className="sx-progress" title={prog.steps[prog.step - 1] ?? "Not started"}>
                    <span className="sx-trunc" style={{ flex: "none", maxWidth: "45%" }}>{wf.name}</span>
                    <div className="bar" style={{ flex: 1 }}><span style={{ width: `${Math.min(100, (100 * prog.step) / prog.steps.length)}%` }} /></div>
                    <span className="mono" style={{ flex: "none" }}>{Math.min(prog.step, prog.steps.length)}/{prog.steps.length}</span>
                  </div>
                )}
              </section>}
              {!layout.hideList && <Divider label="Resize sessions list" value={sessW} min={SESSIONS.min} max={sideMax} onChange={(v) => setLayout({ sessions: v })} onReset={() => setLayout({ sessions: undefined })} />}
              <section className="sx-window" aria-label="Session window" style={{ gridTemplateColumns: shown.length ? shares.map((s) => `minmax(0, ${s}fr)`).join(" 1px ") : "minmax(0, 1fr)" }}>
                {shown.length === 0 && (
                  <div className="empty" style={{ margin: "auto" }}>
                    <h2 style={{ color: "var(--ink)" }}>{ws.sessions.length ? "No session open" : "No sessions in this project yet"}</h2>
                    <p>{ws.sessions.length ? "Pick a session on the left to open it here, or start one with New session." : "Start one with New session. It gets its own copy of the repo and its own branch."}</p>
                    <button className="btn btn--primary" onClick={() => newSession()}>{icons.plus}New session</button>
                  </div>
                )}
                {shown.flatMap((t, i) => [
                  i > 0 && <Divider key={`d${i}`} label={`Resize pane ${i}`} percent value={shares[i - 1]} min={MIN_SHARE} max={shares[i - 1] + shares[i] - MIN_SHARE} onChange={(v) => setShares(shares.map((s, j) => (j === i - 1 ? v : j === i ? shares[i - 1] + shares[i] - v : s)))} onReset={() => setShares(shown.map(() => 100 / shown.length))} />,
                  pane(t),
                ])}
              </section>
            </div>
          )}

          {view === "plan" && <ProjectPlan {...tab} />}
          {view === "settings" && <ProjectSettings {...tab} />}

          {view === "overview" && (
            <div className="scroll"><div className="main">
              <span className="eyebrow">Tracks</span>
              {ws.sessions.length === 0 && <section className="card card--list"><div className="li small">No sessions yet. Start one with New session.</div></section>}
              {[...new Set(ws.sessions.map((s) => s.track))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((track) => (
              <section key={track || "-"} className="card card--list">
                <div className="li"><h2>{track ? <span className="mono" style={{ fontSize: 14, color: "var(--ink)" }}>{track}</span> : "Other sessions"}</h2><span className="small">{track ? "Sessions working in this part of the repo" : "Sessions not in a track"}</span>
                  <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={() => newSession({ track })}>+ Session</button></div>
                {ws.sessions.filter((s) => s.track === track).sort(byStatus(st)).map((s) => (
                  <a key={s.name} className="li" onClick={() => show(s.terminal)} style={{ textDecoration: "none", color: "var(--ink)" }}>
                    <span className="mono" style={{ color: "var(--ink)", fontSize: 13, minWidth: 140 }}>{s.name}</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.task || "—"}</span>
                    <span className="small" title="Time since it started">{since(s.created_ms)} · {plural(s.changes.length, "file")}</span>
                    <span className="small">Claude Code</span>
                    {stateChip(s, isWaiting(s))}
                  </a>
                ))}
              </section>
              ))}
            </div></div>
          )}

          {view === "files" && (
            <div className="scroll"><div className="main">
              {Object.entries(ws.overlaps).map(([f, ss]) => (
                <div key={f} role="alert" className="card card--pad card--attn" style={{ gap: 8 }}>
                  <b><span className="mono" style={{ color: "var(--ink)", fontSize: 13 }}>{f}</span> is changed by {ss.join(" and ")}.</b>
                  <span className="small">Whoever merges second is replayed on {ws.base} first, and may hit a conflict.</span>
                  {note === `sent:${f}` ? <span className="small" style={{ color: "var(--ok)" }}>Sent to both sessions.</span> :
                    <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={async () => { try { for (const s of ss) await invoke("session_message", { slug: ws.slug, to: s, text: `${ss.filter((x) => x !== s).join(" and ")} also changed ${f}. Agree with them (message_session) who edits it, before you change it further.` }); setNote(`sent:${f}`); } catch (e) { onError(String(e)); } }}>Ask them to coordinate</button>}
                </div>
              ))}
              <section className="card card--list">
                <div className="li"><h2>Changed files</h2><span className="small">From each own copy, compared with {ws.base}</span></div>
                {active.flatMap((s) => s.changes.map((f) => [f, s.name] as const)).sort().map(([f, n]) => (
                  <div key={f + n} className="li"><span className="mono" style={{ color: "var(--ink)", fontSize: 13, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{f}</span><span className={`chip ${ws.overlaps[f] ? "chip--warn" : "chip--neutral"}`}>{ws.overlaps[f] ? `${ws.overlaps[f].length} sessions` : "taken"}</span><span className="small">Changed by {n}</span></div>
                ))}
                {!active.some((s) => s.changes.length) && <div className="li small">No session has changed a file yet.</div>}
              </section>
            </div></div>
          )}

          {view === "git" && (
            <div className="scroll"><div className="main">
              <section className="card card--list">
                <div className="li" style={{ flexDirection: "column", alignItems: "flex-start", padding: 16, gap: 4 }}><h2>Session branches</h2><span className="small">Each session works on its own branch, rinne/&lt;name&gt;. Merging replays it on top of {ws.base}.</span></div>
                <div style={{ overflowX: "auto" }}><table className="t t--stack">
                  <thead><tr><th>Session</th><th className="t-wide">Branch</th><th className="num">Ahead</th><th className="num">Files</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {ws.sessions.map((s) => {
                      const overl = Object.entries(ws.overlaps).filter(([, v]) => v.includes(s.name)).flatMap(([, v]) => v.filter((x) => x !== s.name));
                      const ready = s.status === "active" && (s.ahead > 0 || s.changes.length > 0);
                      return (
                        <tr key={s.name}>
                          <td className="mono" style={{ color: "var(--ink)", whiteSpace: "nowrap" }}>{s.name}</td>
                          <td className="mono t-wide" style={{ whiteSpace: "nowrap" }}>rinne/{s.name}</td>
                          <td className="num" data-label="ahead">{s.ahead}</td>
                          <td className="num" data-label={s.changes.length === 1 ? "file" : "files"}>{s.changes.length}</td>
                          <td>{s.status === "merged" ? <span className="chip chip--ok">In {ws.base}</span> : isWaiting(s) ? <StatusChip s="needs" /> : overl.length ? <span className="chip chip--warn">Overlaps {[...new Set(overl)].join(", ")}</span> : ready ? <span className="chip chip--ok">Ready · no overlaps</span> : <span className="chip chip--neutral">No changes yet</span>}</td>
                          <td className="t-actions">
                            {s.status === "active" && <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                              {merging === s.name
                                ? <><button className="btn btn--primary btn--sm" onClick={() => { setMerging(null); act("session_merge", s); }}>Merge {plural(s.changes.length, "file")} into {ws.base}</button> <button className="btn btn--ghost btn--sm" onClick={() => setMerging(null)}>Not yet</button></>
                                : <button className="btn btn--primary btn--sm" disabled={!ready} onClick={() => setMerging(s.name)}>Review &amp; merge</button>}
                              <button className="btn btn--secondary btn--sm" onClick={() => act("session_update", s)}>Update from {ws.base}</button>
                              {confirming === s.name
                                ? <><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={() => discard(s)}>Delete copy and branch</button> <button className="btn btn--ghost btn--sm" onClick={() => setConfirming(null)}>Keep</button></>
                                : <button className="btn btn--ghost btn--sm" onClick={() => setConfirming(s.name)}>Discard</button>}
                            </div>}
                            {s.status === "merged" && <a className="small" onClick={() => setSaving(s.name)}>Save as workflow</a>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table></div>
              </section>
              {merging && <div className="card card--pad" style={{ gap: 8 }}><b>Files {merging} changed</b><div className="trace">{(ws.sessions.find((x) => x.name === merging)?.changes ?? []).join("\n") || "(committed changes only)"}</div><span className="small">Merging commits everything in its own copy, replays it on {ws.base} and fast-forwards. Stop the session first if it is still working.</span></div>}
              {confirming && <p role="alert" className="small" style={{ color: "var(--danger)" }}>Discarding {confirming} deletes its own copy and branch rinne/{confirming}, with any work not merged into {ws.base}. This can’t be undone.</p>}
              <section className="card card--pad">
                <div className="row" style={{ flexWrap: "wrap" }}><h2>Open a pull request instead</h2><span className="small">Pushes the session’s branch and opens a PR with the GitHub CLI. Nothing is pushed until you click.</span></div>
                <div className="row" style={{ flexWrap: "wrap" }}>{ws.sessions.filter((s) => s.status === "active" && (s.ahead > 0 || s.changes.length > 0)).map((s) => (
                  <button key={s.name} className="btn btn--secondary btn--sm" onClick={async () => { try { setNote(`Opening a pull request for ${s.name}…`); setNote(`Pull request: ${await invoke<string>("session_pr", { slug: ws.slug, name: s.name })}`); } catch (e) { setNote(""); onError(failed(`open a pull request for ${s.name}`, e)); } }}>Open pull request for {s.name}</button>
                ))}{!ws.sessions.some((s) => s.status === "active" && (s.ahead > 0 || s.changes.length > 0)) && <span className="small">No session has changes yet.</span>}</div>
              </section>
              <p className="small">Merging commits the session’s work, replays it on {ws.base} and fast-forwards. It never forces; a conflict leaves everything as it was.</p>
            </div></div>
          )}
        </div>
      )}

      {saving && ws && <SaveWorkflow slug={ws.slug} session={saving} onClose={() => setSaving(null)} onError={onError} />}
      {dialog && ws && <NewSession ws={ws} track={newTrack} prompt={newPrompt} onClose={() => setDialog(false)} onStarted={(t) => { setDialog(false); refresh(); show(t); }} onError={onError} />}
      {resuming && ws && <NewSession ws={ws} track="" resume={resuming} onClose={() => setResuming(null)} onStarted={(t) => { setResuming(null); refresh(); show(t); }} onError={onError} />}
      {talk && <Conversation key={talk.path + talk.at} path={talk.path} at={talk.at} q={q} onClose={() => setTalk(null)} onError={onError} />}
      {ask && ws && <AskLine title={ask.kind === "title" ? `Rename ${ask.s.name}` : `Move ${ask.s.name} to a track`} label={ask.kind === "title" ? "Title" : "Track"} value={ask.kind === "title" ? title(ask.s) : ask.s.track}
        hint={ask.kind === "title" ? `Only what Rinne shows. Its branch stays rinne/${ask.s.name}. Empty = its own title again.` : "A part of the repo, like src/upload/. Empty = no track."}
        options={ask.kind === "track" ? [...new Set(ws.sessions.map((s) => s.track).filter(Boolean))] : undefined}
        onSave={(v) => { const a = ask; setAsk(null); edit(a.s, a.kind === "title" ? { title: v === (a.s.task || a.s.name) ? "" : v } : { track: v }); }} onClose={() => setAsk(null)} />}
    </div>
  );
}
