import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { count, failed } from "../../api";
import { listen } from "@tauri-apps/api/event";
import { icons } from "../../shell/Shell";
import type { SessInfo, WsInfo } from "../Sessions";
import { base, beside, FileNode, ide, IdeDiff, ideSelect, OPEN_FILE, OpenFile, Place, proj, TabProps } from "./client";
import { DiffView } from "./Code";
import { sessionState, StateChip } from "./kit";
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

/** A changed file's mark in the tree: a dot, said as "changed". */
const Mark = () => <span className="fi-dot" title={t("Changed in this copy")}><span className="fi-sr">{t("changed")}</span></span>;
/** A path with its folders quieter than its name. */
const Path = ({ rel }: { rel: string }) => { const n = base(rel); return <span className="mono in-trunc fi-rel"><span className="fi-dir">{rel.slice(0, rel.length - n.length)}</span>{n}</span>; };
/** Folders from the top down to the one holding `rel`: "a", "a/b" for "a/b/c.ts". */
const folders = (rel: string) => rel.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"));

/** One folder level; opens its own children when asked. `changed`: files of this copy that differ from your folder. */
function Level({ slug, at, rel, depth, open, sel, version, changed, onToggle, onPick }: { slug: string; at: string; rel: string; depth: number; open: Set<string>; sel: string | null; version: number; changed: Set<string>; onToggle: (rel: string) => void; onPick: (rel: string, dir: boolean) => void }) {
  const [list, setList] = useState<FileNode[] | null>(null);
  const [bad, setBad] = useState("");
  useEffect(() => { let on = true; proj.tree(slug, at, rel).then((l) => { if (on) { setList(l); setBad(""); } }, (e) => { if (on) setBad(String(e)); }); return () => { on = false; }; }, [slug, at, rel, version]);
  const pad = { paddingLeft: 8 + depth * 14 };
  if (bad) return <p className="small" style={pad}>{bad}</p>;
  if (!list) return <p className="small" style={pad}>{t("Loading…")}</p>;
  return <>
    {list.length === 0 && <p className="small" style={pad}>{t("Empty")}</p>}
    {list.map((n) => {
      // ponytail: counts by scanning the copy's changed files (at most 300) per folder row; a prefix map if that shows.
      const inside = n.dir ? [...changed].filter((f) => f.startsWith(`${n.rel}/`)).length : 0;
      return (
        <div key={n.rel} role="none">
          <button role="treeitem" aria-expanded={n.dir ? open.has(n.rel) : undefined} aria-selected={sel === n.rel} className="pj-node" style={pad} title={n.rel} onClick={() => { if (n.dir) onToggle(n.rel); onPick(n.rel, n.dir); }}>
            <span aria-hidden="true" className="pj-caret">{n.dir && icons.down}</span><span className="in-trunc">{n.name}{!n.dir && hasDraft(slug, at, n.rel) && " •"}</span>
            {!n.dir && changed.has(n.rel) && <Mark />}
            {inside > 0 && <span className="fi-count" title={t("{files} changed in here", { files: count(inside, "file") })}>{inside}<span className="fi-sr"> {t("changed")}</span></span>}
          </button>
          {n.dir && open.has(n.rel) && <div role="group"><Level {...{ slug, at, open, sel, version, changed, onToggle, onPick }} rel={n.rel} depth={depth + 1} /></div>}
        </div>
      );
    })}
    {list.length >= 2000 && <p className="small" style={pad}>{t("Only the first 2,000 are shown. Use the search.")}</p>}
  </>;
}

const SHOWN = 6;
/** No file open: what each session changed, and what you opened last. One click opens either. */
function Landing({ ws, waiting, recent, placeName, onOpen, onSearch }: { ws: WsInfo; waiting?: (s: SessInfo) => boolean; recent: { at: string; rel: string }[]; placeName: (at: string) => string; onOpen: (at: string, rel: string) => void; onSearch: () => void }) {
  const [all, setAll] = useState<string[]>([]);
  const busy = ws.sessions.filter((s) => s.status === "active" && s.copy && s.changes.length > 0);
  return (
    <div className="fi-land">
      <div className="fi-land-in">
        <div className="stack" style={{ gap: 6 }}>
          <h2>{t("Open a file")}</h2>
          <p className="small">{t("Pick a file on the left to read or edit it. A session’s copy shows that session’s work; Your folder is your own.")}</p>
        </div>
        {busy.length > 0 && <section className="fi-sec" aria-label={t("Changed by sessions")}>
          <h3 className="fi-h3">{t("Changed by sessions")}</h3>
          {busy.map((s) => {
            const title = s.title || s.cc_title || s.task, more = all.includes(s.name);
            return (
              <div key={s.name} className="fi-group" role="group" aria-label={t("{name}’s copy", { name: s.name })}>
                <div className="fi-ghead">
                  <b className="mono fi-sname">{s.name}</b>
                  {title && <span className="small in-trunc in-grow" title={title}>{title}</span>}
                  <StateChip state={sessionState(s, !!waiting?.(s))} base={ws.base} />
                </div>
                {(more ? s.changes : s.changes.slice(0, SHOWN)).map((f) => {
                  const also = (ws.overlaps[f] ?? []).filter((x) => x !== s.name);
                  return <button key={f} className="pj-node fi-file" title={f} onClick={() => onOpen(`session:${s.name}`, f)}><Path rel={f} />{also.length > 0 && <span className="chip chip--warn">{t("also {names}", { names: also.join(", ") })}</span>}</button>;
                })}
                {s.changes.length > SHOWN && <button className="btn btn--ghost btn--sm fi-more" aria-expanded={more} onClick={() => setAll(more ? all.filter((x) => x !== s.name) : [...all, s.name])}>{more ? t("Show fewer") : t("Show {n} more", { n: s.changes.length - SHOWN })}</button>}
              </div>
            );
          })}
        </section>}
        {recent.length > 0 && <section className="fi-sec" aria-label={t("Recently opened")}>
          <h3 className="fi-h3">{t("Recently opened")}</h3>
          <div className="fi-group">{recent.map((r) => <button key={`${r.at}\n${r.rel}`} className="pj-node fi-file" title={r.rel} onClick={() => onOpen(r.at, r.rel)}><Path rel={r.rel} /><span className="small fi-where">{placeName(r.at)}</span></button>)}</div>
        </section>}
        {busy.length === 0 && recent.length === 0 && <div><button className="btn btn--secondary btn--sm" onClick={onSearch}>{icons.search}{t("Search file names")}</button></div>}
      </div>
    </div>
  );
}

/** Files of your folder, a session's copy, the notes or an attached folder. `show`: open this one. */
export function ProjectFiles({ ws, onError, waiting, show }: TabProps & { show?: { at: string; rel: string; line?: number } }) {
  const slug = ws.slug;
  const [at, setAt] = useState(show?.at ?? "repo");
  const [attached, setAttached] = useState<string[]>([]);
  const [hasNotes, setHasNotes] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => new Set(show ? folders(show.rel) : []));
  const [sel, setSel] = useState<string | null>(show?.rel ?? null);
  const [selDir, setSelDir] = useState(false);
  const [file, setFile] = useState<{ rel: string; line?: number } | null>(show ? { rel: show.rel, line: show.line } : null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<string[] | null>(null);
  const [version, setVersion] = useState(0);
  const [making, setMaking] = useState<"file" | "folder" | null>(null);
  const [name, setName] = useState("");
  const [side, setSide] = useStored("project-files", 260);
  const [drawer, setDrawer] = useState(false);
  const sideId = useId(), searchBox = useRef<HTMLInputElement>(null), drawerBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { proj.read(slug).then((i) => { setAttached(i.state.folders); setHasNotes(i.notes.have.length > 0 || i.notes.added.length > 0); }).catch((e) => onError(String(e))); }, [slug]);
  useEffect(() => { if (show) { setAt(show.at); setFile({ rel: show.rel, line: show.line }); setSel(show.rel); setOpen(new Set(folders(show.rel))); } }, [show?.at, show?.rel, show?.line]);
  useEffect(() => {
    if (!q.trim()) { setHits(null); return; }
    let on = true;
    const t = setTimeout(() => proj.find(slug, at, q).then((h) => { if (on) setHits(h); }).catch((e) => onError(failed(tr("search the files"), e))), 150);
    return () => { on = false; clearTimeout(t); };
  }, [q, at, slug, version]);
  const toggle = (rel: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(rel)) n.add(rel); return n; });
  // The chosen copy's changes against your folder: only a session's copy has them (ws.sessions, as on the Git tab).
  const sessOf = (k: string) => ws.sessions.find((s) => `session:${s.name}` === k);
  const sess = sessOf(at);
  const changedKey = sess?.changes.join("\n") ?? "";
  const changed = useMemo(() => new Set(changedKey ? changedKey.split("\n") : []), [changedKey]);
  // Recently opened here, kept on this Mac per project.
  const rKey = `files-recent:${slug}`;
  const [recent, setRecent] = useState<{ at: string; rel: string }[]>(() => { try { return JSON.parse(localStorage.getItem(rKey) ?? "[]"); } catch { return []; } });
  const keepRecent = (f: (r: { at: string; rel: string }[]) => { at: string; rel: string }[]) => setRecent((r) => { const n = f(r).slice(0, 8); try { localStorage.setItem(rKey, JSON.stringify(n)); } catch {} return n; });
  const forget = (rel: string) => keepRecent((r) => r.filter((x) => x.at !== at || (x.rel !== rel && !x.rel.startsWith(`${rel}/`))));
  useEffect(() => { if (file) keepRecent((r) => [{ at, rel: file.rel }, ...r.filter((x) => x.at !== at || x.rel !== file.rel)]); }, [at, file?.rel]);
  /** Opens a file of any place, its folders open in the tree. */
  const go = (k: string, rel: string) => {
    if (k !== at) setAt(k);
    setOpen((o) => (k !== at ? new Set(folders(rel)) : new Set([...o, ...folders(rel)])));
    setFile({ rel }); setSel(rel); setSelDir(false); setDrawer(false);
  };
  // New things go into the chosen folder, or beside the chosen file.
  const inDir = !sel ? "" : selDir ? `${sel}/` : sel.includes("/") ? `${sel.slice(0, sel.lastIndexOf("/"))}/` : "";
  async function make(e: React.FormEvent) {
    e.preventDefault();
    const rel = inDir + name.trim();
    try {
      if (making === "folder") { await proj.newFolder(slug, at, rel); } else { await proj.save(slug, at, rel, null, "", false); setFile({ rel }); setSel(rel); setSelDir(false); setDrawer(false); }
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
      forget(sel);
      setOpen((o) => new Set([...o].filter((x) => x !== sel && !x.startsWith(`${sel}/`))));
      if (file && (file.rel === sel || file.rel.startsWith(`${sel}/`))) setFile(null);
      setFolderAsk(null); setVersion((v) => v + 1);
    } catch (x) { onError(failed(folderAsk.kind === "rename" ? `rename ${base(sel)}` : t("move {base} to the Trash", { base: base(sel) }), x)); }
  }
  const places: [string, string][] = [["repo", t("Your folder · {base}", { base: ws.base })], ...ws.sessions.filter((s) => s.copy && s.status === "active").map((s) => [`session:${s.name}`, t("{name}’s copy", { name: s.name })] as [string, string]), ...(hasNotes ? [["notes", t("Project notes")] as [string, string]] : []), ...attached.map((f, i) => [`folder:${i}`, t("Attached · {slice}", { slice: base(f) })] as [string, string])];
  const placeName = (k: string) => places.find(([x]) => x === k)?.[1] ?? k;
  // ponytail: the page's tab bar (Sessions.tsx, or the preview's) gives this tab no "show Git" call, so its Git tab is
  // clicked. Upgrade: an onOpenGit prop from Sessions.tsx.
  const openGit = () => [...document.querySelectorAll<HTMLElement>(".sx-tabs [role=tab]")].find((b) => b.textContent === t("Git"))?.click();
  const others = file ? ws.sessions.filter((s) => s.status === "active" && s.copy && s.changes.includes(file.rel) && `session:${s.name}` !== at) : [];
  const foot = file && (others.length > 0 || sess) ? <>
    {others.length > 0 && <span className="fi-also">{t("Also changed by")}{" "}{others.map((s, i) => <Fragment key={s.name}>{i > 0 && ", "}<button className="fi-link" title={t("Open {name}’s copy of this file", { name: s.name })} onClick={() => go(`session:${s.name}`, file.rel)}>{s.name}</button></Fragment>)}</span>}
    {sess && <button className="btn btn--ghost btn--sm fi-git" onClick={openGit}>{icons.git}{t("Open in Git")}</button>}
  </> : undefined;
  const closeDrawer = () => { setDrawer(false); drawerBtn.current?.focus(); };
  return (
    <div className="pj-files" onKeyDown={(e) => { if (e.key === "Escape" && drawer && !making && !folderAsk) closeDrawer(); }}>
      <div className="fi-box">
        <aside id={sideId} className="pj-side" data-open={drawer || undefined} style={{ width: side }} aria-label={t("Files")}>
          <div className="fi-whose">
            <select className="input" aria-label={t("Whose files")} value={at} onChange={(e) => { setAt(e.target.value); setFile(null); setSel(null); setOpen(new Set()); }}>{places.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {sess ? <p className="small in-trunc" title={sess.branch ?? `rinne/${sess.name}`}><span className="mono">{sess.branch ?? `rinne/${sess.name}`}</span> · {changed.size ? t("{files} changed", { files: count(changed.size, "file") }) : t("No changes yet")}</p>
              : at === "repo" && <p className="small in-trunc mono" title={ws.repo}>{ws.repo}</p>}
          </div>
          <input ref={searchBox} className="input" type="search" aria-label={t("Search file names")} placeholder={t("Search file names")} style={{ minHeight: 32, minWidth: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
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
            {hits ? <>
              {hits.length === 0 && <p className="small" style={{ padding: 8 }}>{t("No file name matches.")}</p>}
              {hits.map((h) => <button key={h} role="treeitem" aria-selected={file?.rel === h} className="pj-node" title={h} onClick={() => go(at, h)}><span className="in-trunc" style={{ direction: "rtl", textAlign: "left" }}>{h}</span>{changed.has(h) && <Mark />}</button>)}
              {/* project_find stops at 200 (core project.rs). */}
              {hits.length >= 200 && <p className="small fi-cap">{t("Only the first 200 matches are shown. Type more of the name.")}</p>}
            </> : <Level key={at} slug={slug} at={at} rel="" depth={0} open={open} sel={sel} version={version} changed={changed} onToggle={toggle} onPick={(rel, dir) => { setSel(rel); setSelDir(dir); if (!dir) { setFile({ rel }); setDrawer(false); } }} />}
          </div>
        </aside>
        {drawer && <div className="fi-scrim" aria-hidden="true" onClick={closeDrawer} />}
        <Grip label={t("Resize the file list")} value={side} min={180} max={480} from="left" onChange={setSide} onReset={() => setSide(null)} />
        <div className="fi-main">
          <div className="fi-bar">
            <button ref={drawerBtn} className="btn btn--secondary btn--sm" aria-expanded={drawer} aria-controls={sideId} onClick={() => { setDrawer(!drawer); if (!drawer) requestAnimationFrame(() => searchBox.current?.focus()); }}>{icons.files}{t("Files")}</button>
            <span className="small in-trunc">{placeName(at)}</span>
          </div>
          {file ? <Viewer key={`${at}\n${file.rel}`} slug={slug} at={at} rel={file.rel} line={file.line} changed={changed.has(file.rel)} foot={foot} onError={onError} onSelect={ideSelect(slug, at, file.rel)}
            onMoved={(to) => { forget(file.rel); setVersion((v) => v + 1); setFile(to ? { rel: to } : null); setSel(to); }} />
            : <Landing ws={ws} waiting={waiting} recent={recent.filter((r) => places.some(([k]) => k === r.at))} placeName={placeName} onOpen={go}
              onSearch={() => { setDrawer(true); requestAnimationFrame(() => searchBox.current?.focus()); }} />}
        </div>
      </div>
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
      ) : at && <Viewer key={`${at.slug}\n${at.at}\n${at.rel}\n${at.n}`} slug={at.slug} at={at.at} rel={at.rel} line={at.line} onError={onError} onSelect={ideSelect(at.slug, at.at, at.rel)} onClose={() => setAt(null)} onMoved={(to) => setAt(to ? { ...at, rel: to, line: undefined } : null)} />}
    </aside>
  </>;
}
