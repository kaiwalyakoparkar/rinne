import { useEffect, useMemo, useRef, useState } from "react";
import { Doc, failed, insight, LibFile, Preview } from "../api";
import { useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { since } from "../status";
import { Markdown } from "./Markdown";
import { Over } from "./Search";
import { t, t as tr } from "../i18n";

const KINDS: [LibFile["kind"], string][] = [["image", t("Images")], ["document", t("Documents")], ["code", t("Code")], ["sheet", t("Sheets")], ["media", t("Media")], ["other", t("Other")]];
const ORIGIN: Record<LibFile["origin"], string> = { changed: t("Made or changed"), attachment: t("Attached"), scratch: t("Scratch") };
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const ext = (n: string) => (n.includes(".") ? n.slice(n.lastIndexOf(".") + 1) : "file").slice(0, 5);
const isMd = (n: string) => /\.(md|markdown)$/i.test(n);
const PAGE = 200;

function loadView(): "list" | "grid" {
  try { return localStorage.getItem("library-view") === "grid" ? "grid" : "list"; } catch { return "list"; }
}

/** A picture once it scrolls into view (small images only); otherwise the file's ending. */
function Thumb({ f, row }: { f: LibFile; row?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (f.kind !== "image" || f.size > 3 * 1024 * 1024 || !ref.current) return;
    let on = true;
    const o = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      o.disconnect();
      insight.preview(f.path).then((p) => { if (on && p.kind === "image") setSrc(`data:${p.mime};base64,${p.data}`); }).catch(() => {}); // i18n: English (a data URL)
    });
    o.observe(ref.current);
    return () => { on = false; o.disconnect(); };
  }, [f.path, f.at_ms]);
  return <span ref={ref} className={`in-thumb ${row ? "in-thumb--row" : ""}`} aria-hidden="true">{src ? <img src={src} alt="" onError={() => setSrc("")} /> : ext(f.name)}</span>;
}

function FileDialog({ f, folders, onClose, onMark, onError }: { f: LibFile; folders: string[]; onClose: () => void; onMark: (fav: boolean, folder: string) => void; onError: (m: string) => void }) {
  const go = useNav();
  const [p, setP] = useState<Preview | null>(null);
  const [raw, setRaw] = useState(false);
  const [pdf, setPdf] = useState("");
  useEffect(() => {
    let url = "", on = true;
    insight.preview(f.path).then((x) => {
      if (!on) return;
      if (x.kind === "pdf") {
        url = URL.createObjectURL(new Blob([Uint8Array.from(atob(x.data), (c) => c.charCodeAt(0))], { type: "application/pdf" }));
        setPdf(url);
      }
      setP(x);
    }).catch((e) => { if (on) setP({ kind: "none", mime: "", data: "", note: String(e) }); });
    return () => { on = false; if (url) URL.revokeObjectURL(url); };
  }, [f.path]);
  const open = (reveal: boolean) => insight.open(f.path, reveal).catch((e) => onError(failed(reveal ? t("show the file in Finder") : t("open the file"), e)));
  return (
    <Over title={f.name} onClose={onClose} head={<>
      <button className="btn--icon" aria-pressed={f.favourite} aria-label={f.favourite ? t("Remove from favourites") : t("Add to favourites")} title={f.favourite ? t("Remove from favourites") : t("Add to favourites")} style={{ color: f.favourite ? "var(--warn)" : undefined }} onClick={() => onMark(!f.favourite, f.folder)}>{icons.star}</button>
      <button className="btn btn--secondary btn--sm" onClick={() => open(true)}>{t("Show in Finder")}</button>
      <button className="btn btn--primary btn--sm" onClick={() => open(false)}>{t("Open")}</button>
    </>}>
      <div className="in-tools" style={{ padding: "8px 16px", borderBottom: "1px solid var(--line)" }}>
        <span className="small in-grow in-trunc" title={f.path}>{ORIGIN[f.origin]} · {f.owner}{f.project && ` · ${f.project}`} · {f.rel} · {size(f.size)} · {new Date(f.at_ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
        {folders.length > 0 && (
          <label className="row small" style={{ gap: 8 }}>{t("Folder")}{" "}<select className="input" style={{ minHeight: 32 }} value={f.folder} onChange={(e) => onMark(f.favourite, e.target.value)}><option value="">{t("None")}</option>{folders.map((x) => <option key={x}>{x}</option>)}</select></label>
        )}
        {p?.kind === "text" && isMd(f.name) && <button className="btn btn--ghost btn--sm" onClick={() => setRaw(!raw)}>{raw ? t("Show formatted") : t("Show plain text")}</button>}
        {(f.terminal || f.bot) && <button className="btn btn--ghost btn--sm" onClick={() => go(f.bot ? { page: "bots", bot: f.bot } : { page: "sessions", session: f.terminal })}>{t("Go to {owner_kind}", { owner_kind: f.owner_kind })}</button>}
      </div>
      <div className="in-dbody" style={p?.kind === "pdf" ? { padding: 0, display: "flex", height: "75vh" } : undefined}>
        {p?.note && <p className="small" style={{ paddingBottom: 12 }}>{p.note}</p>}
        {!p ? <p className="small">{t("Loading…")}</p>
          : p.kind === "image" ? <img src={`data:${p.mime};base64,${p.data}`} alt={f.name} style={{ maxWidth: "100%", display: "block", margin: "0 auto" }} />
          : p.kind === "pdf" ? <iframe title={f.name} src={pdf} style={{ border: 0, width: "100%", height: "100%" }} />
          : p.kind === "text" ? (isMd(f.name) && !raw ? <Markdown text={p.data} /> : <pre className="trace" style={{ margin: 0, maxHeight: "none" }}>{p.data || t("This file is empty.")}</pre>) : null}
      </div>
    </Over>
  );
}

function Files({ path, onError }: { path?: string; onError: (m: string) => void }) {
  const [data, setData] = useState<{ files: LibFile[]; folders: string[] } | null>(null);
  const [bad, setBad] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<LibFile["kind"] | "">("");
  const [sort, setSort] = useState<"new" | "name" | "size">("new");
  const [view, setViewState] = useState(loadView);
  const setView = (v: "list" | "grid") => { setViewState(v); try { localStorage.setItem("library-view", v); } catch {} };
  /** "" = all, "*" = favourites, else a folder */
  const [place, setPlace] = useState("");
  const [sel, setSel] = useState<string | null>(path ?? null);
  const [edit, setEdit] = useState<{ from: string; name: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [max, setMax] = useState(PAGE);
  const load = () => { setBusy(true); return insight.library().then((d) => { setData(d); setBad(""); }).catch((e) => setBad(String(e))).finally(() => setBusy(false)); };
  useEffect(() => { load(); }, []);
  useEffect(() => setMax(PAGE), [q, kind, sort, place]);
  const files = data?.files ?? [];
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const l = files.filter((f) => (!kind || f.kind === kind) && (place === "" || (place === "*" ? f.favourite : f.folder === place)) && words.every((w) => `${f.rel} ${f.owner} ${f.project}`.toLowerCase().includes(w)));
    return sort === "name" ? [...l].sort((a, b) => a.name.localeCompare(b.name)) : sort === "size" ? [...l].sort((a, b) => b.size - a.size) : l;
  }, [data, q, kind, sort, place]);
  const f = files.find((x) => x.path === sel);

  async function mark(x: LibFile, favourite: boolean, folder: string) {
    try { await insight.mark(x.path, favourite, folder); setData((d) => d && { ...d, files: d.files.map((y) => (y.path === x.path ? { ...y, favourite, folder } : y)) }); }
    catch (e) { onError(failed(t("save that"), e)); }
  }
  async function folder(from: string, to: string) {
    try { await insight.folder(from, to); setEdit(null); setRemoving(false); setPlace(to); await load(); } catch (e) { onError(failed(to ? t("save the folder") : t("remove the folder"), e)); }
  }
  if (bad && !data) return <section className="card empty"><p>{t("Could not list your files. {bad}", { bad: bad })}</p><button className="btn btn--secondary" onClick={load}>{t("Try again")}</button></section>;
  if (!data) return <section className="card empty" aria-busy="true"><p>{t("Looking through your sessions' copies…")}</p></section>;
  const side = (key: string, label: string, n: number) => <button key={key} aria-current={place === key || undefined} onClick={() => { setPlace(key); setRemoving(false); setEdit(null); }}><span className="in-grow in-trunc">{label}</span><span className="small">{n}</span></button>;
  return (
    <div className="in-split">
      <nav className="in-side" aria-label={t("Library folders")}>
        {side("", t("All files"), files.length)}
        {side("*", t("Favourites"), files.filter((x) => x.favourite).length)}
        <span className="eyebrow" style={{ padding: "12px 10px 4px" }}>{t("Folders")}</span>
        {data.folders.map((x) => side(x, x, files.filter((y) => y.folder === x).length))}
        {edit ? (
          <form className="stack" style={{ gap: 8, padding: "4px 0" }} onSubmit={(e) => { e.preventDefault(); if (edit.name.trim()) folder(edit.from, edit.name.trim()); }} onKeyDown={(e) => { if (e.key === "Escape") setEdit(null); }}>
            <input className="input" autoFocus aria-label={t("Folder name")} placeholder={t("Folder name")} maxLength={60} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} style={{ minHeight: 32, minWidth: 0, width: "100%" }} />
            <div className="row" style={{ gap: 4 }}><button className="btn btn--primary btn--sm" disabled={!edit.name.trim()}>{t("Save")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEdit(null)}>{t("Cancel")}</button></div>
          </form>
        ) : <button onClick={() => setEdit({ from: "", name: "" })}>{t("{plus}New folder", { plus: icons.plus })}</button>}
      </nav>
      <div className="stack" style={{ minWidth: 0 }}>
        <div className="in-tools">
          <input className="input in-grow" type="search" aria-label={t("Search files")} placeholder={t("Search files")} value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 160 }} />
          <select className="input" aria-label={t("Type")} value={kind} onChange={(e) => setKind(e.target.value as LibFile["kind"] | "")}><option value="">{t("All types")}</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <select className="input" aria-label={t("Sort")} value={sort} onChange={(e) => setSort(e.target.value as "new" | "name" | "size")}><option value="new">{t("Newest first")}</option><option value="name">{t("Name")}</option><option value="size">{t("Largest first")}</option></select>
          <div className="seg" role="tablist" aria-label={t("View")}>{(["list", "grid"] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v === "list" ? t("List") : t("Grid")}</button>)}</div>
          <button className="btn btn--secondary btn--sm" onClick={load} disabled={busy}>{busy ? t("Looking…") : t("Refresh")}</button>
        </div>
        {place && place !== "*" && (
          <div className="row" style={{ gap: 8 }}>
            {removing ? <><span className="small">{t("Remove the folder {place}? Its files stay where they are.", { place: place })}</span><button className="btn btn--secondary btn--sm" onClick={() => folder(place, "")}>{t("Remove folder")}</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(false)}>{t("Keep it")}</button></>
              : <><button className="btn btn--ghost btn--sm" onClick={() => setEdit({ from: place, name: place })}>{t("Rename folder")}</button><button className="btn btn--ghost btn--sm" onClick={() => setRemoving(true)}>{t("Remove folder")}</button></>}
          </div>
        )}
        {shown.length === 0 ? (
          <section className="card empty"><p>{files.length === 0 ? t("No files yet. When a session or bot makes or changes a file, or you attach one, it shows here.") : place && !q && !kind ? (place === "*" ? t("No favourites yet. Open a file and press the star.") : t("This folder is empty. Open a file and choose this folder.")) : t("No files match. Clear the search or the type filter.")}</p></section>
        ) : view === "list" ? (
          <div className="card" style={{ overflow: "hidden" }}>
            {shown.slice(0, max).map((x) => (
              <button key={x.path} className="in-row" onClick={() => setSel(x.path)}>
                <Thumb f={x} row />
                <span className="in-grow"><span className="in-trunc" style={{ display: "block", fontWeight: 600 }}>{x.name}</span><span className="small in-trunc" style={{ display: "block" }}>{x.owner}{x.project && ` · ${x.project}`} · {x.rel}</span></span>
                {x.favourite && <span style={{ color: "var(--warn)", display: "inline-flex" }} title={t("Favourite")}>{icons.star}</span>}
                {x.folder && <span className="chip chip--neutral">{x.folder}</span>}
                <span className="small" style={{ flex: "none", width: 64, textAlign: "right" }}>{size(x.size)}</span>
                <span className="small" style={{ flex: "none", width: 36, textAlign: "right" }} title={new Date(x.at_ms).toLocaleString()}>{since(x.at_ms)}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="in-grid">
            {shown.slice(0, max).map((x) => (
              <button key={x.path} className="card in-cardbtn" onClick={() => setSel(x.path)} title={x.rel}>
                <Thumb f={x} />
                <span style={{ padding: "8px 12px 10px", minWidth: 0 }}><span className="in-trunc" style={{ display: "block", fontSize: 13, fontWeight: 600 }}>{x.favourite && "★ "}{x.name}</span><span className="small in-trunc" style={{ display: "block", fontSize: 12 }}>{x.owner} · {since(x.at_ms)}</span></span>
              </button>
            ))}
          </div>
        )}
        {shown.length > max && <button className="btn btn--secondary btn--sm" style={{ alignSelf: "center" }} onClick={() => setMax(max + PAGE)}>{t("Show {min} more of {length}", { min: Math.min(PAGE, shown.length - max), length: shown.length })}</button>}
      </div>
      {f && <FileDialog key={f.path} f={f} folders={data.folders} onClose={() => setSel(null)} onMark={(fav, fo) => mark(f, fav, fo)} onError={onError} />}
    </div>
  );
}

const GROUPS: [Doc["group"], string][] = [["project", t("Project files")], ["plan", t("Plans")], ["memory", t("Memory")], ["you", t("Your own")]];

/** Plans and agent files. Claude Code's own (under ~/.claude) are read-only; a project's can be edited. */
export function Plans({ path, onError }: { path?: string; onError: (m: string) => void }) {
  const [list, setList] = useState<Doc[] | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(path ?? null);
  const [text, setText] = useState<Record<string, string>>({});
  /** Unsaved edits by file, with the text they started from, so switching files never loses one. */
  const [drafts, setDrafts] = useState<Record<string, { base: string; text: string }>>({});
  const [note, setNote] = useState("");
  useEffect(() => { insight.docs().then((l) => { setList(l); setSel((s) => s ?? l.find((d) => d.group === "project")?.path ?? l[0]?.path ?? null); }).catch((e) => { setList([]); onError(failed(t("list plans and agent files"), e)); }); }, []);
  const d = list?.find((x) => x.path === sel);
  const read = (p: string) => insight.docRead(p).then((t) => setText((x) => ({ ...x, [p]: t }))).catch((e) => onError(failed(t("open the file"), e)));
  useEffect(() => { setNote(""); if (sel) read(sel); }, [sel]);
  const body = sel ? text[sel] : undefined;
  const draft = sel ? drafts[sel] : undefined;
  const drop = (p: string) => setDrafts(({ [p]: _, ...rest }) => rest);
  async function save() {
    if (!d || !draft) return;
    try { await insight.docSave(d.path, draft.base, draft.text); setText((x) => ({ ...x, [d.path]: draft.text })); drop(d.path); setNote(t("Saved. New sessions read it when their copy has it; commit it to share it.")); }
    catch (e) { onError(failed(`save ${d.name}`, e)); read(d.path); }
  }
  if (!list) return <section className="card empty" aria-busy="true"><p>{t("Looking for plans and agent files…")}</p></section>;
  if (!list.length) return <section className="card empty"><p>{t("No plans or agent files yet. Plans appear when Claude Code makes one in plan mode; CLAUDE.md and AGENTS.md appear when a project of yours has one.")}</p></section>;
  const hits = list.filter((x) => `${x.name} ${x.owner}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="in-split in-split--docs">
      <nav className="in-side" aria-label={t("Plans and agent files")}>
        <input className="input" type="search" aria-label={t("Search plans and agent files")} placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} style={{ minHeight: 32, marginBottom: 8, minWidth: 0 }} />
        {hits.length === 0 && <p className="small" style={{ padding: 10 }}>{t("Nothing matches.")}</p>}
        {GROUPS.map(([g, label]) => {
          const l = hits.filter((x) => x.group === g);
          return l.length === 0 ? null : (
            <div key={g}>
              <span className="eyebrow" style={{ display: "block", padding: "12px 10px 4px" }}>{label}</span>
              {l.map((x) => (
                <button key={x.path} className="in-pick" aria-current={x.path === sel || undefined} onClick={() => setSel(x.path)} title={x.path}>
                  <span className="in-grow"><span className="in-trunc" style={{ display: "block" }}>{x.name}{drafts[x.path] && " •"}</span>{x.owner && <span className="small in-trunc" style={{ display: "block", fontSize: 12, fontWeight: 400 }}>{x.owner}</span>}</span>
                  <span className="small">{since(x.at_ms)}</span>
                </button>
              ))}
            </div>
          );
        })}
      </nav>
      <section className="card" style={{ minWidth: 0, overflow: "hidden" }}>
        {!d ? <p className="small" style={{ padding: 24 }}>{sel ? t("That file is not there any more. Choose another.") : t("Choose a file.")}</p> : <>
          <div className="in-dhead">
            <span className="in-grow"><h2 className="in-trunc">{d.name}</h2><span className="small in-trunc" style={{ display: "block" }} title={d.path}>{d.path}</span></span>
            {!d.editable ? <span className="chip chip--neutral" title={d.group === "memory" ? t("Claude keeps this file itself") : t("It belongs to Claude Code; Rinne never changes it")}>{t("{lock} Read only", { lock: icons.lock })}</span>
              : draft ? <><button className="btn btn--ghost btn--sm" onClick={() => drop(d.path)}>{t("Discard changes")}</button><button className="btn btn--primary btn--sm" disabled={draft.text === draft.base} onClick={save}>{t("Save")}</button></>
              : <button className="btn btn--secondary btn--sm" disabled={body == null} onClick={() => { setNote(""); setDrafts((x) => ({ ...x, [d.path]: { base: body!, text: body! } })); }}>{t("Edit")}</button>}
          </div>
          {note && <p className="small" role="status" style={{ padding: "8px 16px 0" }}>{note}</p>}
          <div style={{ padding: 16 }}>
            {body == null ? <p className="small">{t("Loading…")}</p>
              : draft ? <textarea className="textarea mono" aria-label={t("Edit {name}", { name: d.name })} rows={24} value={draft.text} onChange={(e) => setDrafts((x) => ({ ...x, [d.path]: { ...draft, text: e.target.value } }))} onKeyDown={(e) => { if (e.metaKey && (e.key === "s" || e.key === "Enter")) { e.preventDefault(); save(); } }} />
              : body.trim() ? <Markdown text={body} /> : <p className="small">{t("This file is empty.")}</p>}
          </div>
        </>}
      </section>
    </div>
  );
}

export function Library({ tab, path, onError }: { tab?: "files" | "plans"; path?: string; onError: (m: string) => void }) {
  const [t, setT] = useState(tab ?? "files");
  return (
    <div className="main">
      <header className="header">
        <div className="titles"><h1>{tr("Library")}</h1><p className="sub">{t === "files" ? tr("Every file your sessions and bots made, changed or were given.") : tr("Claude Code's plans, each project's agent instructions, and what your agents remember.")}</p></div>
        <div className="actions"><div className="seg" role="tablist" aria-label={tr("Library")}><button role="tab" aria-selected={t === "files"} onClick={() => setT("files")}>{tr("Files")}</button><button role="tab" aria-selected={t === "plans"} onClick={() => setT("plans")}>{tr("Plans and agent files")}</button></div></div>
      </header>
      {t === "files" ? <Files path={tab !== "plans" ? path : undefined} onError={onError} /> : <Plans path={tab === "plans" ? path : undefined} onError={onError} />}
    </div>
  );
}
