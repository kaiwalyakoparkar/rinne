import { Fragment, useEffect, useMemo, useState } from "react";
import type { Labels, Overview, Version } from "../api";
import { invoke } from "@tauri-apps/api/core";
import { ChooseButton } from "../pick";
import { api, Batch, count, err, failed, fmt, fmtSigned, range, WorkflowFiles, WorkflowInfo } from "../api";
import { icons } from "../shell/Shell";
import { useNav } from "../shell/nav";
import { answerReview, startLoop, stopLoop, useLive } from "./loopStore";
import { listWorkspaces, WsInfo } from "./Sessions";
import { t, t as tr } from "../i18n";

const verdictChip = (v: string) =>
  v === "kept" ? <span className="chip chip--ok">{t("Kept")}</span>
  : v === "vetoed" ? <span className="chip chip--neutral">{t("Vetoed")}</span>
  : v === "reverted" ? <span className="chip chip--danger">{t("Reverted")}</span>
  : v.startsWith("wall") ? <span className="chip chip--danger" title={v}>{t("Hit a wall")}</span>
  : <span className="chip chip--neutral">{t("No change")}</span>;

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
          <h1>{t("All workflows")}</h1>
          <p className="sub">{t("Each workflow scores against its own labels. The tuner improves its worker one change at a time.")}</p>
        </div>
        <div className="actions"><button className="btn btn--primary" onClick={() => go({ page: "newworkflow" })}>{t("{plus}New workflow", { plus: icons.plus })}</button></div>
      </header>
      <section className="card" style={{ padding: "12px 16px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 13 }}>
        <span className="eyebrow" style={{ marginRight: 8 }}>{t("How a round works")}</span>
        {[t("Worker runs"), t("Scored in the vault"), t("Score and failed checks"), t("Tuner"), t("One change to one worker")].map((s, i, a) => (
          <span key={s} className="row" style={{ gap: 8 }}><span className="chip chip--neutral">{s}</span>{i < a.length - 1 && <span style={{ color: "var(--line-strong)" }}>›</span>}</span>
        ))}
      </section>
      <section className="card card--list">
        <div style={{ padding: "12px 16px" }}>
          <input className="input" style={{ width: "100%" }} type="search" placeholder={t("Search workflows")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {list && rows.length === 0 ? (
          <div className="empty">
            <h2 style={{ color: "var(--ink)" }}>{list.length ? t("No workflows match") : t("No workflows yet")}</h2>
            <p>{list.length ? t("Try another name.") : t("Bring past examples with the right answers, and the loop tunes a worker on them. Press New workflow to start.")}</p>
            {!list.length && <button className="btn btn--secondary" onClick={() => go({ page: "newworkflow" })}>{t("New workflow")}</button>}
          </div>
        ) : (
          <table className="t">
            <thead><tr><th>{t("Workflow")}</th><th>{t("Cases")}</th><th className="num">{t("Score")}</th><th>{t("Last round")}</th><th>{t("Status")}</th></tr></thead>
            <tbody>
              {rows.map((w) => {
                const s = w.summary;
                const last = s?.rounds[s.rounds.length - 1];
                return (
                  <tr key={w.name}>
                    <td><a onClick={() => go({ page: "workflow", name: w.name })} style={{ fontWeight: 600 }}>{w.name}</a></td>
                    <td className="small">{w.has_cases ? `${w.cases} training` : "—"}</td>
                    <td className="num">{fmt(s?.final_score)}{s && <span className="small">{" "}{t("{fmtSigned} since baseline", { fmtSigned: fmtSigned(s.final_score - s.baseline) })}</span>}</td>
                    <td className="small">{last ? <>R{last.round} {verdictChip(last.verdict)}</> : "—"}</td>
                    <td>{!w.has_cases ? <span className="chip chip--warn">{t("Needs labels")}</span> : w.running ? <span className="chip chip--warn">{t("Loop running")}</span> : s?.holdout ? <span className="chip chip--ok">{t("Holdout checked")}</span> : s ? <span className="chip chip--ok">{t("Ready")}</span> : <span className="chip chip--neutral">{t("Not run yet")}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <OverviewCard />
      <p className="small">{t("Score code is never shared, and each holdout stays sealed until its final check.")}</p>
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
    } catch (e) { onError(failed(t("create the workflow"), e)); } finally { setBusy(false); }
  }
  return (
    <div className="main--centered"><div>
      <header className="header">
        <div className="titles">
          <h1>{t("Show it what good looks like")}</h1>
          <p className="sub">{t("Past cases with the right answers. The newest ones are sealed until the end.")}</p>
        </div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !f.name.trim() || !f.casesPath.trim() || !f.instructions.trim()} onClick={create}>{t("Create workflow")}</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">{t("Name")}<input className="input" value={f.name} onChange={up("name")} placeholder="issue-triage" /></label>
        <label className="field">{t("Worker instructions")}<textarea className="textarea" rows={6} value={f.instructions} onChange={up("instructions")} placeholder={t("You label GitHub issues for this repository. Choose every label from the allowed list that applies.")} />
          <span className="small" style={{ fontWeight: 400 }}>{t("Saved as worker/CLAUDE.md. The tuner changes this one rule at a time.")}</span>
        </label>
      </section>
      <section className="card card--pad">
        <h2>{t("Labels")}</h2>
        <label className="field">{t("Cases file")}<div className="row" style={{ gap: 8 }}><input className="input mono" style={{ flex: 1 }} value={f.casesPath} onChange={up("casesPath")} placeholder="/path/to/cases.jsonl" /><ChooseButton kind="file" title={t("Choose the cases file (JSON Lines)")} onPick={(p) => setF({ ...f, casesPath: p })} /></div>
          <span className="small" style={{ fontWeight: 400 }}>{t("JSON Lines, one case per line:")}{" "}{`{"id": "452", "created": "2026-11-02", "input": "…", "label": …}`}</span>
        </label>
        <label className="field" style={{ maxWidth: 240 }}>{t("Holdout: newest cases sealed until the final check")}<input className="input" type="number" min={1} value={f.holdout} onChange={up("holdout")} />
        </label>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>{t("Score code")}</h2><span className="chip chip--lock">{t("{lock}Sealed", { lock: icons.lock })}</span></div>
        <textarea className="textarea mono" rows={9} value={f.scorePy} onChange={up("scorePy")} spellCheck={false} />
        <span className="small">{t("Plain Python 3.10+, no AI. Each finished run is scored once.")}</span>
      </section>
      <p className="small">{t("Labels, holdout cases and score code stay sealed in ~/Rinne/vault/")}{f.name.trim() || t("<name>")}{t("/. The worker never sees them.")}</p>
    </div></div>
  );
}

const TABS = [["run", t("Run")], ["rounds", t("Rounds")], ["runs", t("Every run")], ["rules", t("Failures & rules")], ["labels", t("Labels")], ["score", t("Score settings")], ["walls", t("Walls & proposals")], ["final", t("Final check")]] as const;

/** H2–H7 on one page, tabbed like the canvas "Rounds, rules and labels" board. */
export function WorkflowPage({ name, tab, onError }: { name: string; tab?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [files, setFiles] = useState<WorkflowFiles | null>(null);
  const live = useLive(name);
  const t = tab ?? "rounds";
  const reload = () => api.workflowRead(name).then(setFiles).catch((e) => onError(err(e)));
  useEffect(() => { reload(); }, [name]);
  useEffect(() => { if (live?.summary || live?.rounds.length) reload(); }, [live?.summary, live?.rounds.length]);
  if (!files) return <div className="main"><p className="sub">{tr("Loading…")}</p></div>;
  const s = live?.summary ?? files.summary;
  const running = !!live && !live.summary && !live.error;
  return (
    <div className="main">
      <nav aria-label={tr("Harness steps")} className="card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, padding: "8px 12px", whiteSpace: "nowrap", fontSize: 13 }}>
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
      {t === "labels" && <LabelsTab name={name} onError={onError} />}
      {t === "score" && <ScoreTab name={name} onError={onError} />}
      {t === "final" && <><Final summary={s} running={running} /><Versions name={name} onError={onError} /></>}
    </div>
  );
}

function Rounds({ name, files, running }: { name: string; files: WorkflowFiles; running: boolean }) {
  const live = useLive(name);
  const s = live?.summary ?? files.summary;
  const [cfg, setCfg] = useState({ rounds: 5, repeats: 3, parallel: 4, model: "haiku", tuner_model: "sonnet", review: false });
  const num = (k: "rounds" | "repeats" | "parallel") => (e: { target: { value: string } }) => setCfg({ ...cfg, [k]: Math.max(k === "rounds" ? 0 : 1, Number(e.target.value)) });
  const rounds = s?.rounds ?? live?.rounds ?? [];
  // A round that was not tested (wall, veto, no proposal) keeps the score it started from.
  const bars: { label: string; v: number; kind: string }[] = [];
  if (s) {
    let cur = s.baseline;
    bars.push({ label: t("Base"), v: cur, kind: "base" });
    for (const r of rounds) {
      if (r.verdict === "kept" && r.new != null) cur = r.new;
      else if (r.old != null) cur = r.old;
      bars.push({ label: `R${r.round}`, v: cur, kind: r.verdict === "kept" ? "kept" : "reverted" });
    }
  }
  const cases = Object.keys(files.baseline ?? {}).length;
  return (
    <>
      <header className="header">
        <div className="titles">
          <h1>{t("Rounds, rules and labels")}</h1>
          <p className="sub">{running ? t("Running · {x}{x2}", { x: live!.phase === "waiting for your review" ? t("needs you to review a change") : live!.phase, x2: live!.round ? t(" · round {round}", { round: live!.round }) : "" }) : s ? t("Score {fmt} after {count}, from {fmt2}.", { fmt: fmt(s.final_score), count: count(s.rounds.length, "round"), fmt2: fmt(s.baseline) }) : t("Not run yet. The first run measures the baseline, then the tuner proposes one change per round.")}</p>
        </div>
        <div className="actions">
          {running ? <button className="btn btn--secondary" onClick={() => stopLoop(name)}>{t("Stop")}</button>
            : <button className="btn btn--primary" onClick={() => startLoop(name, cfg)}>{s ? t("Run the loop again") : t("Run baseline and rounds")}</button>}
        </div>
      </header>
      {live?.error && <div className="card card--pad card--bad"><b>{t("The loop stopped")}</b><span className="small">{live.error}</span></div>}
      {running && live!.review && (
        <section className="card card--pad card--attn">
          <div className="row"><span className="eyebrow">{t("Round {round} · Needs you", { round: live!.review.round })}</span></div>
          <h2>{t("The tuner proposes one change")}</h2>
          <div className="trace">{live!.review.diff || t("(no diff)")}</div>
          <div className="grid2"><div className="stack" style={{ gap: 4 }}><b>{t("Reason")}</b><span className="small">{live!.review.reason || "—"}</span></div><div className="stack" style={{ gap: 4 }}><b>{t("Prediction")}</b><span className="small">{live!.review.predict || "—"}</span></div></div>
          <span className="row small" style={{ color: "var(--ok)" }}>{t("{check}Passed the walls: only worker/ changed, no tagged rule deleted, vault untouched.", { check: icons.check })}</span>
          <div className="row"><button className="btn btn--primary" onClick={() => answerReview(name, true)}>{t("Test old vs new")}</button><button className="btn btn--secondary" onClick={() => answerReview(name, false)}>{t("Veto")}</button><span className="small">{t("The score decides; a veto reverts it untested.")}</span></div>
        </section>
      )}
      {running && (
        <section className="card card--pad">
          <div className="row"><span className="dot live-dot" style={{ background: "var(--accent)" }} /><b style={{ fontWeight: 600 }}>{live!.phase}</b>
            <span className="small" style={{ marginLeft: "auto" }}>{live!.total ? t("{done} of {total} runs done", { done: live!.done, total: live!.total }) : "…"}</span></div>
          <div className="bar"><span style={{ width: `${live!.total ? (100 * live!.done) / live!.total : 0}%` }} /></div>
        </section>
      )}
      {!running && (
        <section className="card card--pad">
          <h2>{t("Loop settings")}</h2>
          <div className="row" style={{ flexWrap: "wrap", gap: 16 }}>
            <label className="field">{t("Rounds")}<input className="input" type="number" style={{ width: 96 }} value={cfg.rounds} onChange={num("rounds")} /></label>
            <label className="field">{t("Runs per case")}<input className="input" type="number" style={{ width: 96 }} value={cfg.repeats} onChange={num("repeats")} /></label>
            <label className="field">{t("At once")}<input className="input" type="number" style={{ width: 96 }} value={cfg.parallel} onChange={num("parallel")} /></label>
            <label className="field">{t("Worker model")}<select className="input" value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })}>{["haiku", "sonnet", "opus"].map((m) => <option key={m}>{m}</option>)}</select></label>
            <label className="field">{t("Tuner model")}<select className="input" value={cfg.tuner_model} onChange={(e) => setCfg({ ...cfg, tuner_model: e.target.value })}>{["sonnet", "opus", "haiku"].map((m) => <option key={m}>{m}</option>)}</select></label>
          </div>
          <label className="row" style={{ gap: 8, fontWeight: 500 }}><input type="checkbox" checked={cfg.review} onChange={(e) => setCfg({ ...cfg, review: e.target.checked })} />{t("Ask me before testing each change (you can veto it)")}</label>
          <span className="small">{t("About")}{" "}{cases ? cases * cfg.repeats * (1 + 2 * cfg.rounds) : t("cases × runs × (1 + 2 × rounds)")} {" "}{t("worker runs plus")}{" "}{count(cfg.rounds, "tuner call")}{t(", on your own Claude plan. The loop pauses nothing: it runs until done or stopped.")}</span>
        </section>
      )}
      {bars.length > 0 && (
        <section className="card card--pad">
          <div className="row"><h2>{t("Score by round")}</h2><span className="small">{t("Mean of each training case’s runs")}</span></div>
          <div role="img" aria-label={bars.map((b) => `${b.label} ${fmt(b.v)}`).join(", ")} style={{ display: "flex", alignItems: "flex-end", gap: 12, height: 160 }}>
            {bars.map((b) => (
              <div key={b.label} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                <span className="small">{fmt(b.v)}</span>
                <div style={{ width: "100%", maxWidth: 48, height: `${Math.max(2, b.v * 120)}px`, borderRadius: 6, background: b.kind === "kept" ? "var(--btn-bg)" : b.kind === "base" ? "var(--ink-4)" : "var(--line-strong)" }} />
                <span className="small">{b.label}</span>
              </div>
            ))}
          </div>
          <div className="row small"><span className="dot" style={{ background: "var(--btn-bg)" }} />{t("Kept")}<span className="dot" style={{ background: "var(--line-strong)" }} />{t("Reverted")}<span className="dot" style={{ background: "var(--ink-4)" }} />{t("Baseline")}</div>
        </section>
      )}
      {rounds.length > 0 && (
        <section className="card card--list">
          <div className="li"><h2>{t("Journal")}</h2><span className="small">{t("One change per round")}</span><span className="mono" style={{ marginLeft: "auto" }}>tuner/journal.md</span></div>
          {rounds.map((r) => (
            <div key={r.round} className="li" style={{ alignItems: "flex-start", padding: "16px", flexDirection: "column", gap: 6 }}>
              <div className="row" style={{ width: "100%" }}><b>{t("Round {round}", { round: r.round })}</b>{verdictChip(r.verdict)}
                {r.paired && <span className="small" style={{ marginLeft: "auto" }}>{fmt(r.old)} → {fmt(r.new)} · {fmtSigned(r.paired.gain)} · {range(r.paired)}</span>}</div>
              <span>{r.reason || "—"}</span>
              {r.predict && <span className="small">{t("Predicted: {predict}", { predict: r.predict })}</span>}
              {r.verdict.startsWith("wall") && <span className="small" style={{ color: "var(--danger)" }}>{r.verdict.slice(6)}</span>}
              {r.diff && <details><summary className="small" style={{ cursor: "pointer" }}>{t("The change")}</summary><div className="trace">{r.diff}</div></details>}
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
    if (files.baseline) out.push([t("Baseline"), files.baseline]);
    for (const r of files.rounds) if (r.scores) { out.push([t("R{round} old", { round: r.round }), r.scores.old]); out.push([t("R{round} new", { round: r.round }), r.scores.new]); }
    return out;
  }, [files]);
  const [sel, setSel] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  if (!sets.length) return <div className="empty"><h2 style={{ color: "var(--ink)" }}>{t("No runs yet")}</h2><p>{t("Run the baseline from the Rounds tab.")}</p></div>;
  const [label, batch] = sets[Math.min(sel, sets.length - 1)];
  const ids = Object.keys(batch).sort();
  const maxN = Math.max(...ids.map((id) => batch[id].length), 0);
  const color = (x: number) => (x >= 0.8 ? "var(--ok)" : x >= 0.7 ? "var(--ink)" : "var(--danger)");
  const total = ids.reduce((a, id) => a + batch[id].length, 0);
  return (
    <>
      <header className="header">
        <div className="titles"><h1>{t("Every run and its score")}</h1><p className="sub">{t("Each run checked by your score code. {count} in {label}; unscored runs are left out, never counted as 0.", { count: count(total, "scored run"), label: label })}</p></div>
        <div className="actions">
          <select className="input" value={sel} onChange={(e) => setSel(Number(e.target.value))}>{sets.map(([l], i) => <option key={l} value={i}>{l}</option>)}</select>
        </div>
      </header>
      <section className="card card--list">
        <table className="t">
          <thead><tr><th>{t("Case")}</th>{Array.from({ length: maxN }, (_, i) => <th key={i} className="num">{t("Run")}{" "}{i + 1}</th>)}<th className="num">{t("Mean")}</th><th>{t("Failed checks")}</th></tr></thead>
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
                    <td className="small">{failed.length ? failed.join(", ") : t("all checks passed")}</td>
                  </tr>
                  {open === id && (
                    <tr><td colSpan={maxN + 3}><div className="trace">{runs.map((r) => t("● run {x} · score {fmt}{x2}\n{output}", { x: r.n + 1, fmt: fmt(r.score), x2: r.failed.length ? ` · failed: ${r.failed.join(", ")}` : "", output: r.output })).join("\n\n")}</div></td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="small">{t("The tuner sees only the score and failed check names. Traces are in runs/<round>/<case>.<run>.jsonl.")}</p>
    </>
  );
}

function Rules({ name, files, onError, onSaved }: { name: string; files: WorkflowFiles; onError: (m: string) => void; onSaved: () => void }) {
  const [fail, setFail] = useState(files.failures);
  const [ins, setIns] = useState(files.instructions);
  const [rule, setRule] = useState("");
  const tags = [...files.failures.matchAll(/\(F(\d+)\)|^F(\d+)\b/gm)].map((m) => Number(m[1] ?? m[2]));
  const next = (tags.length ? Math.max(...tags) : 0) + 1;
  const save = (file: "failures" | "instructions", text: string) => api.workflowSave(name, file, text).then(onSaved).catch((e) => onError(failed(`save ${file}`, e)));
  async function addRule() {
    const f = `${fail.trimEnd()}\n- (F${next}) ${rule.trim()}\n`;
    setFail(f);
    setRule("");
    await save("failures", f);
  }
  return (
    <>
      <header className="header"><div className="titles"><h1>{t("Failures and rules")}</h1><p className="sub">{t("Each worker rule traces to a failure you logged (F) or a kept round. Tagged rules can be reworded by the tuner, never deleted.")}</p></div></header>
      <div className="grid2">
        <section className="card card--pad">
          <div className="row"><h2>{t("Failures you logged")}</h2><span className="mono" style={{ marginLeft: "auto" }}>failures.md</span></div>
          <textarea className="textarea mono" rows={12} value={fail} onChange={(e) => setFail(e.target.value)} />
          <div className="row">
            <input className="input" style={{ flex: 1 }} placeholder={t("About a kind of case, not one case")} value={rule} onChange={(e) => setRule(e.target.value)} />
            <button className="btn btn--secondary" disabled={!rule.trim()} onClick={addRule}>{t("Add as F{next}", { next: next })}</button>
          </div>
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} disabled={fail === files.failures} onClick={() => save("failures", fail)}>{t("Save failures")}</button>
        </section>
        <section className="card card--pad">
          <div className="row"><h2>{t("Worker rules")}</h2><span className="mono" style={{ marginLeft: "auto" }}>worker/CLAUDE.md</span></div>
          <textarea className="textarea mono" rows={16} value={ins} onChange={(e) => setIns(e.target.value)} />
          <button className="btn btn--secondary btn--sm" style={{ alignSelf: "flex-start" }} disabled={ins === files.instructions} onClick={() => save("instructions", ins)}>{t("Save worker rules")}</button>
        </section>
      </div>
    </>
  );
}

function Walls({ files }: { files: WorkflowFiles }) {
  const walls = [
    t("Changes only files in worker/ (and may append to tuner/proposals.md)"),
    t("Never changes the worker’s permission file: permissions are proposed, never granted"),
    t("Never deletes a tagged rule like (F2)"),
    t("Never touches the cases, the cache, the vault or the holdout"),
  ];
  return (
    <>
      <header className="header"><div className="titles"><h1>{t("Walls")}</h1><p className="sub">{t("A script checks every change. Crossing a wall discards it.")}</p></div></header>
      <section className="card card--list">
        {walls.map((w) => <div key={w} className="li"><span style={{ color: "var(--ok)", display: "inline-flex" }}>{icons.check}</span>{w}</div>)}
        <div className="li small">{t("Labels, holdout and score code stay in an encrypted vault. The worker sees none of it; the tuner sees scores and failed checks.")}</div>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>{t("Proposals waiting for you")}</h2><span className="mono" style={{ marginLeft: "auto" }}>tuner/proposals.md</span></div>
        <div className="trace">{files.proposals.trim() || t("None yet.")}</div>
        <span className="small">{t("To allow one, edit the worker’s permissions in worker/.claude/settings.json yourself. The tuner never can.")}</span>
      </section>
    </>
  );
}

function Final({ summary: s, running }: { summary: WorkflowFiles["summary"]; running: boolean }) {
  if (!s?.holdout) {
    return (
      <section className="card card--pad" style={{ alignItems: "flex-start" }}>
        <span className="eyebrow">{t("One-time check")}</span>
        <h1>{t("Test on the holdout")}</h1>
        <p className="sub">{t("The newest cases, sealed in the vault. Neither agent has seen them. The loop opens them once, after its last round, and only if a change was kept.")}</p>
        <div className="row" style={{ gap: 24 }}>
          <span>{t("Training score")}{" "}<b>{fmt(s?.final_score)}</b></span>
          <span>{s ? t("{count} · {length} kept", { count: count(s.rounds.length, "round"), length: s.rounds.filter((r) => r.verdict === "kept").length }) : t("No rounds yet")}</span>
        </div>
        <span className="row small" style={{ color: "var(--warn)" }}>{icons.lock}{running ? t("Runs at the end of the current loop.") : s ? t("No change was kept, so there was nothing to check.") : t("Opens once and can’t be undone.")}</span>
      </section>
    );
  }
  const h = s.holdout;
  const holds = h.lo > 0;
  return (
    <>
      <header className="header"><div className="titles"><h1>{holds ? t("The changes hold up") : t("The changes don’t hold up")}</h1><p className="sub">{holds ? t("The tuned worker beats the starting one on cases neither agent saw.") : t("On unseen cases the gain may be zero. The training gain may not carry over.")}</p></div></header>
      <section className={`card card--pad ${holds ? "card--ok" : "card--bad"}`}>
        <div className="row" style={{ gap: 32 }}>
          <div className="stack" style={{ gap: 4 }}><span className="small">{t("Holdout, before")}</span><b style={{ fontSize: 28 }}>{fmt(s.holdout_start)}</b></div>
          <div className="stack" style={{ gap: 4 }}><span className="small">{t("Holdout, after")}</span><b style={{ fontSize: 28 }}>{fmt(s.holdout_tuned)}</b></div>
          <span className={`chip ${holds ? "chip--ok" : "chip--danger"}`} style={{ marginLeft: "auto" }}>{holds ? t("Passes the keep rule") : t("Fails the keep rule")}</span>
        </div>
        <span className="small">{t("Gain {fmtSigned} · {range} · training {fmt} → {fmt2}. The holdout is now used up.", { fmtSigned: fmtSigned(h.gain), range: range(h), fmt: fmt(s.baseline), fmt2: fmt(s.final_score) })}</span>
      </section>
    </>
  );
}

/** W2 · Run a workflow by hand: an interactive session in one repo, started from workflow.md. */
function Run({ name, files, onError }: { name: string; files: WorkflowFiles; onError: (m: string) => void }) {
  
  const [inputs, setInputs] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [wss, setWss] = useState<WsInfo[]>([]);
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<{ slug: string; session: string; term: string; label: string } | null>(null);
  useEffect(() => { api.workflowInputs(name).then(setInputs).catch((e) => onError(err(e))); listWorkspaces().then((l) => { setWss(l); if (l[0]) setSlug(l[0].slug); }).catch(() => {}); }, [name]);
  async function run() {
    setBusy(true);
    try { const term = await api.workflowRun(name, slug, inputs.map((i) => [i, values[i] ?? ""])); setActive({ slug, session: term.split("--").slice(1).join("--"), term, label: inputs.map((i) => values[i]).join(", ") }); }
    catch (e) { onError(failed(`run ${name}`, e)); } finally { setBusy(false); }
  }
  if (active) return <Running name={name} run={active} onBack={() => setActive(null)} onError={onError} />;
  return (
    <>
      <header className="header">
        <div className="titles"><h1>{t("Run {name}", { name: name })}</h1><p className="sub">{t("Starts a session in its own copy of the repo. Steps that leave the copy wait for you in the Inbox.")}</p></div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !slug || inputs.some((i) => !values[i]?.trim())} onClick={run}>{t("Run workflow")}</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">{t("Repo")}{wss.length ? <select className="input" value={slug} onChange={(e) => setSlug(e.target.value)}>{wss.map((w) => <option key={w.slug} value={w.slug}>{w.slug} · {w.repo}</option>)}</select>
            : <span className="small" style={{ fontWeight: 400 }}>{t("Add a repo in Sessions first.")}</span>}
        </label>
        {inputs.map((i) => <label key={i} className="field">{i}<input className="input" value={values[i] ?? ""} onChange={(e) => setValues({ ...values, [i]: e.target.value })} /></label>)}
        {inputs.length === 0 && <span className="small">{t("This workflow has no inputs.")}</span>}
      </section>
      <section className="card card--pad"><div className="row"><h2>{t("The workflow")}</h2><span className="mono" style={{ marginLeft: "auto" }}>workflow.md</span></div><div className="trace">{files.workflow}</div></section>
    </>
  );
}

/** H1 for a workflow saved from a session: add labelled cases + score code, sealed once. */
function AddCases({ name, onError, onDone }: { name: string; onError: (m: string) => void; onDone: () => void }) {
  const [f, setF] = useState({ scorePy: SCORE_TEMPLATE, casesPath: "", holdout: 20 });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api.workflowAddCases({ name, ...f }); onDone(); } catch (e) { onError(failed(t("seal the cases"), e)); } finally { setBusy(false); }
  }
  return (
    <>
      <header className="header">
        <div className="titles"><h1>{t("Show it what good looks like")}</h1><p className="sub">{t("Past cases with the right answers. The newest are sealed until the final check.")}</p></div>
        <div className="actions"><button className="btn btn--primary" disabled={busy || !f.casesPath.trim()} onClick={save}>{t("Seal cases")}</button></div>
      </header>
      <section className="card card--pad">
        <label className="field">{t("Cases file")}<div className="row" style={{ gap: 8 }}><input className="input mono" style={{ flex: 1 }} value={f.casesPath} onChange={(e) => setF({ ...f, casesPath: e.target.value })} placeholder="/path/to/cases.jsonl" /><ChooseButton kind="file" title={t("Choose the cases file (JSON Lines)")} onPick={(p) => setF({ ...f, casesPath: p })} /></div>
          <span className="small" style={{ fontWeight: 400 }}>{t("JSON Lines, one case per line:")}{" "}{`{"id", "created", "input", "label"}`}</span></label>
        <label className="field" style={{ maxWidth: 240 }}>{t("Holdout: newest cases sealed until the final check")}<input className="input" type="number" min={1} value={f.holdout} onChange={(e) => setF({ ...f, holdout: Number(e.target.value) })} /></label>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>{t("Score code")}</h2><span className="chip chip--lock">{t("{lock}Sealed", { lock: icons.lock })}</span></div>
        <textarea className="textarea mono" rows={9} value={f.scorePy} onChange={(e) => setF({ ...f, scorePy: e.target.value })} spellCheck={false} />
      </section>
      <p className="small">{t("Labels, holdout cases and score code stay sealed in ~/Rinne/vault/{name}/. The worker never sees them.", { name: name })}</p>
    </>
  );
}

function OverviewCard() {
  const go = useNav();
  const [o, setO] = useState<Overview | null>(null);
  useEffect(() => { api.overview().then(setO).catch(() => {}); }, []);
  if (!o || (!o.patterns.length && !o.latest.length)) return null;
  return (
    <div className="grid2">
      <section className="card card--pad">
        <div className="stack" style={{ gap: 4 }}><h2>{t("Patterns across workflows")}</h2><span className="small">{t("Checks that fail most in each workflow’s latest runs. Counted by code; the tuner sees these names, never labels.")}</span></div>
        {o.patterns.slice(0, 5).map(([check, wfs, n]) => (
          <div key={check} className="row"><b style={{ flex: 1 }}>{check}</b><span className="small">{count(n, "failed run")} · {wfs.join(", ")}</span></div>
        ))}
        {!o.patterns.length && <span className="small">{t("No failed checks yet.")}</span>}
      </section>
      <section className="card card--pad">
        <h2>{t("Latest rounds")}</h2>
        {o.latest.map(([wf, r, v, why]) => (
          <a key={wf + r} className="row" onClick={() => go({ page: "workflow", name: wf })} style={{ textDecoration: "none", color: "var(--ink)" }}>
            <span className="mono" style={{ minWidth: 120 }}>{t("{wf} · R{r}", { wf: wf, r: r })}</span><span className="small" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{why}</span>{verdictChip(v)}
          </a>
        ))}
      </section>
    </div>
  );
}

function LabelsTab({ name, onError }: { name: string; onError: (m: string) => void }) {
  const [l, setL] = useState<Labels | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [path, setPath] = useState("");
  const load = () => api.labels(name).then(setL).catch((e) => onError(err(e)));
  useEffect(() => { load(); }, [name]);
  async function save(id: string) {
    try { await api.setLabel(name, id, JSON.parse(edit[id])); const { [id]: _, ...rest } = edit; setEdit(rest); load(); }
    catch (e) { onError(e instanceof SyntaxError ? "A label must be valid JSON, like \"bug\" or [\"bug\", \"docs\"]." : err(e)); }
  }
  async function add() { try { const n = await api.addTraining(name, path.trim()); setPath(""); onError(""); load(); alertOk(n); } catch (e) { onError(err(e)); } }
  const [added, setAdded] = useState(0);
  const alertOk = (n: number) => setAdded(n);
  if (!l) return <p className="sub">{t("Loading…")}</p>;
  return (
    <>
      <header className="header"><div className="titles"><h1>{t("Your labels")}</h1><p className="sub">{t("The right answers for each training case. Encrypted in the vault; the agents never see them. A change applies from the next run.")}</p></div></header>
      <section className="card card--list">
        <table className="t">
          <thead><tr><th>{t("Case")}</th><th>{t("Input")}</th><th>{t("Label")}</th><th /></tr></thead>
          <tbody>
            {l.training.map((r) => (
              <tr key={r.id}>
                <td className="mono" style={{ color: "var(--ink)" }}>{r.id}</td>
                <td className="small" style={{ maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.input}>{r.input}</td>
                <td>{r.id in edit ? <input className="input mono" style={{ width: 240 }} value={edit[r.id]} onChange={(e) => setEdit({ ...edit, [r.id]: e.target.value })} /> : <span className="mono" style={{ color: "var(--ink)" }}>{JSON.stringify(r.label)}</span>}</td>
                <td>{r.id in edit ? <button className="btn btn--secondary btn--sm" onClick={() => save(r.id)}>{t("Save")}</button> : <button className="btn btn--ghost btn--sm" onClick={() => setEdit({ ...edit, [r.id]: JSON.stringify(r.label) })}>{t("Edit")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card card--pad">
        <div className="row"><h2>{t("Holdout")}</h2><span className="chip chip--lock">{icons.lock}{l.holdout_used ? t("Used") : t("Sealed")}</span></div>
        <span className="small">{l.holdout_count} {" "}{t("newest cases, sealed until the final check")}{l.holdout_used ? t(" — already opened once and now used up.") : t(". Their labels can’t be seen or changed.")}</span>
      </section>
      <section className="card card--pad">
        <h2>{t("Label more cases")}</h2>
        <div className="row"><input className="input mono" style={{ flex: 1 }} placeholder="/path/to/more-cases.jsonl" value={path} onChange={(e) => setPath(e.target.value)} /><button className="btn btn--secondary" disabled={!path.trim()} onClick={add}>{t("Add to training")}</button></div>
        <span className="small">{added ? t("Added {added} cases. They join the training cases next round.", { added: added }) : t("Same JSON Lines format. New cases join training; the holdout never grows.")}</span>
      </section>
    </>
  );
}

function ScoreTab({ name, onError }: { name: string; onError: (m: string) => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [orig, setOrig] = useState("");
  useEffect(() => { api.scoreCode(name).then((c) => { setCode(c); setOrig(c); }).catch((e) => onError(err(e))); }, [name]);
  return (
    <>
      <header className="header">
        <div className="titles"><h1>{t("Score")}</h1><p className="sub">{t("How your labels become one number per case. Plain Python; each finished run is scored once, so a change applies from the next run.")}</p></div>
        <div className="actions"><button className="btn btn--primary" disabled={code == null || code === orig} onClick={() => api.setScoreCode(name, code!).then(() => setOrig(code!)).catch((e) => onError(err(e)))}>{t("Save score code")}</button></div>
      </header>
      <section className="card card--pad">
        <div className="row"><h2>score.py</h2><span className="chip chip--lock">{t("{lock}Sealed in the vault", { lock: icons.lock })}</span></div>
        <textarea className="textarea mono" rows={18} value={code ?? "Loading…"} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
        <span className="small">{t("Return")}{" "}{"{"}"score": 0–1, "failed": [check names]{"}"}{t(". Weights live here, e.g. 0.8 × labels + 0.2 × no invented labels.")}</span>
      </section>
      <section className="card card--pad">
        <h2>{t("Keep rule")}</h2>
        <span className="small">{t("Old and new run side by side on the same cases. A change stays only if the likely range of its gain is above zero, it beats the noise of the baseline, and it doesn’t leave more runs unscored. Runs per case is set in the loop settings on the Rounds tab.")}</span>
      </section>
    </>
  );
}

function Versions({ name, onError }: { name: string; onError: (m: string) => void }) {
  const [v, setV] = useState<Version[]>([]);
  const [using, setUsing] = useState("");
  const load = () => api.versions(name).then(setV).catch((e) => onError(err(e)));
  useEffect(() => { load(); }, [name]);
  if (!v.length) return null;
  return (
    <section className="card card--list">
      <div className="li" style={{ flexDirection: "column", alignItems: "flex-start", padding: 16, gap: 4 }}><h2>{t("Go live")}</h2><span className="small">{t("Hand runs use the worker as it is now. Steps that leave the copy still wait for your approval. Roll back to any version.")}</span></div>
      {v.map((x, i) => (
        <div key={x.name} className="li">
          <b style={{ minWidth: 40 }}>{x.name}</b>
          <span className="small" style={{ flex: 1 }}>{i === 0 ? t("Before the first loop") : t("After loop {i}", { i: i })} · {x.when.slice(0, 16).replace("T", " ")} · <span className="mono">{x.commit}</span></span>
          {using === x.name ? <span className="chip chip--ok">{t("In use")}</span>
            : <button className="btn btn--secondary btn--sm" onClick={() => api.useVersion(name, x.name).then(() => setUsing(x.name)).catch((e) => onError(err(e)))}>{t("Use {name}", { name: x.name })}</button>}
        </div>
      ))}
      {using && <div className="li small">{t("Now using {using}.", { using: using })}</div>}
    </section>
  );
}

/** W2 + W3: a hand run's progress, then your review of its result. */
function Running({ name, run, onBack, onError }: { name: string; run: { slug: string; session: string; term: string; label: string }; onBack: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [p, setP] = useState<{ steps: string[]; step: number; last: string; state: string | null; activity: string | null } | null>(null);
  const [notRight, setNotRight] = useState(false);
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    const tick = () => api.progress(name, run.slug, run.session).then(setP).catch(() => {});
    tick();
    const t = setInterval(tick, 2500);
    return () => clearInterval(t);
  }, [name, run.session]);
  const done = !!p && (p.activity === "done" || p.state === "finished");
  const pct = p && p.steps.length ? Math.min(100, Math.round((100 * Math.max(0, p.step - (done ? 0 : 1))) / p.steps.length)) : 0;
  const feedback = (good: boolean) => api.feedback(name, good, note, run.session).then((m) => { setSaved(m); setNotRight(false); }).catch((e) => onError(err(e)));
  return (
    <>
      <a className="small" onClick={onBack} style={{ textDecoration: "none" }}>{name} · {run.label || run.session}</a>
      <section className="card card--pad" role={p?.state === "lost" ? "alert" : undefined}>
        <h1>{p?.state === "lost" ? t("Stopped") : done ? t("Review the result for {x}", { x: run.label || run.session }) : t("Running {name}…", { name: name })}</h1>
        <p className="sub">{done ? t("Nothing leaves its own copy until you approve it in the Inbox.") : t("It shows up in Needs you when it is ready or needs your approval.")}</p>
        {!done && <div className="bar" role="progressbar" aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>}
        <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 6 }}>
          {(p?.steps ?? []).map((s, i) => {
            const n = i + 1, isDone = done ? n <= Math.max(p!.step, done ? p!.steps.length : 0) : n < (p?.step ?? 0), cur = !done && n === p?.step;
            return <li key={i} style={{ color: isDone || cur ? "var(--ink)" : "var(--ink-4)", fontWeight: cur ? 600 : 500 }}>{isDone ? "✓ " : ""}{s}{cur ? "…" : ""}</li>;
          })}
        </ol>
        <div className="row"><button className="btn btn--secondary btn--sm" onClick={() => go({ page: "sessions", session: run.term })}>{t("Open the session")}</button>
          {!done && <button className="btn btn--ghost btn--sm" onClick={() => invoke("session_write", { id: run.term, data: "\u001b" }).catch(() => {})}>{t("Stop")}</button>}</div>
      </section>
      {done && (
        <>
          <section className="card card--pad"><h2>{t("Result")}</h2><div className="trace">{p!.last || t("(no text answer)")}</div></section>
          {saved ? <p className="small" style={{ color: "var(--ok)" }}>{saved}</p> : notRight ? (
            <section className="card card--pad">
              <h2>{t("What’s not right?")}</h2>
              <textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("e.g. #401 is a duplicate; it shows the same error")} />
              <span className="small">{t("Your note also improves the rules: it is logged as a failure the tuner must address.")}</span>
              <div className="row"><button className="btn btn--ghost" onClick={() => setNotRight(false)}>{t("Back")}</button><button className="btn btn--primary" disabled={!note.trim()} onClick={() => feedback(false)}>{t("Log it")}</button></div>
            </section>
          ) : (
            <div className="row"><button className="btn btn--primary" onClick={() => feedback(true)}>{t("Looks good")}</button><button className="btn btn--secondary" onClick={() => setNotRight(true)}>{t("Not right")}</button></div>
          )}
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (!ask.trim()) return; invoke("session_write", { id: run.term, data: ask.trim() + "\r" }).then(() => setAsk("")).catch((x) => onError(String(x))); }}>
            <input className="input" style={{ flex: 1 }} value={ask} onChange={(e) => setAsk(e.target.value)} placeholder={t("Ask for a change, e.g. “also add the performance label”")} />
            <button className="btn btn--secondary">{t("Send")}</button>
          </form>
        </>
      )}
    </>
  );
}
