import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { count, failed } from "../../api";
import { icons } from "../../shell/Shell";
import { since, StatusChip } from "../../status";
import type { SessInfo } from "../Sessions";
import { Overlaps } from "./Changes";
import { proj, RepoInfo, TabProps } from "./client";
import { t } from "../../i18n";

type Kind = "needs" | "overlap" | "ready" | "idle" | "merged";
/** What needs you comes first, merged work last. */
const RANK: Record<Kind, number> = { needs: 0, overlap: 1, ready: 2, idle: 3, merged: 4 };
const DOT: Record<Kind, string> = { needs: "var(--warn-dot)", overlap: "var(--warn-dot)", ready: "var(--ok)", idle: "var(--line-strong)", merged: "var(--ok)" };

/** Session branches, each with what it changed and the merge, update, pull request and discard actions; beside them, the state of each repo. */
export function ProjectGit({ ws, onError, onOpenFile, onNewSession, waiting, discard, onDiscarded, onChanged, onSaveWorkflow }: TabProps & { onOpenFile?: (at: string, rel: string) => void; /** Ask about discarding this one. */ discard?: string | null; onDiscarded?: (s: SessInfo) => void; onChanged?: () => void; onSaveWorkflow?: (session: string) => void }) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [sure, setSure] = useState<{ what: "merge" | "discard"; name: string } | null>(discard ? { what: "discard", name: discard } : null);
  const [open, setOpen] = useState<string[]>([]);
  const rowEl = useRef<Record<string, HTMLDivElement | null>>({});
  useEffect(() => { if (discard) { setSure({ what: "discard", name: discard }); requestAnimationFrame(() => rowEl.current[discard]?.scrollIntoView({ block: "nearest" })); } }, [discard]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const slug = ws.slug;
  const base = ws.base;
  const load = () => proj.git(slug, true).then(setRepos).catch((e) => { setRepos([]); onError(failed(t("read git"), e)); });
  useEffect(() => { setRepos(null); load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [slug]);
  async function act(what: string, cmd: string, s: SessInfo) {
    setSure(null); setBusy(true); setNote("");
    try { const r = await invoke<string | null>(cmd, { slug, name: s.name }); setNote(cmd === "session_pr" ? t("Pull request: {r}", { r: r ?? "" }) : r ?? ""); if (cmd === "session_discard") onDiscarded?.(s); onChanged?.(); } catch (e) { onError(failed(what, e)); } finally { setBusy(false); load(); }
  }
  const isReady = (s: SessInfo) => s.status === "active" && (s.ahead > 0 || s.changes.length > 0);
  const overlapOf = (s: SessInfo) => [...new Set(Object.values(ws.overlaps).filter((v) => v.includes(s.name)).flat().filter((x) => x !== s.name))];
  const kindOf = (s: SessInfo): Kind => (s.status === "merged" ? "merged" : waiting?.(s) ? "needs" : overlapOf(s).length ? "overlap" : isReady(s) ? "ready" : "idle");
  const rows = ws.sessions.filter((s) => s.status !== "discarded").map((s) => ({ s, kind: kindOf(s) })).sort((a, b) => RANK[a.kind] - RANK[b.kind]);
  const ready = rows.filter((r) => isReady(r.s)).length;
  const idle = rows.filter((r) => r.s.status === "active" && !isReady(r.s)).length;
  const merged = rows.filter((r) => r.kind === "merged").length;
  const sum = [ready && t("{n} ready to merge", { n: ready }), idle && t("{n} with no changes yet", { n: idle }), merged && t("{n} in {base}", { n: merged, base })].filter(Boolean).join(" · ");
  const toggle = (name: string) => setOpen((o) => (o.includes(name) ? o.filter((x) => x !== name) : [...o, name]));

  return (
    <div className="scroll" style={{ containerType: "inline-size" }}><div className="main">
      <div className="gt-cols">
        <div className="stack" style={{ gap: 16 }}>
          <Overlaps ws={ws} onError={onError} />
          <section className="card card--list">
            <div className="li gt-head"><h2>{t("Session branches")}</h2>{sum && <span className="small gt-sum">{sum}</span>}</div>
            {note && <div className="li small" role="status" style={{ overflowWrap: "anywhere" }}>{note}</div>}
            {rows.length === 0 && <div className="li gt-empty">
              <p>{t("No sessions yet.")}</p>
              <p className="small">{t("Each session works on its own branch. What it changes shows here, ready to merge into {base}.", { base })}</p>
              <button className="btn btn--secondary btn--sm" onClick={() => onNewSession()}>{t("{plus}New session", { plus: icons.plus })}</button>
            </div>}
            {rows.map(({ s, kind }) => {
              const rdy = isReady(s);
              const overlap = overlapOf(s);
              const merging = sure?.name === s.name && sure.what === "merge";
              const discarding = sure?.name === s.name && sure.what === "discard";
              const files = open.includes(s.name) || merging;
              const label = s.title || s.cc_title || s.task || s.name;
              const listId = `gt-files-${s.name}`;
              return (
                <div key={s.name} ref={(el) => { rowEl.current[s.name] = el; }} className={`li gt-row${kind === "merged" ? " gt-row--merged" : ""}`}>
                  <div className="gt-line">
                    <span className="dot" aria-hidden="true" style={{ background: DOT[kind], opacity: kind === "merged" ? 0.5 : 1 }} />
                    <div className="gt-name">
                      <span className="gt-title" title={label}>{label}</span>
                      <span className="small gt-meta">
                        <span className="mono gt-trunc" title={s.branch ?? `rinne/${s.name}`}>{s.branch ?? `rinne/${s.name}`}</span>
                        {s.ahead > 0 && <span className="gt-stat">{t("{count} ahead", { count: count(s.ahead, "commit") })}</span>}
                        {s.changes.length > 0 && <span className="gt-stat"><button className="gt-files" aria-expanded={files} aria-controls={listId} onClick={() => (merging ? setSure(null) : toggle(s.name))}>{count(s.changes.length, "file")}<span className="gt-chev">{icons.down}</span></button></span>}
                        {s.status === "active" && !rdy && <span className="gt-stat">{t("No changes yet")}</span>}
                      </span>
                    </div>
                    {kind === "merged" ? <span className="chip chip--ok">{t("In {base}", { base })}</span>
                      : kind === "needs" ? <StatusChip s="needs" />
                      : overlap.length > 0 && <span className="chip chip--warn">{t("Overlaps {join}", { join: overlap.join(", ") })}</span>}
                    <div className="gt-acts">
                      {s.status === "active" && <>
                        <button className="btn btn--ghost btn--sm" disabled={busy} aria-expanded={discarding} onClick={() => setSure(discarding ? null : { what: "discard", name: s.name })}>{t("Discard")}</button>
                        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => act(`update ${s.name}`, "session_update", s)}>{t("Update from {base}", { base })}</button>
                        {rdy && <button className="btn btn--secondary btn--sm" disabled={busy} aria-expanded={merging} onClick={() => setSure(merging ? null : { what: "merge", name: s.name })}>{t("Review & merge")}</button>}
                      </>}
                      {kind === "merged" && onSaveWorkflow && <button className="btn btn--ghost btn--sm" onClick={() => onSaveWorkflow(s.name)}>{t("Make a Harness job from this")}</button>}
                    </div>
                  </div>
                  {files && s.changes.length > 0 && <div id={listId} className="gt-filelist">
                    {s.changes.map((f) => {
                      const also = (ws.overlaps[f] ?? []).filter((x) => x !== s.name);
                      return <button key={f} className="pj-node" title={f} disabled={!onOpenFile} onClick={() => onOpenFile?.(`session:${s.name}`, f)}><span className="mono in-trunc in-grow">{f}</span>{also.length > 0 && <span className="chip chip--warn">{t("also {names}", { names: also.join(", ") })}</span>}</button>;
                    })}
                  </div>}
                  {merging && <div className="gt-confirm">
                    <p className="small gt-confirm-text">{t("Merging commits the session's work, replays it on {base} and fast-forwards. It never forces.", { base })}{s.changes.length === 0 && <> {t("(committed changes only)")}</>}</p>
                    <div className="gt-confirm-acts">
                      <button className="btn btn--ghost btn--sm" onClick={() => setSure(null)}>{t("Not yet")}</button>
                      <button className="btn btn--secondary btn--sm" disabled={busy} title={t("Pushes the branch and opens a pull request with the GitHub CLI")} onClick={() => act(t("open a pull request for {name}", { name: s.name }), "session_pr", s)}>{t("Open pull request")}</button>
                      <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => act(`merge ${s.name}`, "session_merge", s)}>{t("Merge {count} into {base}", { count: s.changes.length ? count(s.changes.length, "file") : count(s.ahead, "commit"), base })}</button>
                    </div>
                  </div>}
                  {discarding && <div className="gt-confirm gt-confirm--danger">
                    <p role="alert" className="gt-confirm-text">{t("This deletes {name}'s own copy and its branch, with any work not merged into {base}. It can't be undone.", { name: s.name, base })}</p>
                    <div className="gt-confirm-acts">
                      <button className="btn btn--ghost btn--sm" onClick={() => setSure(null)}>{t("Keep")}</button>
                      <button className="btn btn--secondary btn--sm gt-danger" disabled={busy} onClick={() => act(`discard ${s.name}`, "session_discard", s)}>{t("Delete copy and branch")}</button>
                    </div>
                  </div>}
                </div>
              );
            })}
          </section>
        </div>
        <div className="stack" style={{ gap: 16 }}>
          {!repos ? <section className="card gt-repo"><p className="small">{t("Reading git…")}</p></section> : repos.map((r) => <Repo key={r.root} r={r} onOpenFile={onOpenFile} />)}
        </div>
      </div>
    </div></div>
  );
}

const SHOWN = 5;

/** One repo, read-only: uncommitted files, the last commits and its branches. */
function Repo({ r, onOpenFile }: { r: RepoInfo; onOpenFile?: (at: string, rel: string) => void }) {
  const [all, setAll] = useState(false);
  const n = r.changes.length;
  return (
    <section className="card gt-repo">
      <div className="gt-repohead">
        <h2 className="in-trunc" title={r.path}>{r.name}</h2>
        {r.branch != null && <span className="chip chip--mono chip--neutral">{r.branch}</span>}
        {r.root !== "repo" && <span className="chip chip--neutral">{t("Attached")}</span>}
      </div>
      {r.branch == null ? <p className="small">{t("This folder is not a git repository, or it is not there any more.")}</p> : <>
        <div className="gt-block">
          <div className={`gt-state${n ? " gt-state--dirty" : ""}`}><span className="dot" aria-hidden="true" style={{ background: n ? "var(--warn-dot)" : "var(--ok)" }} />{n ? t("{count} not committed", { count: count(n, "file") }) : t("Nothing to commit")}</div>
          {n > 0 && <div className="gt-list">
            {r.changes.slice(0, 300).map(([c, p]) => <button key={c + p} className="pj-node" title={p} disabled={!onOpenFile || c.includes("D")} onClick={() => onOpenFile?.(r.root, p)}><span className="mono gt-code">{c.trim() || c}</span><span className="in-trunc">{p}</span></button>)}
            {n > 300 && <p className="small" style={{ padding: "4px 8px" }}>{n - 300} more.</p>}
          </div>}
        </div>
        <div className="gt-block">
          <h3 className="gt-h3">{t("Recent commits")}</h3>
          {r.commits.length === 0 && <p className="small">{t("No commits yet.")}</p>}
          {(all ? r.commits : r.commits.slice(0, SHOWN)).map((c) => (
            <div key={c.hash} className="gt-commit">
              <span className="mono">{c.hash}</span>
              <span className="in-trunc" title={`${c.subject} · ${c.author}`}>{c.subject}</span>
              <span className="small gt-time" title={new Date(c.at_ms).toLocaleString()}>{since(c.at_ms)}</span>
            </div>
          ))}
          {r.commits.length > SHOWN && <button className="btn btn--ghost btn--sm gt-showmore" onClick={() => setAll(!all)}>{all ? t("Show fewer") : t("Show {n} more", { n: r.commits.length - SHOWN })}</button>}
        </div>
        {r.branches.length > 0 && <details className="gt-more">
          <summary>{t("Branches")}<span className="chip chip--neutral">{r.branches.length}</span><span className="gt-chev">{icons.down}</span></summary>
          <div className="gt-list">
            {r.branches.map((b) => <div key={b.name} className="gt-branch"><span className="mono in-trunc in-grow" title={b.name}>{b.name}</span>{b.current && <span className="chip chip--ok">{t("Checked out")}</span>}<span className="small gt-time">{since(b.at_ms)}</span></div>)}
          </div>
        </details>}
      </>}
    </section>
  );
}
