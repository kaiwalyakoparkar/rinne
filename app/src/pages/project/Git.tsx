import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { count, failed } from "../../api";
import { since, StatusChip } from "../../status";
import type { SessInfo } from "../Sessions";
import { ProjectChanges } from "./Changes";
import { proj, RepoInfo, TabProps } from "./client";

/** Session branches with the existing merge, update, discard and pull request actions; then the state of each repo, read-only. */
export function ProjectGit({ ws, onError, onOpenFile, waiting, discard, onDiscarded, onChanged, onSaveWorkflow }: TabProps & { onOpenFile?: (at: string, rel: string) => void; /** Ask about discarding this one. */ discard?: string | null; onDiscarded?: (s: SessInfo) => void; onChanged?: () => void; onSaveWorkflow?: (session: string) => void }) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [sure, setSure] = useState<{ what: "merge" | "discard"; name: string } | null>(discard ? { what: "discard", name: discard } : null);
  useEffect(() => { if (discard) setSure({ what: "discard", name: discard }); }, [discard]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const slug = ws.slug;
  const load = () => proj.git(slug, true).then(setRepos).catch((e) => { setRepos([]); onError(failed("read git", e)); });
  useEffect(() => { setRepos(null); load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [slug]);
  async function act(what: string, cmd: string, s: SessInfo) {
    setSure(null); setBusy(true); setNote("");
    try { const r = await invoke<string | null>(cmd, { slug, name: s.name }); setNote(cmd === "session_pr" ? `Pull request: ${r}` : r ?? ""); if (cmd === "session_discard") onDiscarded?.(s); onChanged?.(); } catch (e) { onError(failed(what, e)); } finally { setBusy(false); load(); }
  }
  const rows = ws.sessions.filter((s) => s.status !== "discarded");
  return (
    <div className="scroll"><div className="main">
      <section className="card card--list">
        <div className="li" style={{ flexWrap: "wrap" }}><h2>Session branches</h2><span className="small">Merging commits the session's work, replays it on {ws.base} and fast-forwards. It never forces.</span></div>
        {note && <div className="li small" role="status" style={{ overflowWrap: "anywhere" }}>{note}</div>}
        {rows.length === 0 && <div className="li small">No sessions yet.</div>}
        {rows.map((s) => {
          const ready = s.status === "active" && (s.ahead > 0 || s.changes.length > 0);
          const overlap = [...new Set(Object.values(ws.overlaps).filter((v) => v.includes(s.name)).flat().filter((x) => x !== s.name))];
          return (
            <div key={s.name} className="li" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                <span className="mono in-grow in-trunc" style={{ color: "var(--ink)" }}>{s.branch ?? `rinne/${s.name}`}</span>
                <span className="small">{count(s.ahead, "commit")} ahead · {count(s.changes.length, "file")}</span>
                {s.status === "merged" && onSaveWorkflow && <button className="btn btn--ghost btn--sm" onClick={() => onSaveWorkflow(s.name)}>Save as workflow</button>}
                {s.status === "merged" ? <span className="chip chip--ok">In {ws.base}</span> : waiting?.(s) ? <StatusChip s="needs" /> : overlap.length ? <span className="chip chip--warn">Overlaps {overlap.join(", ")}</span> : ready ? <span className="chip chip--ok">Ready</span> : <span className="chip chip--neutral">No changes yet</span>}
              </div>
              {s.status === "active" && <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                {sure?.name === s.name && sure.what === "merge" ? <><button className="btn btn--primary btn--sm" disabled={busy} onClick={() => act(`merge ${s.name}`, "session_merge", s)}>Merge {count(s.changes.length, "file")} into {ws.base}</button><button className="btn btn--ghost btn--sm" onClick={() => setSure(null)}>Not yet</button></>
                  : <button className="btn btn--primary btn--sm" disabled={!ready || busy} onClick={() => setSure({ what: "merge", name: s.name })}>Review &amp; merge</button>}
                <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => act(`update ${s.name}`, "session_update", s)}>Update from {ws.base}</button>
                {ready && <button className="btn btn--secondary btn--sm" disabled={busy} title="Pushes the branch and opens a pull request with the GitHub CLI" onClick={() => act(`open a pull request for ${s.name}`, "session_pr", s)}>Open pull request</button>}
                {sure?.name === s.name && sure.what === "discard" ? <><button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} disabled={busy} onClick={() => act(`discard ${s.name}`, "session_discard", s)}>Delete copy and branch</button><button className="btn btn--ghost btn--sm" onClick={() => setSure(null)}>Keep</button></>
                  : <button className="btn btn--ghost btn--sm" onClick={() => setSure({ what: "discard", name: s.name })}>Discard</button>}
              </div>}
              {sure?.name === s.name && (sure.what === "merge" ? <div className="trace" style={{ maxHeight: 160 }}>{s.changes.join("\n") || "(committed changes only)"}</div> : <p role="alert" className="small" style={{ color: "var(--danger)" }}>This deletes {s.name}'s own copy and its branch, with any work not merged into {ws.base}. It can't be undone.</p>)}
            </div>
          );
        })}
      </section>
      <ProjectChanges ws={ws} onError={onError} onOpenFile={onOpenFile} />
      {!repos ? <p className="small">Reading git…</p> : repos.map((r) => (
        <section key={r.root} className="card card--pad" style={{ padding: 16, gap: 12 }}>
          <div className="row" style={{ flexWrap: "wrap" }}><h2 className="in-trunc" title={r.path}>{r.name}</h2>{r.root !== "repo" && <span className="chip chip--neutral">Attached</span>}{r.branch != null && <span className="chip chip--mono chip--neutral">{r.branch}</span>}</div>
          {r.branch == null ? <p className="small">This folder is not a git repository, or it is not there any more.</p> : <>
            <details open={r.changes.length > 0 && r.changes.length < 30}><summary className="small">{r.changes.length ? `${count(r.changes.length, "file")} not committed` : "Nothing to commit"}</summary>
              {r.changes.slice(0, 300).map(([c, p]) => <button key={c + p} className="pj-node" disabled={!onOpenFile || c.includes("D")} onClick={() => onOpenFile?.(r.root, p)}><span className="mono" style={{ width: 24 }}>{c.trim() || c}</span><span className="in-trunc">{p}</span></button>)}
              {r.changes.length > 300 && <p className="small">{r.changes.length - 300} more.</p>}</details>
            <details><summary className="small">{count(r.branches.length, "branch").replace("branchs", "branches")}</summary>{r.branches.map((b) => <div key={b.name} className="pj-item"><span className="mono in-grow in-trunc">{b.name}</span>{b.current && <span className="chip chip--ok">Checked out</span>}<span className="small">{since(b.at_ms)}</span></div>)}</details>
            <details open={r.root === "repo"}><summary className="small">Last {count(r.commits.length, "commit")}</summary>{r.commits.map((c) => <div key={c.hash} className="pj-item"><span className="mono">{c.hash}</span><span className="in-grow in-trunc" title={c.subject}>{c.subject}</span><span className="small in-trunc" style={{ maxWidth: 140 }}>{c.author}</span><span className="small" title={new Date(c.at_ms).toLocaleString()}>{since(c.at_ms)}</span></div>)}</details>
          </>}
        </section>
      ))}
    </div></div>
  );
}
