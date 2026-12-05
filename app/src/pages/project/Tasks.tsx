import { useEffect, useState } from "react";
import { failed } from "../../api";
import SessionView from "../SessionView";
import { proj, TaskInfo } from "./client";
import { t, t as tr } from "../../i18n";

/** The repo's .vscode/tasks.json. A task starts only on your click; its exact command is shown first when it is new or
 * changed. No card of its own: it sits in Overview's folders box and in the Sessions page's Tasks dialog. */
export function ProjectTasks({ slug, onError, bare }: { slug: string; onError: (m: string) => void; /** In a dialog already titled Tasks: no heading of its own, and it says so when there are none. */ bare?: boolean }) {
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
  const head = bare ? null : <h2>{t("Tasks")}</h2>;
  if (bad) return <div className="ov-tasks">{head}<p className="small" role="alert" style={{ color: "var(--danger)" }}>{bad}</p></div>;
  // No .vscode/tasks.json: nothing to say, except in the dialog that was opened to show them.
  if (!list?.length) return bare && list ? <p className="small">{t("Tasks from the repo’s .vscode/tasks.json show here. A repo without that file has none.")}</p> : null;
  return (
    <div className="ov-tasks">
      {head}
      <p className="small">{t("From .vscode/tasks.json. They run in your own repo folder, only when you click.")}</p>
      <ul className="ov-tasklist">
        {list.map((t) => {
          const live = t.state === "live", on = open === t.label;
          return (
            <li key={t.label} className="ov-task">
              <div className="ov-task-row">
                <span className="ov-task-name"><b className="in-trunc">{t.label}</b><span className="mono in-trunc" title={t.line}>{t.line}</span></span>
                {live ? <span className="chip chip--neutral"><span className="dot live-dot" style={{ background: "var(--accent)" }} />{tr("Running")}</span> : t.state === "finished" ? <span className={`chip ${t.exit_code === 0 ? "chip--ok" : "chip--danger"}`}>{t.exit_code == null ? tr("Stopped") : tr("Exit {exit_code}", { exit_code: t.exit_code })}</span> : null}
                {t.problem && <span className="small ov-problem">{t.problem}</span>}
                {(t.state || !t.problem) && <span className="ov-task-acts">
                  {t.state && <button className="btn btn--ghost btn--sm" aria-expanded={on} onClick={() => setOpen(on ? null : t.label)}>{on ? tr("Hide output") : tr("Output")}</button>}
                  {t.problem ? null : live ? <><button className="btn btn--ghost btn--sm" disabled={!!busy} onClick={() => run(t.label, null)}>{tr("Restart")}</button><button className="btn btn--secondary btn--sm" onClick={() => stop(t.label)}>{tr("Stop")}</button></>
                    : <button className="btn btn--secondary btn--sm" disabled={!!busy} onClick={() => run(t.label, null)}>{busy === t.label ? tr("Starting…") : tr("Run")}</button>}
                </span>}
              </div>
              {ask?.label === t.label && (
                <div role="alert" className="ov-ask ov-task-x">
                  <b>{tr("Run this command?")}</b><span className="small">{tr("It is new, or it changed since you last ran it. It runs on your Mac as you, outside the approval rules for agents.")}</span>
                  <pre className="trace" style={{ margin: 0, maxHeight: 200, overflowWrap: "anywhere" }}>{ask.text}</pre>
                  <div className="row" style={{ gap: 8 }}><button className="btn btn--primary btn--sm" disabled={!!busy} onClick={() => run(t.label, ask.text)}>{tr("Run it")}</button><button className="btn btn--ghost btn--sm" autoFocus onClick={() => setAsk(null)}>{tr("Cancel")}</button></div>
                </div>
              )}
              {on && t.state && <div className="ov-task-x">{live ? <div style={{ height: 300, display: "flex" }}><SessionView key={t.terminal} id={t.terminal} onError={onError} /></div> : <Output slug={slug} label={t.label} onError={onError} />}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Output({ slug, label, onError }: { slug: string; label: string; onError: (m: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => { proj.taskOutput(slug, label).then(setText).catch((e) => { setText(""); onError(failed(t("read the output of {label}", { label: label }), e)); }); }, [slug, label]);
  return <pre className="trace" style={{ margin: 0, maxHeight: 300 }}>{text == null ? t("Loading…") : text || t("It printed nothing.")}</pre>;
}
