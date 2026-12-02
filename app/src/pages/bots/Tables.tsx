import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { icons } from "../../shell/Shell";
import { failed } from "../../api";
import { Confirm, Menu } from "./Roster";
import { BotInfo } from "./types";
import { Column, EMPTY_VIEW, KINDS, lanes, Row, shown, Table, TableRef, TableSummary, View } from "./table";
import { t, t as tr } from "../../i18n";

/** A table's list in one place (a bot's own, or shared), with New / Contacts / Import. */
export function TableList({ bot, onOpen, onError }: { bot: string; onOpen: (r: TableRef) => void; onError: (m: string) => void }) {
  const [list, setList] = useState<TableSummary[] | null>(null);
  const [name, setName] = useState<string | null>(null);
  const load = () => invoke<TableSummary[]>("table_list", { bot }).then(setList).catch((e) => onError(failed(t("list the tables"), e)));
  useEffect(() => { load(); }, [bot]);
  const open = (id: string | null | undefined) => { load(); if (id) onOpen({ bot, id }); };
  const create = () => { const n = (name ?? "").trim(); if (!n) return; setName(null); invoke<string>("table_create", { bot, name: n, columns: [] }).then(open, (e) => onError(failed(t("make the table"), e))); };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {list && !list.length && <span className="small">{t("No tables yet.")}{" "}{bot ? t("This bot can read and change its tables with Rinne’s table tools; changes wait for your OK.") : t("Every bot can read shared tables; changes wait for your OK.")}</span>}
      {list?.map((t) => <button key={t.id} className="bt-mem tb-item" onClick={() => onOpen({ bot, id: t.id })}><span className="sx-trunc" style={{ flex: 1, textAlign: "left" }}>{t.name}</span><span className="small">{t.rows} {" "}{tr("row")}{t.rows === 1 ? "" : "s"}{t.free.length ? tr(" · changes freely") : ""}</span></button>)}
      {name != null ? <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); create(); }}><input className="input sx-search" autoFocus aria-label={t("Table name")} placeholder={t("Table name")} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setName(null); }} /><button className="btn btn--primary btn--sm" disabled={!name.trim()}>{t("Make")}</button></form>
        : <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn btn--secondary btn--sm" onClick={() => setName("")}>{t("New table")}</button>
          <button className="btn btn--ghost btn--sm" title={t("People, Companies and an Activity log, with a status board")} onClick={() => invoke<string[]>("table_contacts", { bot }).then((ids) => open(ids[0]), (e) => onError(failed(t("add the contacts tables"), e)))}>{t("Add contacts")}</button>
          <button className="btn btn--ghost btn--sm" onClick={() => invoke<string | null>("table_import_csv", { bot }).then(open, (e) => onError(failed(t("import the file"), e)))}>{t("Import CSV…")}</button>
        </div>}
    </div>
  );
}

function Cell({ c, v, onSave, label }: { c: Column; v: string; onSave: (v: string) => void; label: string }) {
  const [edit, setEdit] = useState<string | null>(null);
  if (c.kind === "checkbox") return <input type="checkbox" aria-label={label} checked={v === "true"} onChange={(e) => onSave(e.target.checked ? "true" : "")} />;
  if (c.kind === "choice") return <select className="input tb-in" aria-label={label} value={v} onChange={(e) => onSave(e.target.value)}><option value="">—</option>{c.choices.map((x) => <option key={x}>{x}</option>)}{v && !c.choices.includes(v) && <option>{v}</option>}</select>;
  if (edit == null) {
    return <button className="tb-cell" aria-label={t("{label}: {x}. Edit", { label: label, x: v || "empty" })} onClick={() => setEdit(v)}>{c.kind === "link" && v ? <span className="tb-link">{v}</span> : v || <span className="tb-empty">—</span>}</button>;
  }
  const done = () => { const x = edit; setEdit(null); if (x !== v) onSave(x); };
  const type = c.kind === "number" ? "text" : c.kind === "date" ? "date" : c.kind === "link" ? "url" : "text";
  return c.kind === "text" && (edit.length > 60 || edit.includes("\n"))
    ? <textarea className="textarea tb-in" autoFocus aria-label={label} rows={3} value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Escape") setEdit(null); if (e.key === "Enter" && e.metaKey) done(); }} />
    : <input className="input tb-in" autoFocus type={type} inputMode={c.kind === "number" ? "decimal" : undefined} aria-label={label} value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Escape") setEdit(null); if (e.key === "Enter") done(); }} />;
}

/** Edit the columns: name, kind, choices, order. Saved against the table's version, so a bot's write meanwhile is not lost. */
function Columns({ t, onSave, onClose }: { t: Table; onSave: (cols: Column[]) => void; onClose: () => void }) {
  const [cols, setCols] = useState<Column[]>(t.columns);
  const up = (i: number, c: Partial<Column>) => setCols(cols.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const move = (i: number, d: number) => { const n = [...cols]; [n[i], n[i + d]] = [n[i + d], n[i]]; setCols(n); };
  const gone = t.columns.filter((c) => !cols.some((x) => x.id === c.id) && t.rows.some((r) => r.cells[c.id]));
  return (
    <dialog open className="card card--pad bt-dialog tb-cols" aria-label={tr("Columns")} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <h2>{tr("Columns")}</h2>
      <div className="stack" style={{ gap: 8, maxHeight: "55vh", overflow: "auto" }}>
        {cols.map((c, i) => (
          <div key={c.id || i} className="tb-colrow">
            <input className="input" aria-label={tr("Column {x} name", { x: i + 1 })} value={c.name} maxLength={60} onChange={(e) => up(i, { name: e.target.value })} />
            <select className="input" aria-label={tr("Column {x} kind", { x: i + 1 })} value={c.kind} onChange={(e) => up(i, { kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <button className="btn--icon" aria-label={tr("Move {x} up", { x: c.name || "column" })} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button className="btn--icon" aria-label={tr("Move {x} down", { x: c.name || "column" })} disabled={i === cols.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button className="btn--icon" aria-label={tr("Remove {x}", { x: c.name || "column" })} disabled={cols.length === 1} onClick={() => setCols(cols.filter((_, j) => j !== i))}>{icons.close}</button>
            {c.kind === "choice" && <input className="input tb-choices" aria-label={tr("Choices of {name}", { name: c.name })} placeholder={tr("Choices, separated by commas")} value={c.choices.join(", ")} onChange={(e) => up(i, { choices: e.target.value.split(",").map((x) => x.trimStart()) })} />}
          </div>
        ))}
      </div>
      <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} disabled={cols.length >= 40} onClick={() => setCols([...cols, { id: "", name: "", kind: "text", choices: [] }])}>{tr("Add a column")}</button>
      {gone.length > 0 && <span className="small" style={{ color: "var(--danger)" }}>{tr("Removing")}{" "}{gone.map((c) => c.name).join(", ")} {" "}{tr("also removes what is in")}{" "}{gone.length > 1 ? tr("those columns") : tr("that column")}.</span>}
      <span className="small">{tr("A cell that does not fit a new kind (text in a number column) stops the save and is named.")}</span>
      <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost btn--sm" onClick={onClose}>{tr("Cancel")}</button><button className="btn btn--primary btn--sm" onClick={() => onSave(cols.map((c) => ({ ...c, choices: c.choices.map((x) => x.trim()).filter(Boolean) })))}>{tr("Save columns")}</button></div>
    </dialog>
  );
}

/** H1 · One table: grid or board, sort, filter, saved views, rows with undo, CSV out, who may change it freely. */
export function TablePage({ at, bots, onClose, onError }: { at: TableRef; bots: BotInfo[]; onClose: () => void; onError: (m: string) => void }) {
  const [t, setT] = useState<Table | null>(null);
  const [v, setV] = useState<View>(EMPTY_VIEW);
  const [viewAt, setViewAt] = useState(-1);
  const [cols, setCols] = useState(false);
  const [undo, setUndo] = useState<Row | null>(null);
  const [sure, setSure] = useState(false);
  const [gone, setGone] = useState("");
  const [ask, setAsk] = useState<{ kind: "rename" | "view"; text: string } | null>(null);
  const busy = useRef(false);
  const args = { bot: at.bot, id: at.id };
  const load = () => { if (!busy.current) invoke<Table>("table_get", args).then((x) => { setT(x); setGone(""); }).catch((e) => setGone(String(e))); };
  // Bots write too: look again every few seconds.
  useEffect(() => { setT(null); setViewAt(-1); setV(EMPTY_VIEW); load(); const i = setInterval(load, 3000); return () => clearInterval(i); }, [at.bot, at.id]);
  useEffect(() => { if (t && viewAt < 0 && t.views[0]?.layout === "board" && v === EMPTY_VIEW) { setViewAt(0); setV(t.views[0]); } }, [t?.id]);
  const call = async (cmd: string, more: object, what: string) => {
    busy.current = true;
    try { setT(await invoke<Table>(cmd, { ...args, ...more })); return true; } catch (e) { onError(failed(what, e)); load(); return false; } finally { busy.current = false; }
  };
  const save = (n: Partial<Table>, what: string) => t && call("table_save", { table: { ...t, ...n } }, what);
  const put = (row: string, cells: Record<string, string>) => call("table_row", { row, cells }, tr("change the row"));
  const del = (r: Row) => call("table_row_delete", { row: r.id }, tr("delete the row")).then((ok) => ok && setUndo(r));
  if (gone) return <div className="main" style={{ flex: 1 }}><div className="card empty"><h2 style={{ color: "var(--ink)" }}>{tr("This table can’t be opened")}</h2><p>{gone}</p><button className="btn btn--secondary" onClick={onClose}>{tr("Back")}</button></div></div>;
  if (!t) return <div className="main" style={{ flex: 1 }}><p className="sub">{tr("Loading the table…")}</p></div>;

  const rows = shown(t, v);
  const visible = t.columns.filter((c) => !v.hidden.includes(c.id));
  const choiceCols = t.columns.filter((c) => c.kind === "choice");
  const board = v.layout === "board" && choiceCols.some((c) => c.id === v.group);
  const title = (r: Row) => r.cells[t.columns[0].id] || tr("Untitled");
  const owner = at.bot ? bots.find((b) => b.slug === at.bot) : null;
  const mayFree = at.bot ? (owner ? [owner] : []) : bots;
  const setView = (n: Partial<View>) => setV({ ...v, ...n });
  const saveView = (name: string) => {
    if (!name) return;
    const views = viewAt >= 0 ? t.views.map((x, i) => (i === viewAt ? { ...v, name } : x)) : [...t.views, { ...v, name }];
    save({ views }, tr("save the view"))?.then((ok) => { if (ok && viewAt < 0) setViewAt(views.length - 1); });
  };
  return (
    <div className="tb" aria-label={tr("Table {name}", { name: t.name })}>
      <header className="bt-head">
        <button className="btn--icon" aria-label={tr("Back")} onClick={onClose}>{icons.back}</button>
        <div className="sx-text" style={{ flex: 1 }}><b className="sx-trunc" style={{ fontSize: 16 }}>{t.name}</b><span className="small">{owner ? tr("{name}’s table", { name: owner.name }) : tr("Shared table")} · {t.rows.length} {" "}{tr("row")}{t.rows.length === 1 ? "" : "s"}</span></div>
        <button className="btn btn--primary btn--sm" disabled={t.rows.length >= 5000} onClick={() => put("", {})}>{tr("Add row")}</button>
        <button className="btn btn--secondary btn--sm" onClick={() => setCols(true)}>{tr("Columns…")}</button>
        <Menu label={tr("More")} icon={icons.more}>{(close) => <>
          <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setAsk({ kind: "rename", text: t.name }); }}>{tr("Rename")}</button>
          <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); invoke("table_export_csv", args).catch((e) => onError(failed(tr("export the table"), e))); }}>{tr("Export CSV…")}</button>
          <button role="menuitem" className="btn btn--ghost btn--sm" style={{ color: "var(--danger)" }} onClick={() => { close(); setSure(true); }}>{tr("Delete table…")}</button>
        </>}</Menu>
      </header>
      <div className="tb-bar row">
        <div className="seg sx-seg" role="tablist" aria-label={tr("Views")}>
          <button role="tab" aria-selected={viewAt < 0} onClick={() => { setViewAt(-1); setV(EMPTY_VIEW); }}>{tr("All rows")}</button>
          {t.views.map((x, i) => <button key={i} role="tab" aria-selected={viewAt === i} onClick={() => { setViewAt(i); setV(x); }}>{x.name}</button>)}
        </div>
        <input className="input sx-search" type="search" aria-label={tr("Filter rows")} placeholder={tr("Filter")} value={v.filter} onChange={(e) => setView({ filter: e.target.value })} style={{ maxWidth: 200 }} />
        <select className="input bt-mini" aria-label={tr("Sort by")} style={{ flex: "none", width: "auto" }} value={v.sort} onChange={(e) => setView({ sort: e.target.value })}><option value="">{tr("No sort")}</option>{t.columns.map((c) => <option key={c.id} value={c.id}>{tr("Sort: {name}", { name: c.name })}</option>)}</select>
        {v.sort && <button className="btn btn--ghost btn--sm" aria-label={v.desc ? tr("Descending; switch to ascending") : tr("Ascending; switch to descending")} onClick={() => setView({ desc: !v.desc })}>{v.desc ? "↓" : "↑"}</button>}
        {choiceCols.length > 0 && <select className="input bt-mini" aria-label={tr("Layout")} style={{ flex: "none", width: "auto" }} value={board ? v.group : ""} onChange={(e) => setView(e.target.value ? { layout: "board", group: e.target.value } : { layout: "grid" })}><option value="">{tr("Grid")}</option>{choiceCols.map((c) => <option key={c.id} value={c.id}>{tr("Board by {name}", { name: c.name })}</option>)}</select>}
        <Menu label={tr("Show columns")} icon={icons.panel}>{() => <>{t.columns.map((c) => <label key={c.id} className="row small" style={{ padding: "4px 12px", gap: 8 }}><input type="checkbox" checked={!v.hidden.includes(c.id)} onChange={(e) => setView({ hidden: e.target.checked ? v.hidden.filter((x) => x !== c.id) : [...v.hidden, c.id] })} />{c.name}</label>)}</>}</Menu>
        <button className="btn btn--ghost btn--sm" onClick={() => (viewAt >= 0 ? saveView(t.views[viewAt].name) : setAsk({ kind: "view", text: "" }))}>{viewAt >= 0 ? tr("Save view") : tr("Save as view…")}</button>
        {viewAt >= 0 && <button className="btn btn--ghost btn--sm" onClick={() => save({ views: t.views.filter((_, i) => i !== viewAt) }, tr("remove the view"))?.then((ok) => { if (ok) { setViewAt(-1); setV(EMPTY_VIEW); } })}>{tr("Remove view")}</button>}
      </div>
      {ask && <form className="tb-bar row" onSubmit={(e) => { e.preventDefault(); const n = ask.text.trim(); if (!n) return; setAsk(null); if (ask.kind === "rename") save({ name: n }, tr("rename the table")); else saveView(n); }}>
        <input className="input sx-search" autoFocus style={{ maxWidth: 280 }} aria-label={ask.kind === "rename" ? tr("Table name") : tr("View name")} placeholder={ask.kind === "rename" ? tr("Table name") : tr("Name this view")} maxLength={60} value={ask.text} onChange={(e) => setAsk({ ...ask, text: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") setAsk(null); }} />
        <button className="btn btn--primary btn--sm" disabled={!ask.text.trim()}>{ask.kind === "rename" ? tr("Rename") : tr("Save view")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setAsk(null)}>{tr("Cancel")}</button>
      </form>}
      <div className="tb-body">
        {!t.rows.length && <div className="empty"><h2 style={{ color: "var(--ink)" }}>{tr("No rows yet")}</h2><p>{tr("Press Add row, import a CSV, or ask")}{" "}{owner ? owner.name : tr("a bot")} {" "}{tr("to fill it in. A bot’s changes wait in the Inbox unless you let it change this table freely below.")}</p></div>}
        {t.rows.length > 0 && !rows.length && <p className="small" style={{ padding: 16 }}>{tr("No row has “{trim}”. Clear the filter to see all {length}.", { trim: v.filter.trim(), length: t.rows.length })}</p>}
        {board ? (
          <div className="tb-board">{lanes(t, v, rows).map(([lane, rs]) => {
            const g = t.columns.find((c) => c.id === v.group)!;
            return (
              <section key={lane} className="tb-lane" aria-label={lane || tr("No value")}><h3 className="eyebrow">{lane || tr("No value")} <span style={{ fontWeight: 400 }}>{rs.length}</span></h3>
                {rs.map((r) => <article key={r.id} className="card tb-card"><b className="sx-trunc">{title(r)}</b>
                  {visible.slice(1).filter((c) => c.id !== g.id && r.cells[c.id]).slice(0, 3).map((c) => <span key={c.id} className="small sx-trunc">{c.name}: {r.cells[c.id]}</span>)}
                  <select className="input bt-mini" aria-label={tr("Move {title} to", { title: title(r) })} value={r.cells[g.id] ?? ""} onChange={(e) => put(r.id, { [g.id]: e.target.value })}><option value="">{tr("No value")}</option>{g.choices.map((x) => <option key={x}>{x}</option>)}</select>
                </article>)}
              </section>
            );
          })}</div>
        ) : rows.length > 0 && (
          <table className="tb-grid">
            <thead><tr>{visible.map((c) => <th key={c.id} scope="col" aria-sort={v.sort === c.id ? (v.desc ? "descending" : "ascending") : undefined}><button className="tb-th" onClick={() => setView(v.sort === c.id ? { desc: !v.desc } : { sort: c.id, desc: false })}>{c.name}{v.sort === c.id ? (v.desc ? " ↓" : " ↑") : ""}</button></th>)}<th aria-label={tr("Row actions")} /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>{visible.map((c) => <td key={c.id}><Cell c={c} v={r.cells[c.id] ?? ""} label={`${c.name} of ${title(r)}`} onSave={(x) => put(r.id, { [c.id]: x })} /></td>)}
                <td><button className="btn--icon" aria-label={tr("Delete row {title}", { title: title(r) })} title={tr("Delete row")} onClick={() => del(r)}>{icons.close}</button></td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <footer className="tb-foot row">
        {mayFree.length > 0 && <fieldset className="row tb-free"><legend className="small">{tr("Change without asking")}</legend>
          {mayFree.map((b) => <label key={b.slug} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={t.free.includes(b.slug)} onChange={(e) => save({ free: e.target.checked ? [...t.free, b.slug] : t.free.filter((x) => x !== b.slug) }, tr("change who may edit"))} />{b.name}</label>)}
          <span className="small">{tr("Off: each change by a bot is an Inbox card.")}</span></fieldset>}
        {undo && <div className="row tb-undo" role="status"><span className="small">{tr("Row “{title}” deleted.", { title: title(undo) })}</span><button className="btn btn--secondary btn--sm" onClick={() => { const r = undo; setUndo(null); put(r.id, r.cells); }}>{tr("Undo")}</button><button className="btn--icon" aria-label={tr("Dismiss")} onClick={() => setUndo(null)}>{icons.close}</button></div>}
      </footer>
      {cols && <Columns t={t} onClose={() => setCols(false)} onSave={(c) => save({ columns: c }, tr("save the columns"))?.then((ok) => ok && setCols(false))} />}
      {sure && <Confirm title={tr("Delete {name}?", { name: t.name })} action={tr("Move to Trash")} onNo={() => setSure(false)} onYes={() => { setSure(false); invoke("table_delete", args).then(onClose, (e) => onError(failed(tr("delete the table"), e))); }} body={<span>{tr("The table and its")}{" "}{t.rows.length} {" "}{tr("row")}{t.rows.length === 1 ? "" : "s"} {" "}{tr("go to the Trash. Finder can put the file back.")}</span>} />}
    </div>
  );
}
