import { useEffect, useRef, useState } from "react";
import { failed } from "../../api";
import { listen } from "@tauri-apps/api/event";
import { base, beside, FileNode, ide, IdeDiff, OPEN_FILE, OpenFile, Place, proj, TabProps } from "./client";
import { DiffView } from "./Code";
import { hasDraft, Viewer } from "./Viewer";
import { t, t as tr } from "../../i18n";

/** Drag, or ←/→ when focused, to resize what is beside it; double-click resets. `from`: which side the sized panel is on. */
export function Grip({ label, value, min, max, from, onChange, onReset }: { label: string; value: number; min: number; max: number; from: "left" | "right"; onChange: (v: number) => void; onReset: () => void }) {
  const drag = useRef<{ x: number; v: number } | null>(null);
  const sign = from === "left" ? 1 : -1, set = (v: number) => onChange(Math.round(Math.min(max, Math.max(min, v))));
  return <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0} className="sx-divider" title={t("Drag to resize. Double-click to reset.")}
    onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, v: value }; } }}
    onPointerMove={(e) => { if (drag.current) set(drag.current.v + sign * (e.clientX - drag.current.x)); }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onDoubleClick={onReset}
    onKeyDown={(e) => { const d = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0; if (d) { e.preventDefault(); set(value + sign * d); } }} />;
}
export function useStored(key: string, def: number): [number, (v: number | null) => void] {
  const [v, set] = useState(() => { try { const n = Number(localStorage.getItem(key)); return n > 0 ? n : def; } catch { return def; } });
  return [v, (n) => { set(n ?? def); try { if (n == null) localStorage.removeItem(key); else localStorage.setItem(key, String(n)); } catch {} }];
}

/** One folder level; opens its own children when asked. */
function Level({ slug, at, rel, depth, open, sel, version, onToggle, onPick }: { slug: string; at: string; rel: string; depth: number; open: Set<string>; sel: string | null; version: number; onToggle: (rel: string) => void; onPick: (rel: string, dir: boolean) => void }) {
  const [list, setList] = useState<FileNode[] | null>(null);
  const [bad, setBad] = useState("");
  useEffect(() => { let on = true; proj.tree(slug, at, rel).then((l) => { if (on) { setList(l); setBad(""); } }, (e) => { if (on) setBad(String(e)); }); return () => { on = false; }; }, [slug, at, rel, version]);
  const pad = { paddingLeft: 8 + depth * 14 };
  if (bad) return <p className="small" style={pad}>{bad}</p>;
  if (!list) return <p className="small" style={pad}>{t("Loading…")}</p>;
  return <>
    {list.length === 0 && <p className="small" style={pad}>{t("Empty")}</p>}
    {list.map((n) => (
      <div key={n.rel} role="none">
        <button role="treeitem" aria-expanded={n.dir ? open.has(n.rel) : undefined} aria-selected={sel === n.rel} className="pj-node" style={pad} title={n.rel} onClick={() => { if (n.dir) onToggle(n.rel); onPick(n.rel, n.dir); }}>
          <span aria-hidden="true" className="pj-caret">{n.dir ? (open.has(n.rel) ? "▾" : "▸") : ""}</span><span className="in-trunc">{n.name}{!n.dir && hasDraft(slug, at, n.rel) && " •"}</span>
        </button>
        {n.dir && open.has(n.rel) && <div role="group"><Level {...{ slug, at, open, sel, version, onToggle, onPick }} rel={n.rel} depth={depth + 1} /></div>}
      </div>
    ))}
    {list.length >= 2000 && <p className="small" style={pad}>{t("Only the first 2,000 are shown. Use the search.")}</p>}
  </>;
}

/** Files of the repo, a session's copy, the notes or an attached folder. `show`: open this one. */
export function ProjectFiles({ ws, onError, show }: TabProps & { show?: { at: string; rel: string; line?: number } }) {
  const slug = ws.slug;
  const [at, setAt] = useState(show?.at ?? "repo");
  const [folders, setFolders] = useState<string[]>([]);
  const [hasNotes, setHasNotes] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string | null>(null);
  const [file, setFile] = useState<{ rel: string; line?: number } | null>(show ? { rel: show.rel, line: show.line } : null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<string[] | null>(null);
  const [version, setVersion] = useState(0);
  const [making, setMaking] = useState<"file" | "folder" | null>(null);
  const [name, setName] = useState("");
  const [side, setSide] = useStored("project-files", 260);
  useEffect(() => { proj.read(slug).then((i) => { setFolders(i.state.folders); setHasNotes(i.notes.have.length > 0 || i.notes.added.length > 0); }).catch((e) => onError(String(e))); }, [slug]);
  useEffect(() => { if (show) { setAt(show.at); setFile({ rel: show.rel, line: show.line }); setSel(show.rel); } }, [show?.at, show?.rel, show?.line]);
  useEffect(() => {
    if (!q.trim()) { setHits(null); return; }
    let on = true;
    const t = setTimeout(() => proj.find(slug, at, q).then((h) => { if (on) setHits(h); }).catch((e) => onError(failed(tr("search the files"), e))), 150);
    return () => { on = false; clearTimeout(t); };
  }, [q, at, slug, version]);
  const toggle = (rel: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(rel)) n.add(rel); return n; });
  // New things go into the chosen folder, or beside the chosen file.
  const [selDir, setSelDir] = useState(false);
  const inDir = !sel ? "" : selDir ? `${sel}/` : sel.includes("/") ? `${sel.slice(0, sel.lastIndexOf("/"))}/` : "";
  async function make(e: React.FormEvent) {
    e.preventDefault();
    const rel = inDir + name.trim();
    try {
      if (making === "folder") { await proj.newFolder(slug, at, rel); } else { await proj.save(slug, at, rel, null, "", false); setFile({ rel }); setSel(rel); setSelDir(false); }
      if (inDir) setOpen((o) => new Set(o).add(inDir.slice(0, -1)));
      setMaking(null); setName(""); setVersion((v) => v + 1);
    } catch (x) { onError(failed(making === "folder" ? t("make the folder") : t("make the file"), x)); }
  }
  // A chosen folder: rename it, or move it (and all in it) to the Trash.
  const [folderAsk, setFolderAsk] = useState<{ kind: "rename" | "trash"; name: string } | null>(null);
  async function folderAct(e: React.FormEvent) {
    e.preventDefault();
    if (!sel || !folderAsk) return;
    try {
      if (folderAsk.kind === "rename") { const to = beside(sel, folderAsk.name.trim()); await proj.rename(slug, at, sel, to); setSel(to); }
      else { await proj.trash(slug, at, sel); setSel(null); }
      setOpen((o) => new Set([...o].filter((x) => x !== sel && !x.startsWith(`${sel}/`))));
      if (file && (file.rel === sel || file.rel.startsWith(`${sel}/`))) setFile(null);
      setFolderAsk(null); setVersion((v) => v + 1);
    } catch (x) { onError(failed(folderAsk.kind === "rename" ? `rename ${base(sel)}` : t("move {base} to the Trash", { base: base(sel) }), x)); }
  }
  const places: [string, string][] = [["repo", t("Repo · {base}", { base: ws.base })], ...ws.sessions.filter((s) => s.copy && s.status === "active").map((s) => [`session:${s.name}`, t("Session · {name}", { name: s.name })] as [string, string]), ...(hasNotes ? [["notes", t("Project notes")] as [string, string]] : []), ...folders.map((f, i) => [`folder:${i}`, t("Attached · {slice}", { slice: f.slice(f.lastIndexOf("/") + 1) })] as [string, string])];
  return (
    <div className="pj-files">
      <aside className="pj-side" style={{ width: side }} aria-label={t("Files")}>
        <select className="input" aria-label={t("Whose files")} style={{ minHeight: 34 }} value={at} onChange={(e) => { setAt(e.target.value); setFile(null); setSel(null); setOpen(new Set()); }}>{places.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input className="input" type="search" aria-label={t("Search file names")} placeholder={t("Search file names")} style={{ minHeight: 32, minWidth: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row" style={{ gap: 4 }}>
          <button className="btn btn--ghost btn--sm" aria-expanded={making === "file"} onClick={() => setMaking(making === "file" ? null : "file")}>{t("New file")}</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={making === "folder"} onClick={() => setMaking(making === "folder" ? null : "folder")}>{t("New folder")}</button>
          <button className="btn--icon" style={{ marginLeft: "auto" }} aria-label={t("Reload the list")} title={t("Reload the list")} onClick={() => setVersion((v) => v + 1)}>↻</button>
        </div>
        {making && <form className="stack" style={{ gap: 6 }} onSubmit={make} onKeyDown={(e) => { if (e.key === "Escape") setMaking(null); }}>
          <input className="input" autoFocus style={{ minHeight: 32, minWidth: 0 }} aria-label={(making === "folder" ? t("Name of the new folder") : t("Name of the new file"))} placeholder={`${inDir}name`} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="row" style={{ gap: 4 }}><button className="btn btn--primary btn--sm" disabled={!name.trim()}>{making === "folder" ? t("Make folder") : t("Make file")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setMaking(null)}>{t("Cancel")}</button></div>
        </form>}
        {sel && selDir && !hits && <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
          <span className="small in-trunc" style={{ flex: 1, minWidth: 0 }} title={sel}>{base(sel)}/</span>
          <button className="btn btn--ghost btn--sm" aria-expanded={folderAsk?.kind === "rename"} onClick={() => setFolderAsk(folderAsk?.kind === "rename" ? null : { kind: "rename", name: base(sel) })}>{t("Rename")}</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={folderAsk?.kind === "trash"} onClick={() => setFolderAsk(folderAsk?.kind === "trash" ? null : { kind: "trash", name: "" })}>{t("Trash")}</button>
        </div>}
        {folderAsk && sel && selDir && <form className="stack" style={{ gap: 6 }} onSubmit={folderAct} onKeyDown={(e) => { if (e.key === "Escape") setFolderAsk(null); }}>
          {folderAsk.kind === "rename" ? <input className="input" autoFocus style={{ minHeight: 32, minWidth: 0 }} aria-label={t("New folder name")} value={folderAsk.name} onChange={(e) => setFolderAsk({ ...folderAsk, name: e.target.value })} />
            : <span className="small">{t("Move {base} and everything in it to the Trash? You can put it back from there.", { base: base(sel) })}</span>}
          <div className="row" style={{ gap: 4 }}>
            <button className="btn btn--secondary btn--sm" autoFocus={folderAsk.kind === "trash"} disabled={folderAsk.kind === "rename" && (!folderAsk.name.trim() || folderAsk.name.trim() === base(sel))}>{folderAsk.kind === "rename" ? t("Rename") : t("Move to Trash")}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setFolderAsk(null)}>{t("Cancel")}</button>
          </div>
        </form>}
        <div className="pj-tree" role="tree" aria-label={t("File tree")}>
          {hits ? <>{hits.length === 0 && <p className="small" style={{ padding: 8 }}>{t("No file name matches.")}</p>}{hits.map((h) => <button key={h} role="treeitem" aria-selected={file?.rel === h} className="pj-node" title={h} onClick={() => { setFile({ rel: h }); setSel(h); setSelDir(false); }}><span className="in-trunc" style={{ direction: "rtl", textAlign: "left" }}>{h}</span></button>)}</>
            : <Level key={at} slug={slug} at={at} rel="" depth={0} open={open} sel={sel} version={version} onToggle={toggle} onPick={(rel, dir) => { setSel(rel); setSelDir(dir); if (!dir) setFile({ rel }); }} />}
        </div>
      </aside>
      <Grip label={t("Resize the file list")} value={side} min={180} max={480} from="left" onChange={setSide} onReset={() => setSide(null)} />
      {file ? <Viewer key={`${at}\n${file.rel}`} slug={slug} at={at} rel={file.rel} line={file.line} onError={onError} onMoved={(to) => { setVersion((v) => v + 1); setFile(to ? { rel: to } : null); setSel(to); }} />
        : <div className="empty" style={{ flex: 1 }}><p>{t("Choose a file to read or edit it. A session's copy shows that session's work; Repo is your own folder.")}</p></div>}
    </div>
  );
}

/** Beside the terminal: opens the file whose path was clicked in it. Mount once at the end of the sessions row. */
export function FilePanel({ onError }: { onError: (m: string) => void }) {
  const [at, setAt] = useState<(Place & { line?: number; n: number }) | null>(null);
  const [w, setW] = useStored("file-panel", 520);
  useEffect(() => {
    const f = (e: Event) => {
      const { term, text, line } = (e as CustomEvent<OpenFile>).detail;
      proj.locate(term, text).then((p) => setAt((o) => ({ ...p, line, n: (o?.n ?? 0) + 1 }))).catch((x) => onError(String(x)));
    };
    window.addEventListener(OPEN_FILE, f);
    return () => window.removeEventListener(OPEN_FILE, f);
  }, []);
  // Editor link: changes Claude Code proposes wait here first; the open file and selection go back to it.
  const [diffs, setDiffs] = useState<IdeDiff[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () => ide.diffs().then(setDiffs).catch(() => {});
    load();
    const un = listen("ide", load);
    return () => { un.then((f) => f()).catch(() => {}); };
  }, []);
  const said = useRef<ReturnType<typeof setTimeout>>(undefined);
  const select = (sel: [number, number, number, number] | null, text: string) => {
    if (!at) return;
    clearTimeout(said.current);
    said.current = setTimeout(() => ide.selection(at.slug, at.at, at.rel, sel, text).catch(() => {}), 250);
  };
  const answer = async (d: IdeDiff, accept: boolean) => {
    setBusy(true);
    try { await ide.answer(d.id, accept); setDiffs((l) => l.filter((x) => x.id !== d.id)); } catch (e) { onError(failed(accept ? t("save the change to {base}", { base: base(d.rel) }) : t("answer Claude Code"), e)); } finally { setBusy(false); }
  };
  const d = diffs[0];
  if (!at && !d) return null;
  return <>
    <Grip label={t("Resize the file panel")} value={w} min={300} max={Math.max(320, Math.round(innerWidth * 0.6))} from="right" onChange={setW} onReset={() => setW(null)} />
    <aside className="pj-panel" style={{ width: w, maxWidth: "60%" }} aria-label={d ? t("Proposed change") : t("File from the terminal")}>
      {d ? (
        <section className="pj-viewer" aria-label={t("Proposed change to {rel}", { rel: d.rel })}>
          <div className="pj-vhead"><span className="in-grow"><b className="in-trunc" style={{ display: "block" }} title={d.rel}>{d.new_file ? t("New file ") : t("Change to ")}{base(d.rel)}</b><span className="small in-trunc" style={{ display: "block", fontSize: 12 }}>{t("Claude Code in")}{" "}{d.session} · {d.rel}{diffs.length > 1 ? t(" · {x} more waiting", { x: diffs.length - 1 }) : ""}</span></span></div>
          <div className="pj-vbar"><span className="small in-grow">{t("Accept saves it in {session}’s own copy. Reject tells Claude Code no.", { session: d.session })}</span>
            <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => answer(d, false)}>{t("Reject")}</button>
            <button className="btn btn--primary btn--sm" disabled={busy} autoFocus onClick={() => answer(d, true)}>{t("Accept")}</button></div>
          <div className="pj-vbody"><DiffView patch={d.patch} side={false} /></div>
        </section>
      ) : at && <Viewer key={`${at.slug}\n${at.at}\n${at.rel}\n${at.n}`} slug={at.slug} at={at.at} rel={at.rel} line={at.line} onError={onError} onSelect={select} onClose={() => setAt(null)} onMoved={(to) => setAt(to ? { ...at, rel: to, line: undefined } : null)} />}
    </aside>
  </>;
}
