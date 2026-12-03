// The Harness page: what it is, in three pictures, and your jobs.
import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { api, failed, WorkflowInfo } from "../../api";
import { useNav } from "../../shell/nav";
import { icons } from "../../shell/Shell";
import { since } from "../../status";
import { discarded, Draft, DraftInfo, hx, Overview, tallyText } from "./hx";
import { Spark } from "./Job";
import { PracticeDialog } from "./Setup";


/** Examples → Try & check → Keep what helps, drawn simply. */
function Explainer() {
  const P = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  const steps = [
    { title: t("Examples"), text: t("You show it the job done right."), pic: <svg viewBox="0 0 64 48" aria-hidden><rect x="14" y="6" width="36" height="30" rx="4" {...P} opacity=".35" /><rect x="10" y="10" width="36" height="30" rx="4" {...P} opacity=".6" /><rect x="6" y="14" width="36" height="30" rx="4" {...P} fill="var(--surface)" /><path d="M12 24h18M12 30h12" {...P} /><path d="M30 34l3 3 6-6" {...P} stroke="var(--ok)" /></svg> },
    { title: t("Try & check"), text: t("Claude tries each one. Rinne checks every answer."), pic: <svg viewBox="0 0 64 48" aria-hidden><rect x="4" y="10" width="26" height="28" rx="4" {...P} /><path d="M10 20h14M10 26h10" {...P} /><path d="M34 24h8M39 20l4 4-4 4" {...P} /><circle cx="52" cy="17" r="5" {...P} stroke="var(--ok)" /><path d="M49.5 17l2 2 3-3.5" {...P} stroke="var(--ok)" /><circle cx="52" cy="33" r="5" {...P} stroke="var(--danger-dot)" /><path d="M50 31l4 4M54 31l-4 4" {...P} stroke="var(--danger-dot)" /></svg> },
    { title: t("Keep what helps"), text: t("Small changes stay only when more answers come out right."), pic: <svg viewBox="0 0 64 48" aria-hidden><path d="M6 42h52" {...P} opacity=".4" /><path d="M8 36l12-6 10 3 12-12 14-7" {...P} /><circle cx="42" cy="21" r="3.5" fill="var(--accent)" stroke="none" /><circle cx="56" cy="14" r="3.5" fill="var(--accent)" stroke="none" /><path d="M24 22l6 6M30 22l-6 6" {...P} opacity=".45" /></svg> },
  ];
  return (
    <ol className="hx-explain" aria-label={t("How it works")}>
      {steps.map((s, i) => (
        <li key={i}>
          <span className="hx-pic">{s.pic}</span>
          <span className="stack" style={{ gap: 2 }}><b>{s.title}</b><span className="small">{s.text}</span></span>
          {i < 2 && <span className="hx-arrow" aria-hidden>{icons.arrow}</span>}
        </li>
      ))}
    </ol>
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
          <p className="sub hx-lede">{t("Teach Claude a job you repeat, and let it get better on its own. You give examples of the job done right. Rinne writes instructions, tries them on your examples, and keeps only the small changes that make the answers better. A few examples are kept aside to check, at the end, that it really improved and did not just learn your examples by heart.")}</p>
        </div>
        {!!list?.length && <div className="actions"><button className="btn btn--primary" onClick={() => go({ page: "newworkflow" })}>{t("{plus}New job", { plus: icons.plus })}</button></div>}
      </header>
      <Explainer />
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
      {list && list.length === 0 && (
        <section className="card hx-start">
          <div className="stack" style={{ gap: 8 }}>
            <h2>{t("No jobs yet")}</h2>
            <p className="sub">{t("See it work first: 20 sample GitHub issues, each with the tags a person chose. It takes about 15 minutes and runs on your Claude plan.")}</p>
          </div>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className="btn btn--primary" onClick={() => go({ page: "newworkflow", template: "issues" })}>{t("Try it with 20 sample issues")}</button>
            <button className="btn btn--secondary" onClick={() => go({ page: "newworkflow" })}>{t("Set up your own job")}</button>
          </div>
          <p className="small">{t("Setting up is four questions: the job, some examples, how to judge an answer, and how much to practise.")}</p>
        </section>
      )}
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
