import { CSSProperties, KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { count, failed } from "../../api";
import { icons } from "../../shell/Shell";
import { since } from "../../status";
import type { SessInfo } from "../Sessions";
import { listOf, Overlaps } from "./Changes";
import { proj, RepoInfo, TabProps } from "./client";
import { RowMenu, SessionState, sessionState, StateChip, TabHead } from "./kit";
import { t } from "../../i18n";

type Cmd = "session_merge" | "session_update" | "session_pr" | "session_discard";
/** A session's branch: its state word, the name people know it by, and the sessions it shares a file with. */
type Branch = { s: SessInfo; state: SessionState; label: string; overlap: string[]; work: boolean; rank: number };

/** Map geometry (px): lane height, gap between main and the nearest lane, room right of "now" (end nodes, same-file
 * links, the main tag), the least width a label gets, the curve where a branch leaves main. */
const H = 54, GAP = 26, RIGHT = 96, LABEL = 340, R = 12;
/** Sessions already in main: the newest this many show until you ask for all. */
const IN_MAIN = 3;

const sessionLabel = (s: SessInfo) => s.title || s.cc_title || s.task || s.name;
/** The line's look on the map: a state word comes with it on every label, so colour only repeats it. */
const tone = (b: Branch) => (b.state === "merged" ? "in" : b.state === "needs" ? "needs" : b.state === "working" ? "working" : b.work ? "ready" : "idle");
const byAge = (a: Branch, b: Branch) => a.s.created_ms - b.s.created_ms;

/** An element's inner width, kept up to date. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Session branches drawn off main, the picked one's files and actions below, and each repo's own state beside them. */
export function ProjectGit({ ws, onError, onOpenFile, onNewSession, onOpenSession, waiting, picked, discard, onDiscarded, onChanged, onSaveWorkflow }: TabProps & { onOpenFile?: (at: string, rel: string) => void; /** The branch picked when the tab opens. */ picked?: string | null; /** Ask about discarding this one. */ discard?: string | null; onDiscarded?: (s: SessInfo) => void; onChanged?: () => void; onSaveWorkflow?: (session: string) => void }) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [pick, setPick] = useState<string | null>(discard ?? picked ?? null);
  const [sure, setSure] = useState<{ what: "merge" | "discard"; name: string } | null>(discard ? { what: "discard", name: discard } : null);
  const [busy, setBusy] = useState<{ name: string; cmd: Cmd } | null>(null);
  /** The last action's answer (or error) per session, shown on that branch. */
  const [done, setDone] = useState<Record<string, { text: string; bad?: boolean } | undefined>>({});
  const [allIn, setAllIn] = useState(false);
  const [root, width] = useWidth();
  const back = useRef<HTMLElement | null>(null);
  const detailEl = useRef<HTMLElement>(null);
  const hid = useId();
  const slug = ws.slug;
  const base = ws.base;
  const narrow = width > 0 && width <= 820;
  const load = () => proj.git(slug, true).then(setRepos).catch((e) => { setRepos([]); onError(failed(t("read git"), e)); });
  useEffect(() => { setRepos(null); load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [slug]);
  useEffect(() => { if (discard) { setPick(discard); setSure({ what: "discard", name: discard }); requestAnimationFrame(() => detailEl.current?.scrollIntoView({ block: "nearest" })); } }, [discard]);

  const sessions = ws.sessions.filter((s) => s.status !== "discarded");
  const titleOf = (name: string) => { const s = sessions.find((x) => x.name === name); return s ? sessionLabel(s) : name; };
  const bs: Branch[] = sessions.map((s) => {
    const state = sessionState(s, !!waiting?.(s));
    const overlap = [...new Set(Object.values(ws.overlaps).filter((v) => v.includes(s.name)).flat())].filter((x) => x !== s.name);
    const work = s.status === "active" && (s.ahead > 0 || s.changes.length > 0);
    // What needs you first, then files two sessions changed, then work to merge, then the rest; work in main last.
    return { s, state, label: sessionLabel(s), overlap, work, rank: s.status === "merged" ? 4 : state === "needs" ? 0 : overlap.length ? 1 : work ? 2 : 3 };
  }).sort((a, b) => a.rank - b.rank);
  const sel = bs.find((b) => b.s.name === pick) ?? bs[0];
  // The first one shown stays picked when its place in the order changes (a merge moves it to the end).
  useEffect(() => { if (sel && sel.s.name !== pick) setPick(sel.s.name); }, [sel?.s.name]);
  const inMain = bs.filter((b) => b.state === "merged").sort(byAge);
  const hiddenIn = allIn ? 0 : Math.max(0, inMain.length - IN_MAIN);
  const shown = bs.filter((b) => b.state !== "merged" || b === sel || inMain.indexOf(b) >= hiddenIn);

  const n = (f: (b: Branch) => boolean) => bs.filter(f).length;
  const needs = n((b) => b.state === "needs"), working = n((b) => b.state === "working"), ready = n((b) => b.state === "ready");
  const idle = bs.length - needs - working - ready - inMain.length;
  const sum = [needs && (needs === 1 ? t("1 needs you") : t("{needs} need you", { needs })), working && t("{n} working", { n: working }), ready && t("{n} ready to merge", { n: ready }), idle && t("{n} with no changes yet", { n: idle }), inMain.length && t("{n} in {base}", { n: inMain.length, base })].filter(Boolean).join(" · ");

  const BUSY: Record<Cmd, string> = { session_merge: t("Merging…"), session_update: t("Updating…"), session_pr: t("Opening pull request…"), session_discard: t("Deleting…") };
  const WHAT: Record<Cmd, (name: string) => string> = { session_merge: (x) => `merge ${x}`, session_update: (x) => `update ${x}`, session_pr: (x) => t("open a pull request for {name}", { name: x }), session_discard: (x) => `discard ${x}` };
  /** Back to whatever opened the question, or to the branch's own label when that is gone (a merge moves it). */
  const refocus = () => requestAnimationFrame(() => (back.current?.isConnected ? back.current : root.current?.querySelector<HTMLElement>("[aria-pressed=true]"))?.focus());
  async function act(cmd: Cmd, s: SessInfo) {
    setBusy({ name: s.name, cmd });
    setDone((d) => ({ ...d, [s.name]: undefined }));
    try {
      const r = await invoke<string | null>(cmd, { slug, name: s.name });
      setDone((d) => ({ ...d, [s.name]: { text: cmd === "session_pr" ? t("Pull request: {r}", { r: r ?? "" }) : r ?? "" } }));
      if (cmd === "session_discard") onDiscarded?.(s);
      onChanged?.();
    } catch (e) {
      const m = failed(WHAT[cmd](s.name), e);
      setDone((d) => ({ ...d, [s.name]: { text: m, bad: true } }));
      onError(m);
    } finally {
      setBusy(null);
      setSure(null);
      load();
      if (cmd !== "session_update") refocus();
    }
  }
  const ask = (what: "merge" | "discard", name: string) => { back.current = document.activeElement as HTMLElement; setSure({ what, name }); };
  const close = () => { setSure(null); back.current?.focus(); };
  const select = (name: string) => { if (name !== sel?.s.name) { setPick(name); setSure(null); } };
  /** ↑ ↓ Home End move between branches; only the picked one is in the Tab order. */
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-lane]")];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const j = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (i < 0 || j == null || !all[j]) return;
    e.preventDefault();
    all[j].focus();
    select(all[j].dataset.lane!);
  };

  /** A branch's name, state and counts: a lane label on the map, a row in the narrow list. */
  const lane = (b: Branch, style?: CSSProperties) => {
    const s = b.s;
    return (
      <button key={s.name} data-lane={s.name} style={style} className={`gt-lane gt-lane--${tone(b)}`} aria-pressed={b === sel} tabIndex={b === sel ? 0 : -1} onClick={() => select(s.name)}>
        <span className="gt-l1"><span className="gt-title">{b.label}</span><StateChip state={b.state} base={base} /></span>
        <span className="gt-l2">
          {busy?.name === s.name && <b className="gt-busy">{BUSY[busy.cmd]}</b>}
          {b.label !== s.name && <span className="mono">{s.name}</span>}
          {b.overlap.length > 0 && <span className="gt-warn" title={t("also {names}", { names: listOf(b.overlap.map(titleOf)) })}>{t("Shares a file")}</span>}
          {s.changes.length > 0 && <span>{t("{count} changed", { count: count(s.changes.length, "file") })}</span>}
          {s.ahead > 0 && <span>{count(s.ahead, "commit")}</span>}
          {s.status === "active" && !b.work && <span>{t("No changes yet")}</span>}
          <span>{t("started {when} ago", { when: since(s.created_ms) })}</span>
        </span>
      </button>
    );
  };

  /** The picked branch: its actions, what the last one said, the questions before merging or discarding, its files. */
  const detail = (b: Branch, inline: boolean) => {
    const s = b.s, active = s.status === "active";
    const mine = busy?.name === s.name;
    const wait = busy && !mine ? t("Waiting for {name} to finish", { name: titleOf(busy.name) }) : undefined;
    const label = (cmd: Cmd, text: string) => (mine && busy?.cmd === cmd ? BUSY[cmd] : text);
    const r = done[s.name];
    const merging = sure?.name === s.name && sure.what === "merge";
    const discarding = sure?.name === s.name && sure.what === "discard";
    const branch = s.branch ?? `rinne/${s.name}`;
    return (
      <section ref={detailEl} className={`gt-detail gt-detail--${tone(b)}${inline ? "" : " card"}`} aria-labelledby={hid} aria-busy={mine}>
        <div className="gt-dhead">
          <div className="gt-dname">
            <h2 id={hid} className="gt-dtitle" title={b.label}>{b.label}</h2>
            {b.label !== s.name && <span className="mono">{s.name}</span>}
            <StateChip state={b.state} base={base} />
          </div>
          <div className="gt-acts">
            {active && <>
              <button className="btn btn--ghost btn--sm" disabled={!!busy} title={wait ?? t("Puts this branch on top of the newest {base}. Its own work is kept.", { base })} onClick={() => act("session_update", s)}>{label("session_update", t("Update from {base}", { base }))}</button>
              {b.work && <button className={`btn btn--sm ${merging ? "btn--secondary" : "btn--primary"}`} disabled={!!busy} title={wait} aria-expanded={merging} onClick={() => (merging ? close() : ask("merge", s.name))}>{t("Review & merge")}</button>}
              <RowMenu name={b.label} items={[
                { label: t("Open session"), run: () => onOpenSession(s.terminal) },
                { label: t("Discard…"), danger: true, off: busy ? wait ?? BUSY[busy.cmd] : undefined, run: () => ask("discard", s.name) },
              ]} />
            </>}
            {!active && onSaveWorkflow && <button className="btn btn--secondary btn--sm" onClick={() => onSaveWorkflow(s.name)}>{t("Make a Harness job from this")}</button>}
          </div>
        </div>
        <p className="gt-meta">
          <span className="mono gt-trunc" title={branch}>{branch}</span>
          {s.ahead > 0 && <span>{t("{count} not in {base} yet", { count: count(s.ahead, "commit"), base })}</span>}
          {s.changes.length > 0 && <span>{t("{count} changed", { count: count(s.changes.length, "file") })}</span>}
          {active && !b.work && <span>{t("No changes yet")}</span>}
          <span>{t("started {when} ago", { when: since(s.created_ms) })}</span>
        </p>
        {r && (r.bad ? <p role="alert" className="gt-result gt-result--bad">{r.text}</p> : r.text && <p role="status" className="gt-result">{r.text}</p>)}
        {merging && <Confirm onClose={close}>
          <p className="gt-confirm-text">{t("Saves the session's work, puts it on top of the newest {base}, then adds it to {base}. Nothing on {base} is overwritten.", { base })}{s.changes.length === 0 && <> {t("(committed changes only)")}</>}{b.state === "working" && <> {t("It is still working; what it changes after this stays on its branch.")}</>}</p>
          <div className="gt-confirm-acts">
            <button className="btn btn--ghost btn--sm" onClick={close}>{t("Not yet")}</button>
            <button className="btn btn--secondary btn--sm" disabled={!!busy} title={t("Pushes the branch and opens a pull request with the GitHub CLI")} onClick={() => act("session_pr", s)}>{label("session_pr", t("Open pull request"))}</button>
            <button className="btn btn--primary btn--sm" disabled={!!busy} onClick={() => act("session_merge", s)}>{label("session_merge", t("Merge {count} into {base}", { count: s.changes.length ? count(s.changes.length, "file") : count(s.ahead, "commit"), base }))}</button>
          </div>
        </Confirm>}
        {discarding && <Confirm danger onClose={close}>
          <p role="alert" className="gt-confirm-text">{t("This deletes {name}'s own copy and its branch, with any work not merged into {base}. It can't be undone.", { name: s.name, base })}</p>
          <div className="gt-confirm-acts">
            <button className="btn btn--ghost btn--sm" onClick={close}>{t("Keep")}</button>
            <button className="btn btn--secondary btn--sm gt-danger" disabled={!!busy} onClick={() => act("session_discard", s)}>{label("session_discard", t("Delete copy and branch"))}</button>
          </div>
        </Confirm>}
        {s.changes.length > 0 && <div className="gt-block">
          <h3 className="gt-h">{t("Files changed")}</h3>
          <div className="gt-files">
            {s.changes.map((f) => {
              const also = (ws.overlaps[f] ?? []).filter((x) => x !== s.name);
              return <button key={f} className="pj-node" title={f} disabled={!onOpenFile} onClick={() => onOpenFile?.(`session:${s.name}`, f)}><span className="mono in-trunc in-grow">{f}</span>{also.length > 0 && <span className="chip chip--warn" title={also.join(", ")}>{t("also {names}", { names: listOf(also.map(titleOf)) })}</span>}</button>;
            })}
          </div>
        </div>}
      </section>
    );
  };

  const moreIn = inMain.length > IN_MAIN && <button className="btn btn--ghost btn--sm gt-morein" aria-expanded={allIn} onClick={() => setAllIn(!allIn)}>{allIn ? t("Show fewer") : t("Show {n} more in {base}", { n: hiddenIn, base })}</button>;

  return (
    <div ref={root} className="scroll gt" style={{ containerType: "inline-size" }}><div className="main">
      <TabHead title={t("Session branches")} status={sum} />
      {!narrow && bs.length > 0 && <BranchMap bs={shown} sel={sel} base={base} overlaps={ws.overlaps} lane={lane} keys={keys} more={moreIn} />}
      <div className="gt-below">
        <div className="stack gt-left">
          {bs.length === 0 ? (
            <section className="card gt-empty">
              <svg className="gt-ghost" viewBox="0 0 240 64" aria-hidden="true"><path d="M60 52 V30 Q60 18 72 18 H200" /><line x1="8" y1="52" x2="216" y2="52" /><circle cx="216" cy="52" r="6" /></svg>
              <p className="gt-empty-title">{t("No sessions yet.")}</p>
              <p className="small">{t("Each session works on its own branch. What it changes shows here, ready to merge into {base}.", { base })}</p>
              <button className="btn btn--primary btn--sm" onClick={() => onNewSession()}>{t("{plus}New session", { plus: icons.plus })}</button>
            </section>
          ) : narrow ? (
            <section className="card gt-listing" aria-label={t("Branches")} onKeyDown={keys}>
              {shown.map((b) => <div key={b.s.name} className="gt-item">{lane(b)}{b === sel && detail(b, true)}</div>)}
              {moreIn}
            </section>
          ) : sel && detail(sel, false)}
        </div>
        <aside className="stack gt-side">
          <Overlaps ws={ws} onError={onError} />
          {!repos ? <section className="card gt-repo"><p className="small">{t("Reading git…")}</p></section> : repos.map((r) => <Repo key={r.root} r={r} onOpenFile={onOpenFile} />)}
        </aside>
      </div>
    </div></div>
  );
}

/** A question under a branch's buttons: focus goes to its first (safe) button, Esc closes it. */
function Confirm({ danger, onClose, children }: { danger?: boolean; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector("button")?.focus(); }, []);
  return <div ref={box} className={`gt-confirm${danger ? " gt-confirm--danger" : ""}`} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>{children}</div>;
}

/** Main as a line along the bottom of the active branches; each branch leaves it where its session started (oldest
 * highest, so a branch's rise never crosses a later one's label) and runs to now. Sessions in main hang below it and
 * join it again. Labels are buttons laid over the drawing; the drawing itself is hidden from screen readers. */
function BranchMap({ bs, sel, base, overlaps, lane, keys, more }: { bs: Branch[]; sel?: Branch; base: string; overlaps: Record<string, string[]>; lane: (b: Branch, style: CSSProperties) => ReactNode; keys: (e: KeyboardEvent<HTMLElement>) => void; more: ReactNode }) {
  const [box, W] = useWidth();
  const out = bs.filter((b) => b.state !== "merged").sort(byAge);
  const back = bs.filter((b) => b.state === "merged").sort(byAge);
  const forks = [...bs].sort(byAge);
  const now = W - RIGHT, x1 = Math.max(24, now - LABEL - 20);
  // ponytail: forks are spaced by order, not by time, so a label always gets LABEL px; dates are on the labels.
  const x = new Map(forks.map((b, i) => [b, 24 + (forks.length > 1 ? ((x1 - 24) * i) / (forks.length - 1) : 0)]));
  const T = 8 + out.length * H + GAP;
  const y = new Map<Branch, number>([...out.map((b, i) => [b, 8 + (i + 1) * H] as const), ...back.map((b, k) => [b, T + GAP + (back.length - 1 - k) * H] as const)]);
  const height = back.length ? T + GAP + back.length * H : T + 20;
  // A merged one returns to main before the next one's label starts, so its way back crosses no label.
  const span = (k: number) => Math.max(16, Math.min(140, k + 1 < back.length ? x.get(back[k + 1])! - x.get(back[k])! + 10 : now - x.get(back[k])! - 40));
  const links = [...new Map(Object.values(overlaps).map((ss) => [[...ss].sort().join(" "), ss])).values()]
    .map((ss) => out.filter((b) => ss.includes(b.s.name)).map((b) => y.get(b)!))
    .filter((ys) => ys.length > 1);
  useEffect(() => {
    const b = box.current, el = b?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (b && el && (el.offsetTop < b.scrollTop || el.offsetTop + el.offsetHeight > b.scrollTop + b.clientHeight)) b.scrollTop = el.offsetTop - b.clientHeight / 3;
  }, [sel, W]);
  return (
    <section className="card gt-map" aria-label={t("Branches")}>
      <div className="gt-maphead">
        <span className="gt-key"><i className="gt-key-idle" />{t("No changes yet")}</span>
        <span className="gt-key"><i className="gt-key-warn" />{t("Same file changed")}</span>
        <span className="gt-key"><i className="gt-key-in" />{t("In {base}", { base })}</span>
        {more}
      </div>
      <div ref={box} className="gt-mapbox">
        {W > 0 && <div className="gt-canvas" style={{ height }} onKeyDown={keys}>
          <svg width={W} height={height} aria-hidden="true">
            {out.map((b) => {
              const xi = x.get(b)!, yi = y.get(b)!, on = b === sel, dots = Math.min(b.s.ahead, 6);
              return <g key={b.s.name} className={`gt-ln gt-ln--${tone(b)}${on ? " gt-ln--on" : ""}`}>
                <path d={`M${xi} ${T}V${yi + R}Q${xi} ${yi} ${xi + R} ${yi}H${now}`} />
                {Array.from({ length: dots }, (_, j) => <circle key={j} className="gt-commit-dot" cx={xi + 40 + ((now - 70 - xi) * (j + 1)) / (dots + 1)} cy={yi} r={3.5} />)}
                <circle className={`gt-end${b.overlap.length ? " gt-end--warn" : ""}`} cx={now} cy={yi} r={6} />
              </g>;
            })}
            {back.map((b, k) => {
              const xi = x.get(b)!, yk = y.get(b)!, w = span(k), r = Math.min(R, w / 2);
              return <g key={b.s.name} className={`gt-ln gt-ln--in${b === sel ? " gt-ln--on" : ""}`}>
                <path d={`M${xi} ${T}V${yk - r}Q${xi} ${yk} ${xi + r} ${yk}H${xi + w - r}Q${xi + w} ${yk} ${xi + w} ${yk - r}V${T}`} />
                <circle className="gt-join" cx={xi + w} cy={T} r={5} />
              </g>;
            })}
            {links.map((ys, k) => {
              const xc = now + 14 + 7 * (k % 10);
              return <g key={k} className="gt-link"><path d={`M${xc} ${Math.min(...ys)}V${Math.max(...ys)}${ys.map((v) => `M${now + 6} ${v}H${xc}`).join("")}`} /></g>;
            })}
            <line className="gt-trunk" x1={4} y1={T} x2={now} y2={T} />
            {forks.map((b) => <circle key={b.s.name} className="gt-fork" cx={x.get(b)} cy={T} r={4} />)}
            <circle className="gt-now" cx={now} cy={T} r={7} />
          </svg>
          {out.map((b) => { const l = x.get(b)! + 16, top = y.get(b)!; return lane(b, { left: l, top: top - H + 8, maxWidth: now - 20 - l, height: H - 14 }); })}
          {[...back].reverse().map((b) => { const l = x.get(b)! + 16, top = y.get(b)!; return lane(b, { left: l, top: top + 8, maxWidth: W - 8 - l, height: H - 14 }); })}
          <span className="chip chip--mono chip--neutral gt-maintag" style={{ left: now + 14, top: T - 11 }} title={base}>{base}</span>
        </div>}
      </div>
    </section>
  );
}

const SHOWN = 5;
/** git status's two letters in words; the letters stay in the tooltip. */
const word = (c: string) => (c.includes("U") ? t("Conflict") : c === "??" || c.includes("A") || c.includes("C") ? t("New") : c.includes("D") ? t("Deleted") : c.includes("R") ? t("Renamed") : t("Changed"));

/** One repo, read-only: uncommitted files, the last commits and its branches. */
function Repo({ r, onOpenFile }: { r: RepoInfo; onOpenFile?: (at: string, rel: string) => void }) {
  const [all, setAll] = useState(false);
  const n = r.changes.length;
  return (
    <section className="card gt-repo">
      <div className="gt-repohead">
        <h2 className="in-trunc" title={r.path}>{r.name}</h2>
        {r.branch != null && <span className="chip chip--mono chip--neutral">{r.branch}</span>}
        {r.root !== "repo" && <span className="chip chip--neutral">{t("Attached")}</span>}
      </div>
      {r.branch == null ? <p className="small">{t("This folder is not a git repository, or it is not there any more.")}</p> : <>
        <div className="gt-block">
          <p className={`gt-state${n ? " gt-state--dirty" : ""}`}>{n ? t("{count} not committed", { count: count(n, "file") }) : t("Nothing to commit")}</p>
          {n > 0 && <div className="gt-rlist">
            {r.changes.slice(0, 300).map(([c, p]) => <button key={c + p} className="pj-node" title={p} disabled={!onOpenFile || c.includes("D")} onClick={() => onOpenFile?.(r.root, p)}><span className="gt-tag" title={c}>{word(c)}</span><span className="in-trunc">{p}</span></button>)}
            {n > 300 && <p className="small" style={{ padding: "4px 8px" }}>{t("{n} more.", { n: n - 300 })}</p>}
          </div>}
        </div>
        <div className="gt-block">
          <h3 className="gt-h">{t("Recent commits")}</h3>
          {r.commits.length === 0 && <p className="small">{t("No commits yet.")}</p>}
          {(all ? r.commits : r.commits.slice(0, SHOWN)).map((c) => (
            <div key={c.hash} className="gt-commit">
              <span className="mono">{c.hash}</span>
              <span className="in-trunc" title={`${c.subject} · ${c.author}`}>{c.subject}</span>
              <span className="small gt-time" title={new Date(c.at_ms).toLocaleString()}>{since(c.at_ms)}</span>
            </div>
          ))}
          {r.commits.length > SHOWN && <button className="btn btn--ghost btn--sm gt-showmore" onClick={() => setAll(!all)}>{all ? t("Show fewer") : t("Show {n} more", { n: r.commits.length - SHOWN })}</button>}
        </div>
        {r.branches.length > 0 && <details className="gt-more">
          <summary>{t("Branches")}<span className="chip chip--neutral">{r.branches.length}</span><span className="gt-chev">{icons.down}</span></summary>
          <div className="gt-rlist">
            {r.branches.map((b) => <div key={b.name} className="gt-branch"><span className="mono in-trunc in-grow" title={b.name}>{b.name}</span>{b.current && <span className="chip chip--ok">{t("Checked out")}</span>}<span className="small gt-time">{since(b.at_ms)}</span></div>)}
          </div>
        </details>}
      </>}
    </section>
  );
}
