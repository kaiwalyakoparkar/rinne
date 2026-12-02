import { useEffect, useMemo, useRef, useState } from "react";
import { stepTo } from "../sessions/term";
import { failed } from "../../api";
import { Markdown } from "../Markdown";
import { icons } from "../../shell/Shell";
import { base, beside, fileSize, lineChar, Opened, proj } from "./client";
import { CodeEdit, CodeView, DiffView, extOf, HtmlPreview, jsonError, JsonTree } from "./Code";

/** Unsaved edits, kept while you look at other files or tabs (not after a restart). */
const drafts = new Map<string, { base: string; text: string }>();
export const hasDraft = (slug: string, at: string, rel: string) => drafts.has(`${slug}\n${at}\n${rel}`);

const CHANGED = "The file changed on disk";
type Tab = "text" | "preview" | "diff";

function loadWrap() { try { return localStorage.getItem("file-wrap") !== "0"; } catch { return true; } }

/** One file: read, edit, preview, compare with its base, rename, Trash. `note`: one of the project's notes, saved through its own command. */
export function Viewer({ slug, at, rel, line, note, onError, onMoved, onClose, onDraft, onSelect }: {
  slug: string; at: string; rel: string; line?: number; note?: boolean; onError: (m: string) => void;
  /** It was renamed (new path) or put in the Trash (null). */
  onMoved?: (to: string | null) => void; onClose?: () => void; onDraft?: () => void;
  /** The open file's selection changed (lines and characters from 0), or null when it is just open: editor link. */
  onSelect?: (sel: [number, number, number, number] | null, text: string) => void;
}) {
  const key = `${slug}\n${at}\n${rel}`;
  const [file, setFile] = useState<Opened | null>(null);
  const [missing, setMissing] = useState("");
  const [tab, setTab] = useState<Tab>("text");
  const [draft, setDraftState] = useState(drafts.get(key) ?? null);
  const setDraft = (d: { base: string; text: string } | null) => { if (d) drafts.set(key, d); else drafts.delete(key); setDraftState(d); onDraft?.(); };
  const [wrap, setWrapState] = useState(loadWrap);
  const setWrap = (w: boolean) => { setWrapState(w); try { localStorage.setItem("file-wrap", w ? "1" : "0"); } catch {} };
  const [side, setSide] = useState(false);
  const [diff, setDiff] = useState<{ against: string; patch: string } | null>(null);
  const [goto, setGoto] = useState(line);
  const [asking, setAsking] = useState<"line" | "rename" | "trash" | null>(null);
  const [value, setValue] = useState("");
  const [stale, setStale] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = base(rel), ext = extOf(name);
  const seen = useRef(0);

  const load = () => proj.open(slug, at, rel).then((f) => { seen.current = f.at_ms; setFile(f); setMissing(""); setStale(false); setConflict(false); }, (e) => setMissing(String(e)));
  useEffect(() => {
    load();
    // Looks at the file's time while it is open, so an edit by a session shows without a click.
    const t = setInterval(() => proj.stat(slug, at, rel).then((ms) => {
      if (ms == null || ms === seen.current) return;
      if (drafts.has(key)) { seen.current = ms; setStale(true); } else load();
    }).catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [key]);
  useEffect(() => { setGoto(line); if (line) setTab("text"); }, [line, key]);
  useEffect(() => { if (tab === "diff") { setDiff(null); proj.diff(slug, at, rel).then(setDiff).catch((e) => { setTab("text"); onError(failed("compare the file", e)); }); } }, [tab, key, file?.at_ms]);

  const text = draft?.text ?? (file?.kind === "text" ? file.data : "");
  const isText = file?.kind === "text";
  const canPreview = isText && ["md", "markdown", "html", "htm", "json"].includes(ext);
  const canDiff = at !== "notes";
  async function save(force = false) {
    if (!draft || busy) return;
    setBusy(true);
    try {
      await (note ? proj.noteSave(slug, rel, draft.base, draft.text, force) : proj.save(slug, at, rel, draft.base, draft.text, force));
      setDraft(null);
      await load();
    } catch (e) { if (String(e).includes(CHANGED)) setConflict(true); else onError(failed(`save ${name}`, e)); }
    finally { setBusy(false); }
  }
  async function answer() {
    if (asking === "line") { const n = Math.floor(Number(value)); if (n > 0) { setTab("text"); setGoto(n); setAsking(null); } return; }
    try {
      if (asking === "rename") { const to = beside(rel, value.trim()); await proj.rename(slug, at, rel, to); drafts.delete(key); setAsking(null); onMoved?.(to); }
      else if (asking === "trash") { await proj.trash(slug, at, rel); drafts.delete(key); setAsking(null); onMoved?.(null); }
    } catch (e) { onError(failed(asking === "rename" ? `rename ${name}` : `move ${name} to the Trash`, e)); }
  }
  const ask = (a: "line" | "rename" | "trash") => { setValue(a === "rename" ? name : ""); setAsking(asking === a ? null : a); };
  const json = tab === "preview" && ext === "json" ? jsonError(text) : null;
  // Editor link: say which file is open, then what is selected in it.
  useEffect(() => { if (file) onSelect?.(null, ""); }, [key, !!file]);
  const selected = (e: React.SyntheticEvent<HTMLElement>) => {
    if (!onSelect || !isText) return;
    const ta = e.currentTarget.querySelector("textarea");
    if (ta && document.activeElement === ta) {
      const [a, b] = [lineChar(ta.value, ta.selectionStart), lineChar(ta.value, ta.selectionEnd)];
      return onSelect([...a, ...b], ta.value.slice(ta.selectionStart, ta.selectionEnd));
    }
    // Read-only text: by rows (data-n); ponytail: characters within a row are not worked out, the row's start and the
    // selected text's own end stand in.
    const s = getSelection();
    const row = (n: Node | null | undefined) => Number((n instanceof Element ? n : n?.parentElement)?.closest("[data-n]")?.getAttribute("data-n") ?? 0);
    if (!s || s.isCollapsed || !e.currentTarget.contains(s.anchorNode)) return;
    const [r1, r2] = [row(s.anchorNode), row(s.focusNode)].sort((x, y) => x - y);
    const t = s.toString();
    if (r1) onSelect([r1 - 1, 0, r2 - 1, t.length - t.lastIndexOf("\n") - 1], t);
  };

  // Find in this file (⌘F): every match ignoring case; the current one's line is marked and scrolled to.
  const [find, setFind] = useState<{ q: string; at: number } | null>(null);
  const [sel, setSel] = useState<[number, number] | undefined>();
  const findBox = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => {
    const out: number[] = [], s = text.toLowerCase(), n = find?.q.toLowerCase() ?? "";
    if (n) for (let i = s.indexOf(n); i >= 0 && out.length < 5000; i = s.indexOf(n, i + n.length)) out.push(i);
    return out;
  }, [text, find?.q]);
  const pos = find && hits.length ? hits[Math.min(find.at, hits.length) - 1] : null;
  const markLine = pos == null ? undefined : text.slice(0, pos).split("\n").length;
  useEffect(() => { if (markLine) { setTab("text"); if (!draft) setGoto(markLine); } }, [markLine, pos]);
  const openFind = () => { if (!isText) return; setFind((f) => f ?? { q: "", at: 1 }); requestAnimationFrame(() => findBox.current?.select()); };
  const closeFind = () => { if (draft && pos != null && find) setSel([pos, pos + find.q.length]); setFind(null); };
  const step = (d: 1 | -1) => setFind((f) => (f && hits.length ? { ...f, at: stepTo(f.at, hits.length, d) } : f));

  return (
    <section className="pj-viewer" aria-label={`File ${rel}`} onKeyDown={(e) => { if (e.metaKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "f" && isText) { e.preventDefault(); e.stopPropagation(); openFind(); } }}>
      <div className="pj-vhead">
        <span className="in-grow"><b className="in-trunc" style={{ display: "block" }} title={rel}>{name}{draft && <span title="Not saved"> •</span>}</b><span className="small in-trunc" style={{ display: "block", fontSize: 12 }} title={rel}>{rel}{file && ` · ${fileSize(file.size)}`}</span></span>
        {draft ? <>
          <button className="btn btn--ghost btn--sm" onClick={() => { setDraft(null); setConflict(false); setStale(false); load(); }}>Discard</button>
          <button className="btn btn--primary btn--sm" disabled={busy || (draft.text === draft.base && !stale)} onClick={() => save()}>Save <kbd style={{ border: 0, color: "inherit" }}>⌘S</kbd></button>
        </> : file?.editable && <button className="btn btn--secondary btn--sm" onClick={() => { setTab("text"); setDraft({ base: file.data, text: file.data }); }}>Edit</button>}
        {onClose && <button className="btn--icon" aria-label="Close file" onClick={onClose}>{icons.close}</button>}
      </div>
      <div className="pj-vbar">
        {(canPreview || canDiff) && isText && <div className="seg sx-seg" role="tablist" aria-label="View">
          {([["text", "Text"], ...(canPreview ? [["preview", ext === "json" ? "Tree" : "Preview"]] : []), ...(canDiff ? [["diff", "Changes"]] : [])] as [Tab, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
        </div>}
        {tab === "diff" && <div className="seg sx-seg" role="tablist" aria-label="Show changes">{([false, true] as const).map((s) => <button key={String(s)} role="tab" aria-selected={side === s} onClick={() => setSide(s)}>{s ? "Side by side" : "Inline"}</button>)}</div>}
        <span style={{ flex: 1 }} />
        {isText && tab === "text" && <>
          <button className="btn btn--ghost btn--sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{wrap ? "Wrap on" : "Wrap off"}</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={asking === "line"} onClick={() => ask("line")}>Go to line</button>
        </>}
        {isText && <button className="btn btn--ghost btn--sm" aria-expanded={!!find} title="Find in this file · ⌘F" onClick={() => (find ? closeFind() : openFind())}>Find</button>}
        {isText && <button className="btn btn--ghost btn--sm" onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => onError("Could not copy the file."))}>{copied ? "Copied" : "Copy"}</button>}
        {onMoved && !note && <>
          <button className="btn btn--ghost btn--sm" aria-expanded={asking === "rename"} onClick={() => ask("rename")}>Rename</button>
          <button className="btn btn--ghost btn--sm" aria-expanded={asking === "trash"} onClick={() => ask("trash")}>Trash</button>
        </>}
        <button className="btn btn--ghost btn--sm" onClick={() => proj.finder(slug, at, rel).catch((e) => onError(String(e)))}>Finder</button>
      </div>
      {asking && (
        <form className="pj-ask" onSubmit={(e) => { e.preventDefault(); answer(); }} onKeyDown={(e) => { if (e.key === "Escape") setAsking(null); }}>
          {asking === "trash" ? <span className="small in-grow">Move {name} to the Trash? You can put it back from there.</span>
            : <input className="input in-grow" autoFocus style={{ minHeight: 32 }} aria-label={asking === "line" ? "Line number" : "New name"} placeholder={asking === "line" ? "Line number" : "New name"} inputMode={asking === "line" ? "numeric" : undefined} value={value} onChange={(e) => setValue(e.target.value)} />}
          <button className="btn btn--secondary btn--sm" autoFocus={asking === "trash"} disabled={asking === "line" ? !(Number(value) > 0) : asking === "rename" && (!value.trim() || value.trim() === name)}>{asking === "line" ? "Go" : asking === "rename" ? "Rename" : "Move to Trash"}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAsking(null)}>Cancel</button>
        </form>
      )}
      {find && (
        <form role="search" aria-label={`Find in ${name}`} className="pj-find" onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
            else if (e.key === "Enter" || (e.metaKey && e.key.toLowerCase() === "g")) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          }}>
          <input ref={findBox} className="input" aria-label="Text to find" placeholder="Find in this file" value={find.q} onChange={(e) => setFind({ q: e.target.value, at: 1 })} />
          <span className="small tf-count" role="status" aria-live="polite">{!find.q ? "" : hits.length ? `${Math.min(find.at, hits.length)} of ${hits.length}${hits.length >= 5000 ? "+" : ""}` : "No match"}</span>
          <button type="button" className="btn--icon" aria-label="Previous match" title="Previous · ⇧↵" disabled={!hits.length} onClick={() => step(-1)}>↑</button>
          <button type="button" className="btn--icon" aria-label="Next match" title="Next · ↵" disabled={!hits.length} onClick={() => step(1)}>↓</button>
          <button type="button" className="btn--icon" aria-label="Close find" title={draft ? "Close and select the match · esc" : "Close · esc"} onClick={closeFind}>✕</button>
        </form>
      )}
      {(stale || conflict) && draft && (
        <div className="banner banner--warn row" role="alert" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="in-grow">{name} changed on disk since you started editing. Your edit is not saved yet.</span>
          <button className="btn btn--ghost btn--sm" onClick={() => { setDraft(null); load(); }}>Reload, drop my edit</button>
          <button className="btn btn--ghost btn--sm" onClick={() => save(true)}>Replace it with mine</button>
        </div>
      )}
      {missing ? <div className="empty"><p>{missing}</p><button className="btn btn--secondary btn--sm" onClick={load}>Try again</button></div>
        : !file ? <p className="small" style={{ padding: 16 }}>Loading…</p>
        : <div className="pj-vbody" onMouseUp={selected} onKeyUp={selected}>
          {file.note && <p className="small" style={{ padding: "8px 16px" }}>{file.note}</p>}
          {file.kind === "image" ? <div className="pj-pad"><img src={`data:${file.mime};base64,${file.data}`} alt={name} style={{ maxWidth: "100%" }} /></div>
            : file.kind === "pdf" ? <Pdf data={file.data} name={name} />
            : !isText ? null
            : tab === "diff" ? (diff ? <><p className="small" style={{ padding: "8px 16px" }}>Compared with {diff.against}.{draft && " Your unsaved edit is not in this."}</p><DiffView patch={diff.patch} side={side} /></> : <p className="small" style={{ padding: 16 }}>Comparing…</p>)
            : tab === "preview" && canPreview ? (
              ext === "json" ? (json ? <div className="pj-pad"><p role="alert" style={{ color: "var(--danger)" }}>Line {json.line}, column {json.col}: {json.message}</p><button className="btn btn--secondary btn--sm" style={{ marginTop: 8 }} onClick={() => { setTab("text"); setGoto(json.line); }}>Show line {json.line}</button></div> : <div className="pj-pad mono" style={{ fontSize: 13 }}><JsonTree value={JSON.parse(text)} /></div>)
              : ext.startsWith("htm") ? <HtmlPreview text={text} name={name} /> : <div className="pj-pad"><Markdown text={text} /></div>)
            : draft ? <CodeEdit text={draft.text} name={name} wrap={wrap} line={goto} mark={find ? markLine : undefined} sel={sel} onChange={(t) => setDraft({ ...draft, text: t })} onSave={() => save()} />
            : <CodeView text={text} name={name} wrap={wrap} line={goto} />}
        </div>}
    </section>
  );
}

function Pdf({ data, name }: { data: string; name: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "application/pdf" }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [data]);
  return url ? <iframe title={name} src={url} className="pj-frame" /> : null;
}
