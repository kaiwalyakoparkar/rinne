import { KeyboardEvent, PointerEvent, useRef, useState } from "react";
import { icons } from "../../shell/Shell";
import { t } from "../../i18n";

export type Cond = { step: number; has: boolean; text: string };
export type Note = { x: number; y: number; text: string };
/** The parts of a flow step the canvas needs; the rest passes through untouched. */
export type CStep = { name: string; action: { kind: string; slug?: string }; text: string; after?: number[] | null; when?: Cond | null; pos?: [number, number] | null };

const W = 200, H = 78;

/** The steps (0-based) step i runs after: the one before it unless it names others. Same rule as core/src/flow.rs. */
export const deps = (steps: CStep[], i: number) => steps[i].after ?? (i > 0 ? [i - 1] : []);

/** Every step that runs before i. */
export function upstream(steps: CStep[], i: number): Set<number> {
  const seen = new Set<number>(), todo = [...deps(steps, i)];
  while (todo.length) { const d = todo.pop()!; if (d < steps.length && !seen.has(d)) { seen.add(d); todo.push(...deps(steps, d)); } }
  return seen;
}

/** After moving or removing steps: `map[old] = new index`, or -1 when removed. Fixes "runs after", conditions and {{step N}}. */
export function remap<S extends CStep>(old: S[], order: number[]): S[] {
  const map = old.map((_, i) => order.indexOf(i));
  const line = old.every((s) => s.after == null); // a plain list stays one: each step after the one now before it
  return order.map((o) => {
    const s = old[o];
    const after = line ? null : deps(old, o).map((d) => map[d]).filter((d) => d >= 0);
    const when = s.when && map[s.when.step - 1] >= 0 ? { ...s.when, step: map[s.when.step - 1] + 1 } : null;
    const text = s.text.replace(/\{\{\s*step\s+(\d+)\s*\}\}/g, (m, n) => (map[Number(n) - 1] >= 0 ? `{{step ${map[Number(n) - 1] + 1}}}` : m));
    return { ...s, after, when, text };
  });
}

/** Where a box is: its own place, else by depth (rows) and order (columns). */
export function placeOf(steps: CStep[], i: number): [number, number] {
  if (steps[i].pos) return steps[i].pos!;
  const depth = (k: number, seen = new Set<number>()): number => (seen.has(k) ? 0 : (seen.add(k), Math.max(-1, ...deps(steps, k).filter((d) => d < steps.length).map((d) => depth(d, seen))) + 1));
  const d = depth(i), col = steps.slice(0, i).filter((_, k) => !steps[k].pos && depth(k) === d).length;
  return [40 + col * (W + 40), 40 + d * (H + 56)];
}

/** Would `from -> to` (to runs after from) close a loop? */
const loops = (steps: CStep[], from: number, to: number) => from === to || upstream(steps, from).has(to);

export function Canvas({ steps, notes, kindOf, onSteps, onNotes, onOpen }: { steps: CStep[]; notes: Note[]; kindOf: (s: CStep) => string; onSteps: (s: CStep[]) => void; onNotes: (n: Note[]) => void; onOpen: (i: number) => void }) {
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [linking, setLinking] = useState<number | null>(null);
  const [say, setSay] = useState("");
  const drag = useRef<{ kind: "pan" | "step" | "note"; i: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const at = steps.map((_, i) => placeOf(steps, i));
  const setPos = (i: number, p: [number, number]) => onSteps(steps.map((s, k) => (k === i ? { ...s, pos: [Math.round(p[0]), Math.round(p[1])] } : s)));
  const link = (from: number, to: number) => {
    if (loops(steps, from, to)) { setSay(t("Step {x} cannot run after step {x2}: that would make a loop.", { x: to + 1, x2: from + 1 })); return; }
    onSteps(steps.map((s, k) => (k === to ? { ...s, after: [...new Set([...deps(steps, k), from])] } : s)));
    setSay(t("Step {x} now runs after step {x2}.", { x: to + 1, x2: from + 1 })); setLinking(null);
  };
  const unlink = (from: number, to: number) => { onSteps(steps.map((s, k) => (k === to ? { ...s, after: deps(steps, k).filter((d) => d !== from) } : s))); setSay(t("Step {x} no longer runs after step {x2}.", { x: to + 1, x2: from + 1 })); };
  const down = (e: PointerEvent, kind: "pan" | "step" | "note", i = 0) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button,textarea,input")) return;
    const o = kind === "pan" ? [view.x, view.y] : kind === "step" ? at[i] : [notes[i].x, notes[i].y];
    drag.current = { kind, i, sx: e.clientX, sy: e.clientY, ox: o[0], oy: o[1] };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.stopPropagation();
  };
  const move = (e: PointerEvent) => {
    const d = drag.current; if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (d.kind === "pan") setView({ ...view, x: d.ox + dx, y: d.oy + dy });
    else if (d.kind === "step") setPos(d.i, [d.ox + dx / view.z, d.oy + dy / view.z]);
    else onNotes(notes.map((n, k) => (k === d.i ? { ...n, x: Math.round(d.ox + dx / view.z), y: Math.round(d.oy + dy / view.z) } : n)));
  };
  const zoom = (f: number) => setView((v) => ({ ...v, z: Math.min(2, Math.max(0.4, Math.round(v.z * f * 100) / 100)) }));
  const keys = (e: KeyboardEvent, i: number, note = false) => {
    if ((e.target as HTMLElement).closest("textarea,input") || !e.key.startsWith("Arrow")) return;
    const step = e.shiftKey ? 64 : 16, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]!;
    e.preventDefault();
    if (note) onNotes(notes.map((n, k) => (k === i ? { ...n, x: n.x + d[0], y: n.y + d[1] } : n)));
    else setPos(i, [at[i][0] + d[0], at[i][1] + d[1]]);
  };
  const edges = steps.flatMap((_, to) => deps(steps, to).filter((f) => f < steps.length).map((from) => ({ from, to })));
  return (
    <div className="fc-wrap">
      <div className="row fc-tools" role="toolbar" aria-label={t("Canvas")}>
        <button className="btn--icon" aria-label={t("Zoom out")} onClick={() => zoom(1 / 1.2)}>−</button>
        <span className="small" style={{ minWidth: 44, textAlign: "center" }}>{Math.round(view.z * 100)} %</span>
        <button className="btn--icon" aria-label={t("Zoom in")} onClick={() => zoom(1.2)}>{icons.plus}</button>
        <button className="btn btn--ghost btn--sm" onClick={() => setView({ x: 0, y: 0, z: 1 })}>{t("Reset view")}</button>
        <button className="btn btn--ghost btn--sm" onClick={() => onSteps(steps.map((s) => ({ ...s, pos: null })))}>{t("Tidy")}</button>
        <button className="btn btn--secondary btn--sm" disabled={notes.length >= 50} onClick={() => onNotes([...notes, { x: 520 - view.x / view.z, y: 40 - view.y / view.z, text: "" }])}>{t("Add note")}</button>
        {linking !== null && <span className="small" role="status">{t("Pick the step that runs after step")}{" "}{linking + 1}. <a role="button" tabIndex={0} onClick={() => setLinking(null)} onKeyDown={(e) => e.key === "Enter" && setLinking(null)}>{t("Cancel")}</a></span>}
        {linking === null && say && <span className="small" role="status">{say}</span>}
      </div>
      <div className="fc" onPointerDown={(e) => down(e, "pan")} onPointerMove={move} onPointerUp={() => { drag.current = null; }}
        onWheel={(e) => { if (e.metaKey || e.ctrlKey) zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1); else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })); }}>
        <div className="fc-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="fc-edges" width="4000" height="4000" aria-hidden="true">
            <defs><marker id="fc-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor" /></marker></defs>
            {edges.map(({ from, to }) => { const [ax, ay] = at[from], [bx, by] = at[to], x1 = ax + W / 2, y1 = ay + H, x2 = bx + W / 2, y2 = by, m = Math.max(40, Math.abs(y2 - y1) / 2); return <path key={`${from}-${to}`} d={`M${x1} ${y1} C${x1} ${y1 + m} ${x2} ${y2 - m} ${x2} ${y2 - 2}`} fill="none" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#fc-arrow)" />; })}
          </svg>
          {edges.map(({ from, to }) => { const [ax, ay] = at[from], [bx, by] = at[to]; return <button key={`x${from}-${to}`} className="fc-cut" style={{ left: (ax + bx + W) / 2 - 9, top: (ay + H + by) / 2 - 9 }} aria-label={t("Remove: step {x} runs after step {x2}", { x: to + 1, x2: from + 1 })} title={t("Remove this arrow")} onClick={() => unlink(from, to)}>×</button>; })}
          {steps.map((s, i) => (
            <div key={i} className="fc-box" role="group" tabIndex={0} aria-label={t("Step {x}: {name}. Arrow keys move it.", { x: i + 1, name: s.name })} data-linking={linking === i || undefined}
              style={{ left: at[i][0], top: at[i][1], width: W, height: H }} onPointerDown={(e) => down(e, "step", i)} onKeyDown={(e) => keys(e, i)}>
              <b className="fc-name">{i + 1}. {s.name || t("No name")}</b>
              <span className="small fc-kind">{kindOf(s)}{s.when ? (s.when.has ? t(" · only if step {step} has “{text}”", { step: s.when.step, text: s.when.text }) : t(" · only if step {step} lacks “{text}”", { step: s.when.step, text: s.when.text })) : ""}</span>
              <span className="fc-acts">
                {linking === null && <button className="btn btn--ghost btn--sm" title={t("Choose a step that runs after this one")} onClick={() => { setSay(""); setLinking(i); }}>{t("Connect")}</button>}
                {linking !== null && linking !== i && <button className="btn btn--secondary btn--sm" onClick={() => link(linking, i)}>{t("Runs after")}{" "}{linking + 1}</button>}
                <button className="btn btn--ghost btn--sm" onClick={() => onOpen(i)}>{t("Edit")}</button>
              </span>
            </div>
          ))}
          {notes.map((n, i) => (
            <div key={`n${i}`} className="fc-note" tabIndex={0} role="group" aria-label={t("Note {x}. Arrow keys move it.", { x: i + 1 })} style={{ left: n.x, top: n.y }} onPointerDown={(e) => down(e, "note", i)} onKeyDown={(e) => keys(e, i, true)}>
              <textarea aria-label={t("Note {x}", { x: i + 1 })} maxLength={2000} rows={3} value={n.text} placeholder={t("A note")} onChange={(e) => onNotes(notes.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} />
              <button className="bw-x" aria-label={t("Delete note {x}", { x: i + 1 })} onClick={() => onNotes(notes.filter((_, k) => k !== i))}>{icons.close}</button>
            </div>
          ))}
        </div>
      </div>
      <p className="small">{t("Drag boxes and notes, or focus one and use the arrow keys. Drag the background to move around; ⌘ and scroll to zoom. Steps whose earlier steps are done run side by side, up to 3 at once.")}</p>
    </div>
  );
}
