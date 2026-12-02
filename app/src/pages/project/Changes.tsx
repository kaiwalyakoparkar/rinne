import { ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import type { WsInfo } from "../Sessions";
import { DiffView } from "./Code";

export const FILE_TOOLS = ["Edit", "MultiEdit", "Write"];

/** An Edit, MultiEdit or Write call waiting for approval, as a diff of the file now against what it would become
 * (src-tauri project.rs change_diff, which checks the path). Falls back to `plain` when it cannot be shown. */
export function CallDiff({ session, tool, input, plain }: { session: string; tool: string; input: Record<string, unknown>; plain: ReactNode }) {
  const [c, setC] = useState<{ at: string; rel: string; patch: string; new_file: boolean } | string | null>(null);
  const [side, setSide] = useState(false);
  useEffect(() => { setC(null); invoke<{ at: string; rel: string; patch: string; new_file: boolean }>("change_diff", { term: session, tool, input }).then(setC, (e) => setC(String(e))); }, [session, tool, JSON.stringify(input)]);
  if (c == null) return <p className="small">Comparing with the file…</p>;
  if (typeof c === "string") return <><p className="small">No diff to show: {c}</p>{plain}</>;
  return (
    <div className="stack" style={{ gap: 6, minWidth: 0 }}>
      <div className="row small" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="mono in-trunc in-grow" title={c.rel}>{c.new_file ? "New file " : ""}{c.rel} · {c.at === "repo" ? "repo" : c.at.startsWith("session:") ? "its own copy" : c.at === "notes" ? "project notes" : "attached folder"}</span>
        <div className="seg sx-seg" role="tablist" aria-label="Show changes">{([false, true] as const).map((s) => <button key={String(s)} role="tab" aria-selected={side === s} onClick={() => setSide(s)}>{s ? "Side by side" : "Inline"}</button>)}</div>
      </div>
      <div style={{ maxHeight: 320, overflow: "auto", display: "flex", border: "1px solid var(--line)", borderRadius: 8 }}><DiffView patch={c.patch} side={side} /></div>
    </div>
  );
}

/** Files two sessions changed, with a message to both; then every file the active sessions changed. */
export function ProjectChanges({ ws, onError, onOpenFile }: { ws: WsInfo; onError: (m: string) => void; onOpenFile?: (at: string, rel: string) => void }) {
  const [sent, setSent] = useState<string[]>([]);
  async function coordinate(f: string, ss: string[]) {
    try {
      for (const s of ss) await invoke("session_message", { slug: ws.slug, to: s, text: `${ss.filter((x) => x !== s).join(" and ")} also changed ${f}. Agree with them (message_session) who edits it, before you change it further.` });
      setSent((x) => [...x, f]);
    } catch (e) { onError(failed("send the message", e)); }
  }
  const rows = ws.sessions.filter((s) => s.status === "active").flatMap((s) => s.changes.map((f) => [f, s.name] as const)).sort();
  return <>
    {Object.entries(ws.overlaps).map(([f, ss]) => (
      <div key={f} role="alert" className="card card--pad card--attn" style={{ gap: 8, padding: 16 }}>
        <b><span className="mono" style={{ color: "var(--ink)", fontSize: 13 }}>{f}</span> is changed by {ss.join(" and ")}.</b>
        <span className="small">Whoever merges second is replayed on {ws.base} first, and may hit a conflict.</span>
        {sent.includes(f) ? <span className="small" role="status" style={{ color: "var(--ok)" }}>Sent to both sessions.</span>
          : <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => coordinate(f, ss)}>Ask them to coordinate</button>}
      </div>
    ))}
    <section className="card card--list">
      <div className="li" style={{ flexWrap: "wrap" }}><h2>Changed files</h2><span className="small">From each own copy, compared with {ws.base}</span></div>
      {rows.map(([f, n]) => (
        <div key={f + n} className="li" style={{ minHeight: 44 }}>
          <button className="in-link mono in-grow" style={{ color: "var(--ink)", fontSize: 13 }} onClick={() => onOpenFile?.(`session:${n}`, f)}>{f}</button>
          <span className={`chip ${ws.overlaps[f] ? "chip--warn" : "chip--neutral"}`}>{ws.overlaps[f] ? `${ws.overlaps[f].length} sessions` : "taken"}</span><span className="small">Changed by {n}</span></div>
      ))}
      {rows.length === 0 && <div className="li small">No session has changed a file yet.</div>}
    </section>
  </>;
}
