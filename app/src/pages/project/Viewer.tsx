import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { stepTo } from "../sessions/term";
import { failed } from "../../api";
import { Markdown } from "../Markdown";
import { icons } from "../../shell/Shell";
import { base, beside, fileSize, lineChar, Opened, proj } from "./client";
import { changedLines, CodeEdit, CodeView, DiffView, extOf, HtmlPreview, jsonError, JsonTree } from "./Code";
import { RowMenu } from "./kit";
import { t } from "../../i18n";

/** Unsaved edits, kept while you look at other files or tabs (not after a restart). */
const drafts = new Map<string, { base: string; text: string }>();
export const hasDraft = (slug: string, at: string, rel: string) => drafts.has(`${slug}\n${at}\n${rel}`);

const CHANGED = t("The file changed on disk");
type Tab = "text" | "preview" | "diff";

function loadWrap() { try { return localStorage.getItem("file-wrap") !== "0"; } catch { return true; } }

/** The window is 820 px or less: one column, side by side shows inline. */
const NARROW = "(max-width: 820px)";
export function useNarrow() {
  const [n, setN] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => { const m = matchMedia(NARROW), f = () => setN(m.matches); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  return n;
}

/** What the two sides of a comparison are: a session's copy is compared with where it branched, the rest with the last commit. */
const sidesOf = (at: string): [string, string] => (at.startsWith("session:") ? [t("Your folder"), t("{name}’s copy", { name: at.slice(8) })] : [t("Last commit"), at === "repo" ? t("Your folder") : t("This folder")]);

/** One file: read, edit, preview, compare with its base, rename, Trash. `note`: one of the project's notes, saved through its own command.
 * `changed`: it differs from its base, so it opens side by side. `foot`: more for the footer (beside the count of changed lines). */
export function Viewer({ slug, at, rel, line, note, changed, foot, onError, onMoved, onClose, onDraft, onSelect }: {
  slug: string; at: string; rel: string; line?: number; note?: boolean; changed?: boolean; foot?: ReactNode; onError: (m: string) => void;
  /** It was renamed (new path) or put in the Trash (null). */
  onMoved?: (to: string | null) => void; onClose?: () => void; onDraft?: () => void;
  /** The open file's selection changed (lines and characters from 0), or null when it is just open: editor link. */
  onSelect?: (sel: [number, number, number, number] | null, text: string) => void;
}) {
  const key = `${slug}\n${at}\n${rel}`;
  const [file, setFile] = useState<Opened | null>(null);
  const [missing, setMissing] = useState("");
  const [tab, setTab] = useState<Tab>(changed && !line && at !== "notes" ? "diff" : "text");
  const [draft, setDraftState] = useState(drafts.get(key) ?? null);
  const setDraft = (d: { base: string; text: string } | null) => { if (d) drafts.set(key, d); else drafts.delete(key); setDraftState(d); onDraft?.(); };
  const [wrap, setWrapState] = useState(loadWrap);
  const setWrap = (w: boolean) => { setWrapState(w); try { localStorage.setItem("file-wrap", w ? "1" : "0"); } catch {} };
  const narrow = useNarrow();
  const [sideWanted, setSide] = useState(!!changed);
  const side = sideWanted && !narrow;
  const [diff, setDiff] = useState<{ against: string; patch: string } | null>(null);
  const [goto, setGoto] = useState(line);
  const [asking, setAsking] = useState<"line" | "rename" | null>(null);
  const [value, setValue] = useState("");
  const [stale, setStale] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = base(rel), ext = extOf(name), dir = rel.slice(0, rel.length - name.length);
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

  const text = draft?.text ?? (file?.kind === "text" ? file.data : "");
  const isText = file?.kind === "text";
  // Only text is compared: a picture a session changed opens as the picture.
  useEffect(() => { if (tab === "diff" && isText) { setDiff(null); proj.diff(slug, at, rel).then(setDiff).catch((e) => { setTab("text"); onError(failed(t("compare the file"), e)); }); } }, [tab, key, file?.at_ms, isText]);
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
    try { const to = beside(rel, value.trim()); await proj.rename(slug, at, rel, to); drafts.delete(key); setAsking(null); onMoved?.(to); }
    catch (e) { onError(failed(`rename ${name}`, e)); }
  }
  const trash = () => proj.trash(slug, at, rel).then(() => { drafts.delete(key); onMoved?.(null); }, (e) => onError(failed(t("move {name} to the Trash", { name: name }), e)));
  const ask = (a: "line" | "rename") => { setValue(a === "rename" ? name : ""); setAsking(asking === a ? null : a); };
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

  // Text, Preview (or Tree), then the comparison side by side or inline (only inline when the window is narrow).
  type View = [key: string, label: string, on: boolean, go: () => void];
  const compare = (s: boolean) => () => { setTab("diff"); setSide(s); };
  const views: View[] = [
    ["text", t("Text"), tab === "text", () => setTab("text")],
    ...(canPreview ? [["preview", ext === "json" ? t("Tree") : t("Preview"), tab === "preview", () => setTab("preview")] as View] : []),
    ...(!canDiff ? [] : narrow ? [["inline", t("Changes"), tab === "diff", compare(false)] as View]
      : [["side", t("Side by side"), tab === "diff" && side, compare(true)], ["inline", t("Inline"), tab === "diff" && !side, compare(false)]] as View[]),
  ];
  const lines = tab === "diff" && diff ? changedLines(diff.patch) : 0;

  return (
    <section className="pj-viewer" aria-label={t("File {rel}", { rel: rel })} onKeyDown={(e) => { if (e.metaKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "f" && isText) { e.preventDefault(); e.stopPropagation(); openFind(); } }}>
      <div className="pj-vhead">
        <span className="fi-path" title={rel}>{dir && <span className="fi-dir">{dir}</span>}<span className="fi-name">{name}</span>{draft && <span title={t("Not saved")}> •</span>}{file && <span className="fi-size"> · {fileSize(file.size)}</span>}</span>
        {isText && views.length > 1 && <div className="seg sx-seg" role="tablist" aria-label={t("View")}>
          {views.map(([k, l, on, go]) => <button key={k} role="tab" aria-selected={on} onClick={go}>{l}</button>)}
        </div>}
        <span className="fi-acts">
          {draft ? <>
            <button className="btn btn--ghost btn--sm" onClick={() => { setDraft(null); setConflict(false); setStale(false); load(); }}>{t("Discard")}</button>
            <button className="btn btn--primary btn--sm" disabled={busy || (draft.text === draft.base && !stale)} onClick={() => save()}>{t("Save")}{" "}<kbd style={{ border: 0, color: "inherit" }}>{t("⌘S")}</kbd></button>
          </> : file?.editable && <button className="btn btn--secondary btn--sm" onClick={() => { setTab("text"); setDraft({ base: file.data, text: file.data }); }}>{t("Edit")}</button>}
          {isText && <button className="btn btn--ghost btn--sm" aria-expanded={!!find} title={t("Find in this file · ⌘F")} onClick={() => (find ? closeFind() : openFind())}>{t("Find")}</button>}
          {isText && <button className="btn btn--ghost btn--sm" aria-expanded={asking === "line"} onClick={() => ask("line")}>{t("Go to line")}</button>}
          {isText && tab === "text" && <button className="btn btn--ghost btn--sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{wrap ? t("Wrap on") : t("Wrap off")}</button>}
          {isText && <button className="btn btn--ghost btn--sm" onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => onError(t("Could not copy the file.")))}>{copied ? t("Copied") : t("Copy")}</button>}
          <RowMenu name={name} items={[
            ...(onMoved && !note ? [{ label: t("Rename"), run: () => ask("rename") },
              { label: t("Trash"), run: trash, confirm: { ask: t("Move {name} to the Trash? You can put it back from there.", { name: name }), yes: t("Move to Trash") } }] : []),
            { label: t("Show in Finder"), run: () => { proj.finder(slug, at, rel).catch((e) => onError(String(e))); } },
          ]} />
          {onClose && <button className="btn--icon pj-more" aria-label={t("Close file")} onClick={onClose}>{icons.close}</button>}
        </span>
      </div>
      {asking && (
        <form className="pj-ask" onSubmit={(e) => { e.preventDefault(); answer(); }} onKeyDown={(e) => { if (e.key === "Escape") setAsking(null); }}>
          <input className="input in-grow" autoFocus style={{ minHeight: 32 }} aria-label={asking === "line" ? t("Line number") : t("New name")} placeholder={asking === "line" ? t("Line number") : t("New name")} inputMode={asking === "line" ? "numeric" : undefined} value={value} onChange={(e) => setValue(e.target.value)} />
          <button className="btn btn--secondary btn--sm" disabled={asking === "line" ? !(Number(value) > 0) : !value.trim() || value.trim() === name}>{asking === "line" ? t("Go") : t("Rename")}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAsking(null)}>{t("Cancel")}</button>
        </form>
      )}
      {find && (
        <form role="search" aria-label={t("Find in {name}", { name: name })} className="pj-find" onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
            else if (e.key === "Enter" || (e.metaKey && e.key.toLowerCase() === "g")) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          }}>
          <input ref={findBox} className="input" aria-label={t("Text to find")} placeholder={t("Find in this file")} value={find.q} onChange={(e) => setFind({ q: e.target.value, at: 1 })} />
          <span className="small tf-count" role="status" aria-live="polite">{!find.q ? "" : hits.length ? `${Math.min(find.at, hits.length)} of ${hits.length}${hits.length >= 5000 ? "+" : ""}` : t("No match")}</span>
          <button type="button" className="btn--icon fi-up" aria-label={t("Previous match")} title={t("Previous · ⇧↵")} disabled={!hits.length} onClick={() => step(-1)}>{icons.down}</button>
          <button type="button" className="btn--icon" aria-label={t("Next match")} title={t("Next · ↵")} disabled={!hits.length} onClick={() => step(1)}>{icons.down}</button>
          <button type="button" className="btn--icon" aria-label={t("Close find")} title={draft ? t("Close and select the match · esc") : t("Close · esc")} onClick={closeFind}>{icons.close}</button>
        </form>
      )}
      {(stale || conflict) && draft && (
        <div className="banner banner--warn row" role="alert" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="in-grow">{t("{name} changed on disk since you started editing. Your edit is not saved yet.", { name: name })}</span>
          <button className="btn btn--ghost btn--sm" onClick={() => { setDraft(null); load(); }}>{t("Reload, drop my edit")}</button>
          <button className="btn btn--ghost btn--sm" onClick={() => save(true)}>{t("Replace it with mine")}</button>
        </div>
      )}
      {missing ? <div className="empty"><p>{missing}</p><button className="btn btn--secondary btn--sm" onClick={load}>{t("Try again")}</button></div>
        : !file ? <p className="small" style={{ padding: 16 }}>{t("Loading…")}</p>
        : <div className="pj-vbody" onMouseUp={selected} onKeyUp={selected}>
          {file.note && <p className="small" style={{ padding: "8px 16px" }}>{file.note}</p>}
          {file.kind === "image" ? <div className="pj-pad"><img src={`data:${file.mime};base64,${file.data}`} alt={name} style={{ maxWidth: "100%" }} /></div>
            : file.kind === "pdf" ? <Pdf data={file.data} name={name} />
            : !isText ? null
            : tab === "diff" ? (diff ? <DiffView patch={diff.patch} side={side} heads={sidesOf(at)} /> : <p className="small" style={{ padding: 16 }}>{t("Comparing…")}</p>)
            : tab === "preview" && canPreview ? (
              ext === "json" ? (json ? <div className="pj-pad"><p role="alert" style={{ color: "var(--danger)" }}>{t("Line {line}, column {col}: {message}", { line: json.line, col: json.col, message: json.message })}</p><button className="btn btn--secondary btn--sm" style={{ marginTop: 8 }} onClick={() => { setTab("text"); setGoto(json.line); }}>{t("Show line {line}", { line: json.line })}</button></div> : <div className="pj-pad mono" style={{ fontSize: 13 }}><JsonTree value={JSON.parse(text)} /></div>)
              : ext.startsWith("htm") ? <HtmlPreview text={text} name={name} /> : <div className="pj-pad"><Markdown text={text} /></div>)
            : draft ? <CodeEdit text={draft.text} name={name} wrap={wrap} line={goto} mark={find ? markLine : undefined} sel={sel} onChange={(t) => setDraft({ ...draft, text: t })} onSave={() => save()} />
            : <CodeView text={text} name={name} wrap={wrap} line={goto} />}
        </div>}
      {((tab === "diff" && diff && isText) || foot) && <div className="pj-vfoot">
        {tab === "diff" && diff && isText && <>
          {lines > 0 && <b className="fi-lines">{lines === 1 ? t("1 line changed") : t("{n} lines changed", { n: lines })}</b>}
          <span className="small">{t("Compared with")}{" "}{diff.against}.{draft && t(" Your unsaved edit is not in this.")}</span>
        </>}
        {foot}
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
