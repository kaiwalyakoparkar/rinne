import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { failed } from "../../api";
import { byStatus, since, Status, STATUS } from "../../status";
import { describe, Pending } from "../Inbox";
import { Avatar } from "./face";
import { TableList } from "./Tables";
import { ImportBot } from "./Transfer";
import { DefaultsDialog } from "./Defaults";
import { TableRef } from "./table";
import { BotInfo, botStatus, Channel, pref } from "./types";

type Filter = "all" | "unread" | "working";
const SORTS: [string, string][] = [["smart", "Needs you first"], ["recent", "Newest reply first"], ["name", "Name"]];

/** Confirms before something goes away: says what goes. */
export function Confirm({ title, body, action, onYes, onNo }: { title: string; body: React.ReactNode; action: string; onYes: () => void; onNo: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} role="dialog" aria-label={title} className="card card--pad bt-dialog" onCancel={(e) => { e.preventDefault(); onNo(); }} onClose={onNo}>
      <h2>{title}</h2><div className="small stack">{body}</div>
      <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost btn--sm" autoFocus onClick={onNo}>Cancel</button><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={onYes}>{action}</button></div>
    </dialog>
  );
}

/** A small popover menu: Escape or a click elsewhere closes it, arrow keys move. */
export function Menu({ label, icon, children }: { label: string; icon: React.ReactNode; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", f);
    box.current?.querySelector<HTMLElement>("[role=menu] button, [role=menu] select")?.focus();
    return () => document.removeEventListener("mousedown", f);
  }, [open]);
  const close = () => { setOpen(false); box.current?.querySelector<HTMLElement>("button")?.focus(); };
  return (
    <span ref={box} className="bt-menu" onKeyDown={(e) => {
      if (!open) return;
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const el = [...box.current!.querySelectorAll<HTMLElement>("[role=menu] button, [role=menu] select")];
        const i = el.indexOf(document.activeElement as HTMLElement);
        if (document.activeElement?.tagName !== "SELECT") { e.preventDefault(); el[(i + (e.key === "ArrowDown" ? 1 : el.length - 1)) % el.length]?.focus(); }
      }
    }}>
      <button type="button" className="btn--icon" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{icon}</button>
      {open && <div role="menu" aria-label={label} className="card bt-pop">{children(close)}</div>}
    </span>
  );
}

export function Roster({ bots, folders, channels, sel, channel, waitingFor, onChannel, onTable, onRefresh, onDeleted, onError }: {
  bots: BotInfo[] | null; folders: string[]; channels: Channel[]; sel?: string; channel: string | null; waitingFor: (b: BotInfo) => Pending[];
  onChannel: (slug: string | null) => void; onTable: (t: TableRef) => void; onRefresh: () => void; onDeleted: (slug: string) => void; onError: (m: string) => void;
}) {
  const go = useNav();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState(pref("bots-sort") || "smart");
  const [hidden, setHidden] = useState(false);
  const [closed, setClosed] = useState<string[]>(() => pref("bots-closed").split("\n").filter(Boolean));
  const [editing, setEditing] = useState<{ old: string; name: string } | null>(null);
  const [del, setDel] = useState<BotInfo | null>(null);
  const [importing, setImporting] = useState(false);
  const [defaults, setDefaults] = useState(false);
  const all = bots ?? [];
  const st = (b: BotInfo): Status => botStatus(b, waitingFor(b).length > 0);
  const call = (cmd: string, args: object, what: string) => invoke(cmd, args as Record<string, unknown>).then(() => onRefresh(), (e) => onError(failed(what, e)));
  const patch = (b: BotInfo, p: object) => call("bot_roster_set", { slug: b.slug, patch: p }, `change ${b.name}`);
  const words = q.trim().toLowerCase();
  const match = (b: BotInfo) => !words || [b.name, b.role, b.job, b.last].some((t) => t?.toLowerCase().includes(words));
  const shown = all.filter((b) => (hidden || words ? true : !b.hidden) && match(b) && (filter === "all" || (filter === "unread" ? b.unread : st(b) === "working")));
  const cmp = sort === "name" ? (a: BotInfo, b: BotInfo) => a.name.localeCompare(b.name) : sort === "recent" ? (a: BotInfo, b: BotInfo) => (b.last_at ?? "").localeCompare(a.last_at ?? "") : byStatus(st);
  const order = (l: BotInfo[]) => [...l].sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
  const pinned = order(shown.filter((b) => b.pinned));
  const rest = shown.filter((b) => !b.pinned);
  const groups: [string, string, BotInfo[]][] = [
    ...(pinned.length ? [["\u0001", "Pinned", pinned] as [string, string, BotInfo[]]] : []),
    ...folders.map((f) => [f, f, order(rest.filter((b) => b.folder === f))] as [string, string, BotInfo[]]),
    ["", folders.length || pinned.length ? "Other bots" : "", order(rest.filter((b) => !b.folder || !folders.includes(b.folder)))],
  ];
  const fold = (k: string) => { const c = closed.includes(k) ? closed.filter((x) => x !== k) : [...closed, k]; setClosed(c); pref("bots-closed", c.join("\n")); };
  const saveFolder = () => { const ed = editing; setEditing(null); if (ed && ed.name.trim() && ed.name.trim() !== ed.old) call("bot_folder", { old: ed.old, new: ed.name.trim() }, ed.old ? "rename the folder" : "make the folder"); };
  const folderInput = (key: string) => <input key={key} className="input sx-search" autoFocus aria-label="Folder name" placeholder="Folder name" maxLength={40} value={editing!.name} onChange={(e) => setEditing({ ...editing!, name: e.target.value })} onBlur={saveFolder} onKeyDown={(e) => { if (e.key === "Enter") saveFolder(); if (e.key === "Escape") setEditing(null); }} />;
  const unread = all.filter((b) => b.unread && !b.hidden).length, working = all.filter((b) => st(b) === "working").length;

  const row = (b: BotInfo) => {
    const s = st(b);
    const needs = waitingFor(b)[0];
    const line = s === "needs" ? (needs ? describe(needs).title : b.asking ? "Asks you something" : b.folder_ask ? "Asks to add a folder" : "Asks to trust its folder") : b.last || b.role || b.job;
    return (
      <div key={b.slug} className="bt-row" aria-current={!channel && b.slug === sel ? "true" : undefined} data-unread={b.unread || undefined}>
        <button className="bt-rowbtn" onClick={() => { onChannel(null); go({ page: "bots", bot: b.slug }); }}>
          <Avatar b={b} />
          <span className="sx-text">
            <span className="row" style={{ gap: 6 }}><b className="sx-trunc" style={{ fontWeight: b.unread ? 700 : 600 }}>{b.name}</b>
              {b.muted && <span className="small" title="Muted: no notices">muted</span>}{b.hidden && <span className="small">hidden</span>}
              <span className="sx-meta" style={{ marginLeft: "auto", color: s === "needs" ? "var(--warn)" : undefined }}>{s === "idle" || s === "new" || s === "stopped" ? (b.last_at ? since(+new Date(b.last_at)) : "") : STATUS[s].label}</span></span>
            <span className="row" style={{ gap: 6 }}><span className="small sx-trunc" style={{ flex: 1, color: s === "needs" ? "var(--warn)" : undefined }}>{line}</span>
              {b.queued > 0 && <span className="chip chip--neutral" title={`${b.queued} waiting to be sent`}>{b.queued}</span>}
              {b.unread && <span className="dot" role="img" aria-label="Unread" style={{ background: "var(--accent)" }} />}</span>
          </span>
        </button>
        <Menu label={`${b.name}: more`} icon={icons.more}>{(close) => {
          const item = (label: string, run: () => void, danger = false) => <button role="menuitem" className="btn btn--ghost btn--sm" style={danger ? { color: "var(--danger)" } : undefined} onClick={() => { close(); run(); }}>{label}</button>;
          return <>
            {item(b.pinned ? "Unpin" : "Pin", () => call("bot_save", { bot: { ...b, pinned: !b.pinned }, memory: null, create: false }, "pin the bot"))}
            {item(b.unread ? "Mark as read" : "Mark as unread", () => patch(b, b.unread ? { unread: false, seen: b.last_at } : { unread: true }))}
            {item(b.muted ? "Unmute" : "Mute", () => patch(b, { muted: !b.muted }))}
            <label className="small row" style={{ padding: "4px 12px", gap: 8 }}>Folder<select className="input bt-mini" value={folders.includes(b.folder) ? b.folder : ""} onChange={(e) => { close(); patch(b, { folder: e.target.value }); }}><option value="">None</option>{folders.map((f) => <option key={f}>{f}</option>)}</select></label>
            {item("Edit", () => { pref("bot-panel", "1"); go({ page: "bots", bot: b.slug }); window.dispatchEvent(new CustomEvent("bot-edit", { detail: b.slug })); })}
            {item("Duplicate", () => call("bot_duplicate", { slug: b.slug }, "duplicate the bot"))}
            {item(b.hidden ? "Show in list" : "Hide from list", () => patch(b, { hidden: !b.hidden }))}
            {item("Delete…", () => setDel(b), true)}
          </>;
        }}</Menu>
      </div>
    );
  };

  return (
    <aside className="bt-roster" aria-label="Bots">
      <div className="bt-rhead">
        <div className="row" style={{ gap: 8 }}><input className="input sx-search" type="search" placeholder="Search bots" aria-label="Search bots" value={q} onChange={(e) => setQ(e.target.value)} />
          <Menu label="New" icon={icons.plus}>{(close) => <>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => go({ page: "newbot" })}>Create a bot</button>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setImporting(true); }}>Import a bot…</button>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setDefaults(true); }}>Defaults for new bots…</button>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); onChannel(""); }}>Create a channel</button>
            <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setEditing({ old: "", name: "" }); }}>Create a folder</button>
          </>}</Menu>
          <Menu label="Sort and view" icon={icons.panel}>{(close) => <>
            {SORTS.map(([k, l]) => <button key={k} role="menuitemradio" aria-checked={sort === k} className="btn btn--ghost btn--sm" onClick={() => { setSort(k); pref("bots-sort", k); close(); }}>{sort === k ? "✓ " : ""}{l}</button>)}
            <button role="menuitemcheckbox" aria-checked={hidden} className="btn btn--ghost btn--sm" onClick={() => { setHidden(!hidden); close(); }}>{hidden ? "✓ " : ""}Show hidden bots</button>
          </>}</Menu></div>
        <div className="seg sx-seg" role="tablist" aria-label="Filter bots">
          {([["all", "All"], ["unread", `Unread${unread ? ` ${unread}` : ""}`], ["working", `Working${working ? ` ${working}` : ""}`]] as [Filter, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
        </div>
      </div>
      <div className="bt-rlist">
        {editing?.old === "" && folderInput("new")}
        {bots && !shown.length && <p className="small" style={{ padding: 12 }}>{words ? `No bot matches “${q.trim()}”.` : filter === "unread" ? "Nothing unread." : filter === "working" ? "No bot is working now." : all.length ? "Every bot is hidden. Use Sort and view to show them." : "No bots yet."}</p>}
        {groups.filter(([k, , l]) => l.length || (k && k !== "\u0001" && filter === "all" && !words)).map(([k, title, l]) => (
          <section key={k}>
            {title && (editing && editing.old === k && k ? folderInput(k) : (
              <div className="bt-gh"><button className="eyebrow sx-fold" aria-expanded={!closed.includes(k)} onClick={() => fold(k)}>{closed.includes(k) ? "▸" : "▾"} {title} <span style={{ fontWeight: 400 }}>{l.length}</span></button>
                {k && k !== "\u0001" && <Menu label={`Folder ${title}: more`} icon={icons.more}>{(close) => <>
                  <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); setEditing({ old: k, name: k }); }}>Rename</button>
                  <button role="menuitem" className="btn btn--ghost btn--sm" onClick={() => { close(); call("bot_folder", { old: k, new: "" }, "remove the folder"); }}>Remove folder (bots stay)</button>
                </>}</Menu>}</div>))}
            {!closed.includes(k) && (l.length ? l.map(row) : <p className="small" style={{ padding: "4px 12px" }}>Empty. Move a bot here from its menu.</p>)}
          </section>
        ))}
        {(channels.length > 0 || all.length > 1) && <section>
          <div className="bt-gh"><button className="eyebrow sx-fold" aria-expanded={!closed.includes("\u0002")} onClick={() => fold("\u0002")}>{closed.includes("\u0002") ? "▸" : "▾"} Channels</button></div>
          {!closed.includes("\u0002") && <>
            {channels.filter((c) => !words || c.name.toLowerCase().includes(words)).map((c) => <div key={c.slug} className="bt-row" aria-current={channel === c.slug ? "true" : undefined}><button className="bt-rowbtn" onClick={() => onChannel(c.slug)}><span className="bt-hash" aria-hidden="true">#</span><span className="sx-text"><b className="sx-trunc">{c.name}</b><span className="small sx-trunc">{c.bots.map((s) => all.find((b) => b.slug === s)?.name ?? s).join(", ")}</span></span></button></div>)}
            <button className="btn btn--ghost btn--sm" onClick={() => onChannel("")}>{icons.plus} New channel</button>
          </>}
        </section>}
        <section>
          <div className="bt-gh"><button className="eyebrow sx-fold" aria-expanded={!closed.includes("\u0003")} onClick={() => fold("\u0003")}>{closed.includes("\u0003") ? "▸" : "▾"} Shared tables</button></div>
          {!closed.includes("\u0003") && <div style={{ padding: "0 4px" }}><TableList bot="" onOpen={onTable} onError={onError} /></div>}
        </section>
      </div>
      {defaults && <DefaultsDialog onClose={() => setDefaults(false)} onError={onError} />}
      {importing && <ImportBot onClose={() => setImporting(false)} onDone={onRefresh} onError={onError} />}
      {del && <Confirm title={`Delete ${del.name}?`} action={`Delete ${del.name}`} onNo={() => setDel(null)} onYes={() => { const b = del; setDel(null); invoke("bot_delete", { slug: b.slug }).then(() => onDeleted(b.slug), (e) => onError(failed("delete the bot", e))); }} body={<>
        <span>Goes to the Trash: its settings, memories and attachments.</span>
        <span>Gone for good: its own copy of the repo, with any work that was not merged.</span>
        <span>Stays: your repo, work already merged, and Claude Code’s own record of its chats.</span></>} />}
    </aside>
  );
}
