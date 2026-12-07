// The Harness page: your jobs. With none yet, how a job gets better (one worked example, drawn) and the ways to start.
import { CSSProperties, Fragment, useEffect, useState } from "react";
import { t } from "../../i18n";
import { api, failed, WorkflowInfo } from "../../api";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { since } from "../../status";
import { discarded, Draft, DraftInfo, hx, Overview, tallyText } from "./hx";
import { Spark } from "./Job";
import { PracticeDialog } from "./Setup";
import { finalText } from "./words";

/** One go at every example: a filled dot is a right answer, a ring a miss. `at` (ms) is when its dots start to appear. */
function Tries({ marks, at, kept }: { marks: string; at: number; kept?: boolean }) {
  const right = [...marks].filter((m) => m === "1").length;
  return (
    <div className={`hx-tries${kept ? " hx-later" : ""}`} style={{ "--d": `${at}ms` } as CSSProperties}>
      <span aria-hidden>{[...marks].map((m, k) => <i key={k} data-miss={m === "0" || undefined} style={{ "--k": k } as CSSProperties} />)}</span>
      <b>{t("{right} of {of} right", { right, of: marks.length })}</b>
      {kept && <span className="chip chip--ok hx-later" style={{ "--d": `${at + 800}ms` } as CSSProperties}>{t("Kept")}</span>}
    </div>
  );
}

/** How it works, in plain pictures (Simple) or as it is built (Technical): files, the steps of a practice, the calls. */
function HowItWorks() {
  const [tech, setTech] = useState(false);
  return (
    <section className="card hx-how" aria-labelledby="hx-how">
      <div className="hx-howhead">
        <h2 id="hx-how">{t("How it works")}</h2>
        <div className="seg" role="tablist" aria-label={t("How it works")}>
          <button role="tab" aria-selected={!tech} aria-controls="hx-howbody" onClick={() => setTech(false)}>{t("Simple")}</button>
          <button role="tab" aria-selected={tech} aria-controls="hx-howbody" onClick={() => setTech(true)}>{t("Technical")}</button>
        </div>
      </div>
      <div id="hx-howbody" role="tabpanel">{tech ? <Inside /> : <Pictures />}</div>
    </section>
  );
}

const code = (s: string) => <code className="hx-code">{s}</code>;

/** For developers: where a job lives on disk, what one practice does step by step, and how Claude is called.
 * Facts from core/src: workflow.rs (files), vault.rs (sealing), looprun.rs (steps), stats.rs (keep rule), runner.rs. */
function Inside() {
  const files: [string, string][] = [
    ["workflow.md", t("The job, for the sessions and bots you let run it")],
    ["worker/CLAUDE.md", t("The instructions: the only thing the coach changes")],
    ["worker/.claude/settings.json", t("What Claude may do on a try. The coach cannot touch it.")],
    ["cases/<id>.json", t("Example inputs, without the answers")],
    ["failures.md", t("Rules from your corrections, tagged F1, F2…")],
    ["tuner/journal.md", t("Every idea the coach tried, and what came of it")],
    ["runs/<n>/", t("Each try's trace (stream-json) and score")],
  ];
  const sealed: [string, string][] = [
    ["labels.enc", t("The right answers")],
    ["holdout.enc", t("The set-aside examples")],
    ["score.py.enc", t("The check: Python, or a rubric Claude grades with")],
  ];
  const who = { claude: <span className="chip chip--warn">Claude</span>, code: <span className="chip chip--neutral">{t("Code")}</span>, you: <span className="chip chip--lock">{t("You")}</span> };
  const steps: { who: keyof typeof who; title: string; text: string; out?: string }[] = [
    { who: "claude", title: t("Measure the start"), text: t("Every example runs 3 times on the current instructions, each try in a fresh copy of the instructions folder. The sealed check scores each answer; a try with no answer is left out, never counted as 0. How much the 3 tries differ is the noise."), out: "runs/0-baseline/scores.json" },
    { who: "claude", title: t("The coach changes one rule"), text: t("It reads a report of the worst misses, your corrections and its journal, edits one rule, and says why and what it expects. It never sees the right answers."), out: "runs/<n>/report.md → worker/CLAUDE.md" },
    { who: "code", title: t("Safety rules"), text: t("The change is undone at once if it touched the permission file, anything outside the instructions, the sealed files, or deleted a rule from your corrections.") },
    { who: "you", title: t("You look first"), text: t("With Ask me before each change on, you see the diff, then test it or skip it. It is on for your first job.") },
    { who: "claude", title: t("Old against new"), text: t("Both versions answer every example 3 times. The gain is paired per example, with a bootstrap 95 % range from 4,000 resamples."), out: "runs/<n>/{old,new}/scores.json" },
    { who: "code", title: t("Keep or undo"), text: t("Kept only if the gain is at least twice the noise, the low end of the range is above zero, at least 3 examples compare, and no more tries come back empty. Kept is a git commit; anything else is undone."), out: "gain ≥ 2σ  &&  low > 0  →  git commit" },
    { who: "claude", title: t("Final check"), text: t("The first time a change is kept, the set-aside examples are decrypted, once. The starting and the tuned instructions both answer them, and you see both scores."), out: "holdout.enc → holdout.used" },
  ];
  const again = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.35-5.65" /><path d="M20 4v4.5h-4.5" /></svg>;
  return (
    <div className="hx-inside">
      <div className="hx-files">
        <h3>{t("Where it lives")}</h3>
        <dl className="hx-tree">
          <dt className="hx-root">~/Rinne/workflows/&lt;job&gt;/</dt><dd>{t("A git repo of its own: each kept change is a commit")}</dd>
          {files.map(([p, n]) => <Fragment key={p}><dt>{p}</dt><dd>{n}</dd></Fragment>)}
        </dl>
        <div className="hx-sealed">
          <span className="hx-sealhead">{icons.lock}<code>~/Rinne/vault/&lt;job&gt;/</code></span>
          <span className="small">{t("Sealed with AES-256-GCM. The key is a file only you can read, and agents are refused it.")}</span>
          <dl className="hx-tree">{sealed.map(([p, n]) => <Fragment key={p}><dt>{p}</dt><dd>{n}</dd></Fragment>)}</dl>
        </div>
      </div>
      <div className="hx-steps">
        <h3>{t("One practice, step by step")}</h3>
        <span className="small">{t("Only the tries and the coach call Claude. Everything else is plain code on your Mac.")}</span>
        <ol className="hx-seq">
          {steps.map((s, i) => (
            <Fragment key={i}>
              <li data-again={(i >= 1 && i <= 5) || undefined}>
                <span className="hx-n" aria-hidden>{i + 1}</span>
                <div className="hx-stepbody">
                  <span className="hx-steptitle"><b>{s.title}</b>{who[s.who]}</span>
                  <span className="small">{s.text}</span>
                  {s.out && code(s.out)}
                </div>
              </li>
              {i === 5 && <li className="hx-againnote">{again}<span>{t("Steps 2 to 6 repeat once per practice: 1, 3 or 5 times.")}</span></li>}
            </Fragment>
          ))}
        </ol>
      </div>
      <div className="hx-calls">
        <b>{t("Every Claude call")}</b>
        <span className="hx-flags">{["claude -p", "--permission-mode dontAsk", "--setting-sources \"\"", "--strict-mcp-config", "--no-session-persistence", "--output-format stream-json"].map((f) => <Fragment key={f}>{code(f)}</Fragment>)}</span>
        <span className="small">{t("It runs on your own Claude Code sign-in, without your settings or MCP servers, and with only the tools it is given. A try may write only in {a}; the coach may edit only {b}.", { a: code("scratch/"), b: code("worker/") })}</span>
      </div>
    </div>
  );
}

/** Examples → it practises (try, coach, try again, kept) → the check on the examples kept aside. Sample issues. */
function Pictures() {
  const examples: [string, string][] = [[t("Search finds nothing for café"), "bug"], [t("The README still says Node 16"), "docs"], [t("Add dark mode to settings"), "feature"]];
  return (
      <div className="hx-flow">
        <div className="hx-stage">
          <b>{t("You give examples")}</b>
          <span className="small">{t("Each one is a task and the answer you want.")}</span>
          <ul className="hx-exs">
            {examples.map(([task, tag]) => <li key={tag}><span>{task}</span><span className="chip chip--neutral">{tag}</span></li>)}
            <li className="hx-aside">{icons.lock}<span>{t("Export to CSV loses the header")}</span><span className="chip chip--neutral">bug</span></li>
          </ul>
          <span className="small">{t("A few are kept aside, unseen, for the end.")}</span>
        </div>
        <span className="hx-to" aria-hidden>{icons.arrow}</span>
        <div className="hx-stage">
          <b>{t("It practises")}</b>
          <span className="small">{t("Claude tries every example. Rinne checks each answer against yours.")}</span>
          <Tries marks="11010110" at={250} />
          <p className="hx-idea hx-later" style={{ "--d": "1000ms" } as CSSProperties}>{t("The coach suggests: {reason}", { reason: t("Use bug only when something is broken.") })}</p>
          <Tries marks="11110111" at={1500} kept />
          <span className="small">{t("A change that does not make more answers right is undone. It goes again as many times as you choose.")}</span>
        </div>
        <span className="hx-to" aria-hidden>{icons.arrow}</span>
        <div className="hx-stage">
          <b>{t("It proves it")}</b>
          <span className="small">{t("Last, it tries the examples kept aside. If those come out better too, it learned the job and not your answers.")}</span>
          <p className="hx-final hx-later" style={{ "--d": "2600ms" } as CSSProperties}>{icons.check}<span>{finalText({ right: 3, of: 4, before_right: 2 }, true)}</span></p>
          <span className="small">{t("Then run it on a schedule, in a flow, or let sessions and bots use it.")}</span>
        </div>
      </div>
  );
}

/** The sample run first (all four questions come filled in), then a chat you already had, then from nothing. */
function WaysToStart() {
  const go = useNav();
  const four = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M9 6h11M9 10h7M9 14h11M9 18h7" /><circle cx="5" cy="6" r=".6" fill="currentColor" /><circle cx="5" cy="10" r=".6" fill="currentColor" /><circle cx="5" cy="14" r=".6" fill="currentColor" /><circle cx="5" cy="18" r=".6" fill="currentColor" /></svg>;
  return (
    <section className="card hx-begin" aria-label={t("Start your first job")}>
      <div className="hx-sample">
        <h2>{t("See it work first")}</h2>
        <p>{t("20 sample GitHub issues, each with the tags a person chose. Every question comes filled in: you look it over and start.")}</p>
        <span className="hx-meta">{icons.clock}{t("About 15 minutes, on your Claude plan")}</span>
        <button className="btn btn--primary" onClick={() => go({ page: "newworkflow", template: "issues" })}>{t("Try it with 20 sample issues")}</button>
      </div>
      <ul className="hx-others">
        <li>
          <span className="hx-tile">{icons.rinne}</span>
          <b>{t("From a chat you already had")}</b>
          <span className="small">{t("In a session or a bot chat, press {mark} Convert into Harness job and tick the replies that show the job. Rinne writes it; you fill in only what it could not tell.", { mark: <span className="hx-inline">{icons.rinne}</span> })}</span>
          <button className="btn btn--secondary btn--sm" onClick={() => go({ page: "sessions" })}>{t("Open Sessions")}</button>
        </li>
        <li>
          <span className="hx-tile">{four}</span>
          <b>{t("Set it up yourself")}</b>
          <span className="small">{t("Setting up is four questions: the job, some examples, how to judge an answer, and how much to practise.")}</span>
          <button className="btn btn--secondary btn--sm" onClick={() => go({ page: "newworkflow" })}>{t("Set up your own job")}</button>
        </li>
      </ul>
    </section>
  );
}

export function HarnessHome({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [list, setList] = useState<WorkflowInfo[] | null>(null);
  const [views, setViews] = useState<Record<string, Overview | null>>({});
  const [drafts, setDrafts] = useState<DraftInfo[]>([]);
  const [picking, setPicking] = useState("");
  /** The draft discarded last, until Undo or ~10 s; Discard setup on the setup page hands it over in `discarded`. */
  const [undo, setUndo] = useState<Draft | null>(() => { const d = discarded.draft; discarded.draft = null; return d; });
  useEffect(() => { if (!undo) return; const h = setTimeout(() => setUndo(null), 10000); return () => clearTimeout(h); }, [undo]);
  async function discard(name: string) {
    try {
      const full = await hx.draftGet(name);
      await hx.draftDelete(name);
      setDrafts((l) => l.filter((x) => x.name !== name));
      setUndo(full);
    } catch (e) { onError(failed(t("discard {name}", { name }), e)); }
  }
  async function restore(d: Draft) {
    setUndo(null);
    try {
      await hx.draftSave(d);
      setDrafts((l) => [{ name: d.name, job: d.job, step: d.step, updated_ms: Date.now() }, ...l.filter((x) => x.name !== d.name)]);
    } catch (e) { onError(failed(t("put {name} back", { name: d.name }), e)); }
  }
  useEffect(() => {
    api.workflowList().then((l) => {
      setList(l);
      for (const w of l) hx.overview(w.name).then((o) => setViews((v) => ({ ...v, [w.name]: o }))).catch(() => setViews((v) => ({ ...v, [w.name]: null })));
    }).catch((e) => onError(failed(t("list your jobs"), e)));
    hx.drafts().then((l) => setDrafts([...l].sort((a, b) => b.updated_ms - a.updated_ms))).catch(() => {});
  }, []);
  return (
    <div className="main hx-home">
      <header className="header">
        <div className="titles">
          <h1>{t("Harness")}</h1>
          {list?.length === 0 && <p className="sub hx-lede">{t("Teach Claude a job you repeat. It practises on your examples and keeps only the changes that make its answers better.")}</p>}
        </div>
        {!!list?.length && <div className="actions"><button className="btn btn--primary" onClick={() => go({ page: "newworkflow" })}>{t("{plus}New job", { plus: icons.plus })}</button></div>}
      </header>
      {undo && (
        <section className="card hx-draft" role="status" style={{ borderColor: "var(--line)" }}>
          <span className="small" style={{ flex: 1 }}>{t("Discarded {name}.", { name: undo.name })}</span>
          <button className="btn btn--secondary btn--sm" onClick={() => restore(undo)}>{t("Undo")}</button>
        </section>
      )}
      {drafts.map((draft) => (
        <section key={draft.name} className="card hx-draft">
          <span className="stack" style={{ gap: 2, flex: 1, minWidth: 0 }}><b>{t("Not finished: {name}", { name: draft.name })}</b><span className="small">{draft.job || t("You started setting this job up. It is saved as a draft.")}{" · "}{t("changed {when} ago", { when: since(draft.updated_ms) })}</span></span>
          <button className="btn btn--ghost btn--sm" aria-label={t("Discard {name}", { name: draft.name })} onClick={() => discard(draft.name)}>{t("Discard")}</button>
          <button className="btn btn--secondary btn--sm" aria-label={t("Continue setting up {name}", { name: draft.name })} onClick={() => go({ page: "newworkflow", draft: draft.name, step: draft.step })}>{t("Continue setting up")}</button>
        </section>
      ))}
      {list?.length === 0 && <div className="hx-empty"><HowItWorks /><WaysToStart /></div>}
      {!!list?.length && (
        <ul className="hx-cards" aria-label={t("Your jobs")}>
          {list.map((w) => {
            const o = views[w.name], title = o?.name || w.title || w.name, running = w.running || o?.running, tried = !!o?.now.of;
            const state = running ? t("Practising now") : !w.has_cases ? t("Needs examples") : o?.last_ms && tried ? t("practised {when} ago", { when: since(o.last_ms) }) : null;
            const start = () => setPicking(w.name);
            return (
              <li key={w.name} className="card hx-card">
                <a href="#" className="hx-cardname" onClick={(e) => { e.preventDefault(); go({ page: "workflow", name: w.name }); }}>{title}</a>
                {o?.job && <span className="small hx-clip2">{o.job}</span>}
                <div className="row" style={{ alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
                  {tried ? <span className="hx-mid">{tallyText(o!.now, o!.binary)}</span> : o && w.has_cases && !running && <span className="small">{t("Not practised yet")}</span>}
                  {o && <Spark points={o.history.map((h) => h.pct)} label={t("How often it was right, from first to now")} />}
                </div>
                <div className="row" style={{ marginTop: "auto", gap: 8 }}>
                  {state && <span className={`chip ${running ? "chip--warn" : "chip--neutral"}`}>{state}</span>}
                  {o && !tried && !running && w.has_cases
                    ? <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} aria-label={t("Start practising {name}", { name: title })} onClick={start}>{t("Start practising")}</button>
                    : <button className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} aria-label={t("Use {name}", { name: title })} onClick={() => go({ page: "workflow", name: w.name, tab: "use" })}>{t("Use it")}</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {picking && views[picking] && <PracticeDialog name={picking} o={views[picking]!} onClose={() => setPicking("")} onStarted={() => go({ page: "workflow", name: picking })} onError={onError} />}
    </div>
  );
}
