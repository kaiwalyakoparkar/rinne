import { useEffect, useState } from "react";
import { failed } from "../../api";
import SessionView from "../SessionView";
import { proj, TaskInfo } from "./client";
import { t, t as tr } from "../../i18n";

/** The repo's .vscode/tasks.json. A task starts only on your click; its exact command is shown first when it is new or changed. */
export function ProjectTasks({ slug, onError }: { slug: string; onError: (m: string) => void }) {
  const [list, setList] = useState<TaskInfo[] | null>(null);
  const [bad, setBad] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ label: string; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const refresh = () => proj.tasks(slug).then((l) => { setList(l); setBad(""); }, (e) => setBad(String(e)));
  useEffect(() => { setList(null); setOpen(null); setAsk(null); refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, [slug]);
  async function run(label: string, accepted: string | null) {
    setBusy(label);
    try {
      const text = await proj.taskRun(slug, label, accepted);
      // Asked again with a new text: it changed between the click and the run.
      if (text != null) setAsk({ label, text }); else { setAsk(null); setOpen(label); }
      await refresh();
    } catch (e) { onError(failed(`run ${label}`, e)); } finally { setBusy(""); }
  }
  const stop = async (label: string) => { try { await proj.taskStop(slug, label); } catch (e) { onError(failed(`stop ${label}`, e)); } refresh(); };
  if (bad) return <section className="card card--pad" style={{ padding: 16, gap: 8 }}><h2>{t("Tasks")}</h2><p className="small" role="alert" style={{ color: "var(--danger)" }}>{bad}</p></section>;
  if (!list?.length) return null; // no .vscode/tasks.json: nothing to say
  return (
    <section className="card card--list">
      <div className="li"><h2>{t("Tasks")}</h2><span className="small">{t("From .vscode/tasks.json. They run in your own repo folder, only when you click.")}</span></div>
      {list.map((t) => {
        const live = t.state === "live", on = open === t.label;
        return (
          <div key={t.label} className="li" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              <span className="in-grow"><b className="in-trunc" style={{ display: "block", fontWeight: 600 }}>{t.label}</b><span className="mono in-trunc" style={{ display: "block" }} title={t.line}>{t.line}</span></span>
              {live ? <span className="chip chip--neutral"><span className="dot live-dot" style={{ background: "var(--accent)" }} />{tr("Running")}</span> : t.state === "finished" ? <span className={`chip ${t.exit_code === 0 ? "chip--ok" : "chip--danger"}`}>{t.exit_code == null ? tr("Stopped") : tr("Exit {exit_code}", { exit_code: t.exit_code })}</span> : null}
              {t.state && <button className="btn btn--ghost btn--sm" aria-expanded={on} onClick={() => setOpen(on ? null : t.label)}>{on ? tr("Hide output") : tr("Output")}</button>}
              {t.problem ? <span className="small" style={{ maxWidth: 260 }}>{t.problem}</span>
                : live ? <><button className="btn btn--ghost btn--sm" disabled={!!busy} onClick={() => run(t.label, null)}>{tr("Restart")}</button><button className="btn btn--secondary btn--sm" onClick={() => stop(t.label)}>{tr("Stop")}</button></>
                : <button className="btn btn--secondary btn--sm" disabled={!!busy} onClick={() => run(t.label, null)}>{tr("Run")}</button>}
            </div>
            {ask?.label === t.label && (
              <div role="alert" className="card card--attn" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <b>{tr("Run this command?")}</b><span className="small">{tr("It is new, or it changed since you last ran it. It runs on your Mac as you, outside the approval rules for agents.")}</span>
                <pre className="trace" style={{ margin: 0, maxHeight: 200, overflowWrap: "anywhere" }}>{ask.text}</pre>
                <div className="row"><button className="btn btn--primary btn--sm" disabled={!!busy} onClick={() => run(t.label, ask.text)}>{tr("Run it")}</button><button className="btn btn--ghost btn--sm" autoFocus onClick={() => setAsk(null)}>{tr("Cancel")}</button></div>
              </div>
            )}
            {on && t.state && (live ? <div style={{ height: 300, display: "flex" }}><SessionView key={t.terminal} id={t.terminal} onError={onError} /></div> : <Output slug={slug} label={t.label} onError={onError} />)}
          </div>
        );
      })}
    </section>
  );
}

function Output({ slug, label, onError }: { slug: string; label: string; onError: (m: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => { proj.taskOutput(slug, label).then(setText).catch((e) => { setText(""); onError(failed(t("read the output of {label}", { label: label }), e)); }); }, [slug, label]);
  return <pre className="trace" style={{ margin: 0, maxHeight: 300 }}>{text == null ? t("Loading…") : text || t("It printed nothing.")}</pre>;
}
