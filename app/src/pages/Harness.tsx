import { Fragment, useEffect, useMemo, useState } from "react";
import { api, Batch, err, fmt, fmtSigned, range, WorkflowFiles, WorkflowInfo } from "../api";
import { icons } from "../shell/Shell";
import { useNav } from "../shell/nav";
import { startLoop, stopLoop, useLive } from "./loopStore";
import { listWorkspaces, WsInfo } from "./Sessions";

const verdictChip = (v: string) =>
  v === "kept" ? <span className="chip chip--ok">Kept</span>
  : v === "reverted" ? <span className="chip chip--danger">Reverted</span>
  : v.startsWith("wall") ? <span className="chip chip--danger" title={v}>Hit a wall</span>
  : <span className="chip chip--neutral">No change</span>;

/** H0 · All workflows */
export function HarnessList({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [list, setList] = useState<WorkflowInfo[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => { api.workflowList().then(setList).catch((e) => onError(err(e))); }, []);
  const rows = (list ?? []).filter((w) => w.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="main">
      <header className="header">
        <div className="titles">
          <h1>All workflows</h1>
          <p className="sub">Each workflow scores against its own labels. The tuner improves its worker one change at a time.</p>
        </div>
        <div className="actions"><button className="btn btn--primary" onClick={() => go({ page: "newworkflow" })}>{icons.plus}New workflow</button></div>
      </header>
      <section className="card" style={{ padding: "12px 16px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 13 }}>
        <span className="eyebrow" style={{ marginRight: 8 }}>How a round works</span>
        {["Worker runs", "Scored in the vault", "Score and failed checks", "Tuner", "One change to one worker"].map((s, i, a) => (
          <span key={s} className="row" style={{ gap: 8 }}><span className="chip chip--neutral">{s}</span>{i < a.length - 1 && <span style={{ color: "var(--line-strong)" }}>›</span>}</span>
        ))}
      </section>
      <section className="card card--list">
        <div style={{ padding: "12px 16px" }}>
          <input className="input" style={{ width: "100%" }} type="search" placeholder="Search workflows" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {list && rows.length === 0 ? (
          <div className="empty">
            <h2 style={{ color: "var(--ink)" }}>{list.length ? "No workflows match" : "No workflows yet"}</h2>
            <p>{list.length ? "Try another name." : "Bring past examples with the right answers, and the loop tunes a worker on them."}</p>
            {!list.length && <button className="btn btn--secondary" onClick={() => go({ page: "newworkflow" })}>New workflow</button>}
          </div>
        ) : (
          <table className="t">
            <thead><tr><th>Workflow</th><th>Cases</th><th className="num">Score</th><th>Last round</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((w) => {
                const s = w.summary;
                const last = s?.rounds[s.rounds.length - 1];
                return (
                  <tr key={w.name}>
                    <td><a onClick={() => go({ page: "workflow", name: w.name })} style={{ fontWeight: 600 }}>{w.name}</a></td>
                    <td className="small">{w.has_cases ? `${w.cases} training` : "—"}</td>
                    <td className="num">{fmt(s?.final_score)}{s && <span className="small"> {fmtSigned(s.final_score - s.baseline)} since baseline</span>}</td>
                    <td className="small">{last ? <>R{last.round} {verdictChip(last.verdict)}</> : "—"}</td>
                    <td>{!w.has_cases ? <span className="chip chip--warn">Needs labels</span> : w.running ? <span className="chip chip--warn">Loop running</span> : s?.holdout ? <span className="chip chip--ok">Holdout checked</span> : s ? <span className="chip chip--ok">Ready</span> : <span className="chip chip--neutral">Not run yet</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <p className="small">Score code is never shared, and each holdout stays sealed until its final check.</p>
    </div>
  );
}

const SCORE_TEMPLATE = `def score(output, label):
    """output: the worker's final answer (text). label: your answer for this case (from the cases file).
    Return {"score": 0..1, "failed": [names of failed checks]}. The tuner sees only these."""
    ok = output.strip().lower() == str(label).strip().lower()
    return {"score": 1.0 if ok else 0.0, "failed": [] if ok else ["exact match"]}
`;

/** H1 · Set up: name, worker instructions, score code, labelled cases, holdout size. */
export function NewWorkflow({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [f, setF] = useState({ name: "", instructions: "", scorePy: SCORE_TEMPLATE, casesPath: "", holdout: 20 });
  const [busy, setBusy] = useState(false);
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === "holdout" ? Number(e.target.value) : e.target.value });
  async function create() {
    setBusy(true);
    try {
      await api.workflowCreate({ ...f, name: f.name.trim() });
      go({ page: "workflow", name: f.name.trim() });
    } catch (e) { onError(err(e)); } finally { setBusy(false); }
  }
  return (
    <div className="main--centered"><div>
      <header className="header">
        <div className="titles">
          <h1>Show it what good looks like</h1>
          <p className="sub">Past cases with the right answers. The newest ones are sealed until the end.</p>
        </div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !f.name.trim() || !f.casesPath.trim() || !f.instructions.trim()} onClick={create}>Create workflow</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">Name<input className="input" value={f.name} onChange={up("name")} placeholder="issue-triage" /></label>
        <label className="field">Worker instructions
          <textarea className="textarea" rows={6} value={f.instructions} onChange={up("instructions")} placeholder="You label GitHub issues for this repository. Choose every label from the allowed list that applies." />
          <span className="small" style={{ fontWeight: 400 }}>Saved as worker/CLAUDE.md. The tuner changes this one rule at a time.</span>
        </label>
      </section>
      <section className="card card--pad">
        <h2>Labels</h2>
        <label className="field">Cases file
          <input className="input mono" value={f.casesPath} onChange={up("casesPath")} placeholder="/path/to/cases.jsonl" />
          <span className="small" style={{ fontWeight: 400 }}>JSON Lines, one case per line: {`{"id": "452", "created": "2026-11-02", "input": "…", "label": …}`}</span>
        </label>
        <label className="field" style={{ maxWidth: 240 }}>Holdout: newest cases sealed until the final check
          <input className="input" type="number" min={1} value={f.holdout} onChange={up("holdout")} />
        </label>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>Score code</h2><span className="chip chip--lock">{icons.lock}Sealed</span></div>
        <textarea className="textarea mono" rows={9} value={f.scorePy} onChange={up("scorePy")} spellCheck={false} />
        <span className="small">Plain Python 3.10+, no AI. Each finished run is scored once.</span>
      </section>
      <p className="small">Labels, holdout cases and score code stay sealed in ~/Rinne/vault/{f.name.trim() || "<name>"}/. The worker never sees them.</p>
    </div></div>
  );
}

const TABS = [["run", "Run"], ["rounds", "Rounds"], ["runs", "Every run"], ["rules", "Failures & rules"], ["walls", "Walls & proposals"], ["final", "Final check"]] as const;

/** H2–H7 on one page, tabbed like the canvas "Rounds, rules and labels" board. */
export function WorkflowPage({ name, tab, onError }: { name: string; tab?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [files, setFiles] = useState<WorkflowFiles | null>(null);
  const live = useLive(name);
  const t = tab ?? "rounds";
  const reload = () => api.workflowRead(name).then(setFiles).catch((e) => onError(err(e)));
  useEffect(() => { reload(); }, [name]);
  useEffect(() => { if (live?.summary || live?.rounds.length) reload(); }, [live?.summary, live?.rounds.length]);
  if (!files) return <div className="main"><p className="sub">Loading…</p></div>;
  const s = live?.summary ?? files.summary;
  const running = !!live && !live.summary && !live.error;
  return (
    <div className="main">
      <nav aria-label="Harness steps" className="card" style={{ display: "flex", alignItems: "center", gap: 4, padding: "8px 12px", overflowX: "auto", whiteSpace: "nowrap", fontSize: 13 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-3)", marginRight: 8 }}>{name}</span>
        {TABS.map(([k, label], i) => (
          <span key={k} className="row" style={{ gap: 4 }}>
            <button aria-current={t === k ? "step" : undefined} onClick={() => go({ page: "workflow", name, tab: k })}
              style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 32, padding: "0 12px", borderRadius: 999, border: 0, cursor: "pointer", background: t === k ? "var(--surface-3)" : "transparent", color: t === k ? "var(--ink)" : "var(--ink-2)", fontWeight: t === k ? 600 : 500 }}>
              <span style={{ width: 18, height: 18, borderRadius: "50%", background: t === k ? "var(--btn-bg)" : "var(--surface-3)", color: t === k ? "var(--btn-fg)" : "var(--ink-3)", fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center" }}>{i + 1}</span>{label}
            </button>
            {i < TABS.length - 1 && <span style={{ color: "var(--line-strong)" }}>›</span>}
          </span>
        ))}
      </nav>
      {t === "run" && <Run name={name} files={files} onError={onError} />}
      {t === "rounds" && (files.has_cases ? <Rounds name={name} files={files} running={running} /> : <AddCases name={name} onError={onError} onDone={reload} />)}
      {t === "runs" && <Runs files={files} />}
      {t === "rules" && <Rules name={name} files={files} onError={onError} onSaved={reload} />}
      {t === "walls" && <Walls files={files} />}
      {t === "final" && <Final summary={s} running={running} />}
    </div>
  );
}

function Rounds({ name, files, running }: { name: string; files: WorkflowFiles; running: boolean }) {
  const live = useLive(name);
  const s = live?.summary ?? files.summary;
  const [cfg, setCfg] = useState({ rounds: 5, repeats: 3, parallel: 4, model: "haiku", tuner_model: "sonnet" });
  const num = (k: "rounds" | "repeats" | "parallel") => (e: { target: { value: string } }) => setCfg({ ...cfg, [k]: Math.max(k === "rounds" ? 0 : 1, Number(e.target.value)) });
  const rounds = s?.rounds ?? live?.rounds ?? [];
  const bars = s ? [{ label: "Base", v: s.baseline, kind: "base" }, ...rounds.map((r) => ({ label: `R${r.round}`, v: r.verdict === "kept" ? r.new ?? 0 : r.old ?? r.new ?? 0, kind: r.verdict === "kept" ? "kept" : "reverted" }))] : [];
  const cases = Object.keys(files.baseline ?? {}).length;
  return (
    <>
      <header className="header">
        <div className="titles">
          <h1>Rounds, rules and labels</h1>
          <p className="sub">{running ? `Running · ${live!.phase}${live!.round ? ` · round ${live!.round}` : ""}` : s ? `Score ${fmt(s.final_score)} after ${s.rounds.length} rounds, from ${fmt(s.baseline)}.` : "Not run yet. The first run measures the baseline, then the tuner proposes one change per round."}</p>
        </div>
        <div className="actions">
          {running ? <button className="btn btn--secondary" onClick={() => stopLoop(name)}>Stop</button>
            : <button className="btn btn--primary" onClick={() => startLoop(name, cfg)}>{s ? "Run the loop again" : "Run baseline and rounds"}</button>}
        </div>
      </header>
      {live?.error && <div className="card card--pad card--bad"><b>The loop stopped</b><span className="small">{live.error}</span></div>}
      {running && (
        <section className="card card--pad">
          <div className="row"><span className="dot live-dot" style={{ background: "var(--accent)" }} /><b style={{ fontWeight: 600 }}>{live!.phase}</b>
            <span className="small" style={{ marginLeft: "auto" }}>{live!.total ? `${live!.done} of ${live!.total} runs done` : "…"}</span></div>
          <div className="bar"><span style={{ width: `${live!.total ? (100 * live!.done) / live!.total : 0}%` }} /></div>
        </section>
      )}
      {!running && (
        <section className="card card--pad">
          <h2>Loop settings</h2>
          <div className="row" style={{ flexWrap: "wrap", gap: 16 }}>
            <label className="field">Rounds<input className="input" type="number" style={{ width: 96 }} value={cfg.rounds} onChange={num("rounds")} /></label>
            <label className="field">Runs per case<input className="input" type="number" style={{ width: 96 }} value={cfg.repeats} onChange={num("repeats")} /></label>
            <label className="field">At once<input className="input" type="number" style={{ width: 96 }} value={cfg.parallel} onChange={num("parallel")} /></label>
            <label className="field">Worker model<select className="input" value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })}>{["haiku", "sonnet", "opus"].map((m) => <option key={m}>{m}</option>)}</select></label>
            <label className="field">Tuner model<select className="input" value={cfg.tuner_model} onChange={(e) => setCfg({ ...cfg, tuner_model: e.target.value })}>{["sonnet", "opus", "haiku"].map((m) => <option key={m}>{m}</option>)}</select></label>
          </div>
          <span className="small">About {cases ? cases * cfg.repeats * (1 + 2 * cfg.rounds) : "cases × runs × (1 + 2 × rounds)"} worker runs plus {cfg.rounds} tuner calls, on your own Claude plan. The loop pauses nothing: it runs until done or stopped.</span>
        </section>
      )}
      {bars.length > 0 && (
        <section className="card card--pad">
          <div className="row"><h2>Score by round</h2><span className="small">Mean of each training case’s runs</span></div>
          <div role="img" aria-label={bars.map((b) => `${b.label} ${fmt(b.v)}`).join(", ")} style={{ display: "flex", alignItems: "flex-end", gap: 12, height: 160 }}>
            {bars.map((b) => (
              <div key={b.label} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                <span className="small">{fmt(b.v)}</span>
                <div style={{ width: "100%", maxWidth: 48, height: `${Math.max(2, b.v * 120)}px`, borderRadius: 6, background: b.kind === "kept" ? "var(--btn-bg)" : b.kind === "base" ? "var(--ink-4)" : "var(--line-strong)" }} />
                <span className="small">{b.label}</span>
              </div>
            ))}
          </div>
          <div className="row small"><span className="dot" style={{ background: "var(--btn-bg)" }} />Kept<span className="dot" style={{ background: "var(--line-strong)" }} />Reverted<span className="dot" style={{ background: "var(--ink-4)" }} />Baseline</div>
        </section>
      )}
      {rounds.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>Journal</h2><span className="small">One change per round</span><span className="mono" style={{ marginLeft: "auto" }}>tuner/journal.md</span></div>
          {rounds.map((r) => (
            <div key={r.round} className="li" style={{ alignItems: "flex-start", padding: "16px", flexDirection: "column", gap: 6 }}>
              <div className="row" style={{ width: "100%" }}><b>Round {r.round}</b>{verdictChip(r.verdict)}
                {r.paired && <span className="small" style={{ marginLeft: "auto" }}>{fmt(r.old)} → {fmt(r.new)} · {fmtSigned(r.paired.gain)} · {range(r.paired)}</span>}</div>
              <span>{r.reason || "—"}</span>
              {r.predict && <span className="small">Predicted: {r.predict}</span>}
              {r.verdict.startsWith("wall") && <span className="small" style={{ color: "var(--danger)" }}>{r.verdict.slice(6)}</span>}
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function Runs({ files }: { files: WorkflowFiles }) {
  const sets = useMemo(() => {
    const out: [string, Batch][] = [];
    if (files.baseline) out.push(["Baseline", files.baseline]);
    for (const r of files.rounds) if (r.scores) { out.push([`R${r.round} old`, r.scores.old]); out.push([`R${r.round} new`, r.scores.new]); }
    return out;
  }, [files]);
  const [sel, setSel] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  if (!sets.length) return <div className="empty"><h2 style={{ color: "var(--ink)" }}>No runs yet</h2><p>Run the baseline from the Rounds tab.</p></div>;
  const [label, batch] = sets[Math.min(sel, sets.length - 1)];
  const ids = Object.keys(batch).sort();
  const maxN = Math.max(...ids.map((id) => batch[id].length), 0);
  const color = (x: number) => (x >= 0.8 ? "var(--ok)" : x >= 0.7 ? "var(--ink)" : "var(--danger)");
  const total = ids.reduce((a, id) => a + batch[id].length, 0);
  return (
    <>
      <header className="header">
        <div className="titles"><h1>Every run and its score</h1><p className="sub">Each run checked by your score code. {total} scored runs in {label}; unscored runs are left out, never counted as 0.</p></div>
        <div className="actions">
          <select className="input" value={sel} onChange={(e) => setSel(Number(e.target.value))}>{sets.map(([l], i) => <option key={l} value={i}>{l}</option>)}</select>
        </div>
      </header>
      <section className="card card--list">
        <table className="t">
          <thead><tr><th>Case</th>{Array.from({ length: maxN }, (_, i) => <th key={i} className="num">Run {i + 1}</th>)}<th className="num">Mean</th><th>Failed checks</th></tr></thead>
          <tbody>
            {ids.map((id) => {
              const runs = batch[id];
              const mean = runs.reduce((a, r) => a + r.score, 0) / (runs.length || 1);
              const failed = [...new Set(runs.flatMap((r) => r.failed))];
              return (
                <Fragment key={id}>
                  <tr onClick={() => setOpen(open === id ? null : id)} style={{ cursor: "pointer" }}>
                    <td style={{ fontWeight: 600 }}>{id}</td>
                    {Array.from({ length: maxN }, (_, i) => { const r = runs.find((x) => x.n === i); return <td key={i} className="num" style={{ color: r ? color(r.score) : "var(--ink-3)" }}>{r ? fmt(r.score) : "unscored"}</td>; })}
                    <td className="num" style={{ fontWeight: 600 }}>{fmt(mean)}</td>
                    <td className="small">{failed.length ? failed.join(", ") : "all checks passed"}</td>
                  </tr>
                  {open === id && (
                    <tr><td colSpan={maxN + 3}><div className="trace">{runs.map((r) => `● run ${r.n + 1} · score ${fmt(r.score)}${r.failed.length ? ` · failed: ${r.failed.join(", ")}` : ""}\n${r.output}`).join("\n\n")}</div></td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="small">The tuner sees only the score and failed check names. Traces are in runs/&lt;round&gt;/&lt;case&gt;.&lt;run&gt;.jsonl.</p>
    </>
  );
}

function Rules({ name, files, onError, onSaved }: { name: string; files: WorkflowFiles; onError: (m: string) => void; onSaved: () => void }) {
  const [fail, setFail] = useState(files.failures);
  const [ins, setIns] = useState(files.instructions);
  const [rule, setRule] = useState("");
  const tags = [...files.failures.matchAll(/\(F(\d+)\)|^F(\d+)\b/gm)].map((m) => Number(m[1] ?? m[2]));
  const next = (tags.length ? Math.max(...tags) : 0) + 1;
  const save = (file: "failures" | "instructions", text: string) => api.workflowSave(name, file, text).then(onSaved).catch((e) => onError(err(e)));
  async function addRule() {
    const f = `${fail.trimEnd()}\n- (F${next}) ${rule.trim()}\n`;
    setFail(f);
    setRule("");
    await save("failures", f);
  }
  return (
    <>
      <header className="header"><div className="titles"><h1>Failures and rules</h1><p className="sub">Each worker rule traces to a failure you logged (F) or a kept round. Tagged rules can be reworded by the tuner, never deleted.</p></div></header>
      <div className="grid2">
        <section className="card card--pad">
          <div className="row"><h2>Failures you logged</h2><span className="mono" style={{ marginLeft: "auto" }}>failures.md</span></div>
          <textarea className="textarea mono" rows={12} value={fail} onChange={(e) => setFail(e.target.value)} />
          <div className="row">
            <input className="input" style={{ flex: 1 }} placeholder="About a kind of case, not one case" value={rule} onChange={(e) => setRule(e.target.value)} />
            <button className="btn btn--secondary" disabled={!rule.trim()} onClick={addRule}>Add as F{next}</button>
          </div>
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} disabled={fail === files.failures} onClick={() => save("failures", fail)}>Save failures</button>
        </section>
        <section className="card card--pad">
          <div className="row"><h2>Worker rules</h2><span className="mono" style={{ marginLeft: "auto" }}>worker/CLAUDE.md</span></div>
          <textarea className="textarea mono" rows={16} value={ins} onChange={(e) => setIns(e.target.value)} />
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} disabled={ins === files.instructions} onClick={() => save("instructions", ins)}>Save worker rules</button>
        </section>
      </div>
    </>
  );
}

function Walls({ files }: { files: WorkflowFiles }) {
  const walls = [
    "Changes only files in worker/ (and may append to tuner/proposals.md)",
    "Never changes the worker’s permission file: permissions are proposed, never granted",
    "Never deletes a tagged rule like (F2)",
    "Never touches the cases, the cache, the vault or the holdout",
  ];
  return (
    <>
      <header className="header"><div className="titles"><h1>Walls</h1><p className="sub">A script checks every change. Crossing a wall discards it.</p></div></header>
      <section className="card card--list">
        {walls.map((w) => <div key={w} className="li"><span style={{ color: "var(--ok)", display: "inline-flex" }}>{icons.check}</span>{w}</div>)}
        <div className="li small">Labels, holdout and score code stay in an encrypted vault. The worker sees none of it; the tuner sees scores and failed checks.</div>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>Proposals waiting for you</h2><span className="mono" style={{ marginLeft: "auto" }}>tuner/proposals.md</span></div>
        <div className="trace">{files.proposals.trim() || "None yet."}</div>
        <span className="small">To allow one, edit the worker’s permissions in worker/.claude/settings.json yourself. The tuner never can.</span>
      </section>
    </>
  );
}

function Final({ summary: s, running }: { summary: WorkflowFiles["summary"]; running: boolean }) {
  if (!s?.holdout) {
    return (
      <section className="card card--pad" style={{ alignItems: "flex-start" }}>
        <span className="eyebrow">One-time check</span>
        <h1>Test on the holdout</h1>
        <p className="sub">The newest cases, sealed in the vault. Neither agent has seen them. The loop opens them once, after its last round, and only if a change was kept.</p>
        <div className="row" style={{ gap: 24 }}>
          <span>Training score <b>{fmt(s?.final_score)}</b></span>
          <span>{s ? `${s.rounds.length} rounds · ${s.rounds.filter((r) => r.verdict === "kept").length} kept` : "No rounds yet"}</span>
        </div>
        <span className="row small" style={{ color: "var(--warn)" }}>{icons.lock}{running ? "Runs at the end of the current loop." : s ? "No change was kept, so there was nothing to check." : "Opens once and can’t be undone."}</span>
      </section>
    );
  }
  const h = s.holdout;
  const holds = h.lo > 0;
  return (
    <>
      <header className="header"><div className="titles"><h1>{holds ? "The changes hold up" : "The changes don’t hold up"}</h1><p className="sub">{holds ? "The tuned worker beats the starting one on cases neither agent saw." : "On unseen cases the gain may be zero. The training gain may not carry over."}</p></div></header>
      <section className={`card card--pad ${holds ? "card--ok" : "card--bad"}`}>
        <div className="row" style={{ gap: 32 }}>
          <div className="stack" style={{ gap: 4 }}><span className="small">Holdout, before</span><b style={{ fontSize: 28 }}>{fmt(s.holdout_start)}</b></div>
          <div className="stack" style={{ gap: 4 }}><span className="small">Holdout, after</span><b style={{ fontSize: 28 }}>{fmt(s.holdout_tuned)}</b></div>
          <span className={`chip ${holds ? "chip--ok" : "chip--danger"}`} style={{ marginLeft: "auto" }}>{holds ? "Passes the keep rule" : "Fails the keep rule"}</span>
        </div>
        <span className="small">Gain {fmtSigned(h.gain)} · {range(h)} · training {fmt(s.baseline)} → {fmt(s.final_score)}. The holdout is now used up.</span>
      </section>
    </>
  );
}

/** W2 · Run a workflow by hand: an interactive session in one repo, started from workflow.md. */
function Run({ name, files, onError }: { name: string; files: WorkflowFiles; onError: (m: string) => void }) {
  const go = useNav();
  const [inputs, setInputs] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [wss, setWss] = useState<WsInfo[]>([]);
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.workflowInputs(name).then(setInputs).catch((e) => onError(err(e))); listWorkspaces().then((l) => { setWss(l); if (l[0]) setSlug(l[0].slug); }).catch(() => {}); }, [name]);
  async function run() {
    setBusy(true);
    try { const term = await api.workflowRun(name, slug, inputs.map((i) => [i, values[i] ?? ""])); go({ page: "sessions", session: term }); }
    catch (e) { onError(err(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <header className="header">
        <div className="titles"><h1>Run {name}</h1><p className="sub">Starts a session in its own copy of the repo. Steps that leave the copy wait for you in the Inbox.</p></div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !slug || inputs.some((i) => !values[i]?.trim())} onClick={run}>Run workflow</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">Repo
          {wss.length ? <select className="input" value={slug} onChange={(e) => setSlug(e.target.value)}>{wss.map((w) => <option key={w.slug} value={w.slug}>{w.slug} · {w.repo}</option>)}</select>
            : <span className="small" style={{ fontWeight: 400 }}>Add a repo in Sessions first.</span>}
        </label>
        {inputs.map((i) => <label key={i} className="field">{i}<input className="input" value={values[i] ?? ""} onChange={(e) => setValues({ ...values, [i]: e.target.value })} /></label>)}
        {inputs.length === 0 && <span className="small">This workflow has no inputs.</span>}
      </section>
      <section className="card card--pad"><div className="row"><h2>The workflow</h2><span className="mono" style={{ marginLeft: "auto" }}>workflow.md</span></div><div className="trace">{files.workflow}</div></section>
    </>
  );
}

/** H1 for a workflow saved from a session: add labelled cases + score code, sealed once. */
function AddCases({ name, onError, onDone }: { name: string; onError: (m: string) => void; onDone: () => void }) {
  const [f, setF] = useState({ scorePy: SCORE_TEMPLATE, casesPath: "", holdout: 20 });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api.workflowAddCases({ name, ...f }); onDone(); } catch (e) { onError(err(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <header className="header">
        <div className="titles"><h1>Show it what good looks like</h1><p className="sub">Past cases with the right answers. The newest are sealed until the final check.</p></div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !f.casesPath.trim()} onClick={save}>Seal cases</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">Cases file<input className="input mono" value={f.casesPath} onChange={(e) => setF({ ...f, casesPath: e.target.value })} placeholder="/path/to/cases.jsonl" />
          <span className="small" style={{ fontWeight: 400 }}>JSON Lines, one case per line: {`{"id", "created", "input", "label"}`}</span></label>
        <label className="field" style={{ maxWidth: 240 }}>Holdout: newest cases sealed until the final check<input className="input" type="number" min={1} value={f.holdout} onChange={(e) => setF({ ...f, holdout: Number(e.target.value) })} /></label>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>Score code</h2><span className="chip chip--lock">{icons.lock}Sealed</span></div>
        <textarea className="textarea mono" rows={9} value={f.scorePy} onChange={(e) => setF({ ...f, scorePy: e.target.value })} spellCheck={false} />
      </section>
      <p className="small">Labels, holdout cases and score code stay sealed in ~/Rinne/vault/{name}/. The worker never sees them.</p>
    </>
  );
}
