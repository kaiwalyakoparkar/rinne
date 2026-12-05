import { KeyboardEvent, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Over } from "../Search";
import { icons } from "../../shell/Shell";
import { t } from "../../i18n";

export type Item = { label: string; run: () => void; off?: string; danger?: boolean } | null;

/** ⋯ menu of a row. Fixed to the window, so the scrolling list does not cut it off. null = a line. */
export function RowMenu({ label, items, icon = icons.more, tip = t("More") }: { label: string; items: () => Item[]; icon?: ReactNode; tip?: string }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const [top, setTop] = useState(0);
  const btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!at || !box.current) return;
    setTop(Math.max(8, Math.min(at.bottom + 4, innerHeight - box.current.offsetHeight - 8)));
    box.current.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [at]);
  useEffect(() => { if (!at) return; const f = () => setAt(null); addEventListener("resize", f); return () => removeEventListener("resize", f); }, [at]);
  const close = () => { setAt(null); btn.current?.focus(); };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // the list's own ↑/↓
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  };
  return <>
    <button ref={btn} className="btn--icon" aria-label={label} title={tip} aria-haspopup="menu" aria-expanded={!!at} onClick={() => setAt(at ? null : btn.current!.getBoundingClientRect())}>{icon}</button>
    {at && <>
      <div style={{ position: "fixed", inset: 0, zIndex: 8 }} onMouseDown={() => setAt(null)} />
      <div ref={box} role="menu" aria-label={label} className="card sx-rowmenu" style={{ top, left: Math.max(8, Math.min(at.left, innerWidth - 228)) }} onKeyDown={keys}>
        {items().map((it, i) => it ? <button key={it.label} role="menuitem" className="btn btn--ghost btn--sm" disabled={!!it.off} title={it.off} style={it.danger ? { color: "var(--danger)" } : undefined} onClick={() => { setAt(null); it.run(); }}>{it.label}</button> : <hr key={i} />)}
      </div>
    </>}
  </>;
}

/** One line of text: rename, move to track. */
export function AskLine({ title, label, value, hint, options, onSave, onClose }: { title: string; label: string; value: string; hint: string; options?: string[]; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  return (
    <Over title={title} onClose={onClose}>
      <form className="in-dbody stack" style={{ minHeight: 0 }} onSubmit={(e) => { e.preventDefault(); onSave(v.trim()); }}>
        <label className="field">{label}<input className="input" autoFocus value={v} maxLength={120} list={options && "sx-ask"} onChange={(e) => setV(e.target.value)} /></label>
        {options && <datalist id="sx-ask">{options.map((o) => <option key={o} value={o} />)}</datalist>}
        <span className="small">{hint}</span>
        <div className="row" style={{ justifyContent: "flex-end" }}><button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{t("Cancel")}</button><button className="btn btn--primary btn--sm">{t("Save")}</button></div>
      </form>
    </Over>
  );
}
