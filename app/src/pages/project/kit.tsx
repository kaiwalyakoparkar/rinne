// Parts the project tabs share (Overview, Plan, Files, Git, Settings). Styles: styles/project/kit.css.
import { KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { failed } from "../../api";
import { icons } from "../../shell/Shell";
import { agentStatus, STATUS } from "../../status";
import type { SessInfo } from "../Sessions";
import { Over } from "../Search";
import { Check, Info, proj } from "./client";
import { Viewer } from "./Viewer";
import { t } from "../../i18n";

/** Read the project's own records, again every few seconds: sessions tick items and write notes too. */
export function useInfo(slug: string, onError: (m: string) => void) {
  const [info, setInfo] = useState<Info | null>(null);
  const said = useRef("");
  const refresh = () => proj.read(slug).then((i) => { setInfo(i); said.current = ""; }, (e) => { if (said.current !== String(e)) { said.current = String(e); onError(failed(t("read the project"), e)); } });
  useEffect(() => { setInfo(null); refresh(); const t = setInterval(refresh, 5000); return () => clearInterval(t); }, [slug]);
  /** Do it, then read again either way; a refused change explains itself. */
  const act = async (what: string, f: () => Promise<unknown>) => { try { await f(); return true; } catch (e) { onError(failed(what, e)); return false; } finally { refresh(); } };
  return { info, refresh, act };
}

/** A checklist: tick, edit, remove, add. */
export function Checklist({ items, label, empty, onTick, onEdit, onRemove, onAdd }: { items: Check[]; label: string; empty?: string; onTick: (c: Check) => void; onEdit: (c: Check, v: string) => void; onRemove: (c: Check) => void; onAdd: (v: string) => Promise<boolean> }) {
  const [edit, setEdit] = useState<{ line: number; text: string } | null>(null);
  const [add, setAdd] = useState("");
  return (
    <div className="stack" style={{ gap: 4 }}>
      {items.length === 0 && empty && <p className="small">{empty}</p>}
      {items.map((c) => (
        <div key={`${c.line} ${c.text}`} className="pj-item">
          <input type="checkbox" checked={c.done} aria-label={c.text} onChange={() => onTick(c)} />
          {edit?.line === c.line ? (
            <form className="row in-grow" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); if (edit.text.trim()) { onEdit(c, edit.text); setEdit(null); } }} onKeyDown={(e) => { if (e.key === "Escape") setEdit(null); }}>
              <input className="input in-grow" autoFocus style={{ minHeight: 30, minWidth: 0 }} aria-label={t("Edit item")} maxLength={500} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} /><button className="btn btn--secondary btn--sm">{t("Save")}</button>
            </form>
          ) : <>
            <span className="in-grow" style={{ overflowWrap: "anywhere", color: c.done ? "var(--ink-3)" : undefined, textDecoration: c.done ? "line-through" : undefined }}>{c.text}</span>
            <span className="pj-acts"><button className="btn btn--ghost btn--sm" onClick={() => setEdit({ line: c.line, text: c.text })}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" aria-label={t("Remove {text}", { text: c.text })} onClick={() => onRemove(c)}>{t("Remove")}</button></span>
          </>}
        </div>
      ))}
      <form className="row" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (add.trim() && (await onAdd(add))) setAdd(""); }}>
        <input className="input in-grow" style={{ minHeight: 32, minWidth: 0 }} aria-label={label} placeholder={label} maxLength={500} value={add} onChange={(e) => setAdd(e.target.value)} /><button className="btn btn--secondary btn--sm" disabled={!add.trim()}>{t("Add")}</button>
      </form>
    </div>
  );
}

export function Progress({ n, m }: { n: number; m: number }) {
  return <div className="row" style={{ gap: 12 }}><div className="bar" style={{ flex: 1 }} role="progressbar" aria-valuenow={n} aria-valuemin={0} aria-valuemax={m}><span style={{ width: `${m ? (100 * n) / m : 0}%` }} /></div><span className="mono">{n}/{m}</span></div>;
}

export const progress = (i: Info) => { const all = i.notes.phases.flatMap((p) => p.items); return [all.filter((x) => x.done).length, all.length] as const; };

/** One of the project's notes in an editor, made the first time it is saved. */
export function NoteDialog({ slug, file, have, onClose, onError }: { slug: string; file: string; have: boolean; onClose: () => void; onError: (m: string) => void }) {
  const [made, setMade] = useState(have);
  const [busy, setBusy] = useState(false);
  const START: Record<string, string> = { "brief.md": "# Brief\n\nWhat this project is, who it is for, and the rules every session should know.\n", "plan.md": t("# Plan\n"), "tracker.md": "# Tracker\n\n## Phase 1: \n- [ ] \n", "todos.md": t("# Todos\n\n"), "memory.md": t("# Memory\n") };
  const make = () => { setBusy(true); proj.noteSave(slug, file, null, START[file] ?? "", false).then(() => setMade(true)).catch((e) => onError(failed(`make ${file}`, e))).finally(() => setBusy(false)); };
  return (
    <Over title={file} onClose={onClose}>
      <div style={{ height: "70vh", display: "flex", minHeight: 0 }}>
        {made ? <Viewer slug={slug} at="notes" rel={file} note onError={onError} /> : <div className="empty" style={{ flex: 1 }}><p>{t("{file} is not there yet. Every session of this project is told about it once it is.", { file: file })}</p><button className="btn btn--primary btn--sm" disabled={busy} onClick={make}>{t("Make {file}", { file: file })}</button></div>}
      </div>
    </Over>
  );
}

/** A session's state in one word, the same on Overview, Plan and Git. */
export type SessionState = "needs" | "working" | "ready" | "finished" | "stopped" | "merged";

/** In main, else Needs you, else Working, else Ready to merge, else Finished or Stopped. Only what the session list
 * already carries: status (active / merged), the terminal's live state and activity, commits ahead, changed files. */
export function sessionState(s: SessInfo, waiting: boolean): SessionState {
  if (s.status === "merged") return "merged";
  const a = agentStatus(s.state, s.activity, waiting);
  if (a === "needs" || a === "working") return a;
  if (s.status === "active" && (s.ahead > 0 || s.changes.length > 0)) return "ready";
  return a === "stopped" ? "stopped" : "finished"; // ponytail: live at its prompt (idle) counts as Finished
}

const CHIP: Record<SessionState, string> = { needs: "chip--warn", working: "chip--info", ready: "chip--ok", finished: "chip--neutral", stopped: "chip--neutral", merged: "chip--neutral" };

/** The state's word on a chip; its hint on hover. `base` names the branch for Ready to merge and In main. */
export function StateChip({ state, base, title }: { state: SessionState; base: string; title?: string }) {
  const [label, hint] = state === "ready" ? [t("Ready to merge"), t("Has work that is not in {base} yet", { base })]
    : state === "merged" ? [t("In {base}", { base }), STATUS.merged.hint]
    : [STATUS[state].label, STATUS[state].hint];
  return <span className={`chip ${CHIP[state]}`} title={title ?? hint}>{label}</span>;
}

/** One row menu entry. `off`: why it is disabled. `confirm`: asks inside the menu first (`ask`, then `yes` or Keep). */
export type MenuItem = { label: string; run: () => void; off?: string; danger?: boolean; confirm?: { ask: string; yes: string } };

/** A row's ··· menu. Fixed to the window, so a scrolling list does not cut it off. ↑/↓ move, Esc or a click outside
 * closes it and focus goes back to its button. */
export function RowMenu({ name, items }: { name: string; items: MenuItem[] }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const [ask, setAsk] = useState<MenuItem | null>(null);
  const [top, setTop] = useState(0);
  const btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const label = t("More for {name}", { name }), qid = useId();
  useLayoutEffect(() => {
    if (!at || !box.current) return;
    setTop(Math.max(8, Math.min(at.bottom + 4, innerHeight - box.current.offsetHeight - 8)));
    box.current.querySelector<HTMLElement>(ask ? "[data-keep]" : "button:not(:disabled)")?.focus();
  }, [at, ask]);
  useEffect(() => { if (!at) return; const f = () => { setAt(null); setAsk(null); }; addEventListener("resize", f); return () => removeEventListener("resize", f); }, [at]);
  const close = () => { setAt(null); setAsk(null); btn.current?.focus(); };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // the list's or dialog's own keys
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  };
  const pick = (it: MenuItem) => { if (it.confirm) return setAsk(it); close(); it.run(); };
  return <>
    <button ref={btn} className="btn--icon pj-more" aria-label={label} title={t("More")} aria-haspopup="menu" aria-expanded={!!at} onClick={() => (at ? close() : setAt(btn.current!.getBoundingClientRect()))}>{icons.more}</button>
    {at && <>
      <div className="pj-menu-back" onMouseDown={(e) => { e.preventDefault(); close(); }} />
      <div ref={box} role="menu" aria-label={label} className="card pj-menu" style={{ top, left: Math.max(8, Math.min(at.left, innerWidth - 228)) }} onKeyDown={keys}>
        {ask?.confirm ? <>
          <p id={qid} className="small pj-menu-ask">{ask.confirm.ask}</p>
          <button role="menuitem" aria-describedby={qid} className="btn btn--ghost btn--sm pj-menu-danger" onClick={() => { close(); ask.run(); }}>{ask.confirm.yes}</button>
          <button role="menuitem" aria-describedby={qid} data-keep className="btn btn--ghost btn--sm" onClick={close}>{t("Keep")}</button>
        </> : items.map((it) => <button key={it.label} role="menuitem" className={`btn btn--ghost btn--sm${it.danger || it.confirm ? " pj-menu-danger" : ""}`} disabled={!!it.off} title={it.off} onClick={() => pick(it)}>{it.label}</button>)}
      </div>
    </>}
  </>;
}

/** A tab's head: its title, one line of live status, and at most one main button on the right. */
export function TabHead({ title, status, action }: { title: string; status?: ReactNode; action?: ReactNode }) {
  return <header className="pj-head"><div className="pj-head-text"><h1>{title}</h1><p className="pj-head-status" role="status">{status}</p></div>{action}</header>;
}
