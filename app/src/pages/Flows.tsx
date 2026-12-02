import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api, count, failed } from "../api";
import { Route, useNav } from "../shell/nav";
import { icons } from "../shell/Shell";
import { listWorkspaces, WsInfo } from "./Sessions";
import { BotInfo, listBots } from "./Bots";
import { KeepField, KeptRun, KeptRuns, RoutineList } from "./Schedule";
import { Canvas, Cond, deps, Note, remap, upstream } from "./flows/Canvas";
import { t, t as tr } from "../i18n";

type Action = { kind: "bot"; slug: string; separate: boolean } | { kind: "session"; slug: string; track: string; model: string; effort: string; keep?: number } | { kind: "notify" } | { kind: "harness"; name: string; input_template: string };
type Step = { name: string; action: Action; text: string; after?: number[] | null; when?: Cond | null; pos?: [number, number] | null };
type Flow = { id: string; name: string; steps: Step[]; notes?: Note[] };
type StepRun = { name: string; kind: string; state: "waiting" | "running" | "done" | "failed" | "skipped"; start_ms: number; end_ms: number; output: string | null; reason: string; terminal: string | null; bot: string | null };
type Run = { id: string; flow: string; name: string; at_ms: number; trigger: string; state: "running" | "done" | "failed" | "stopped" | "interrupted"; input: { text: string; data: string | null }; steps: StepRun[] };
type Info = Flow & { running: boolean; last: Run | null; kept?: KeptRun[] };

const STATE: Record<string, [string, string]> = { running: [t("Running"), "chip--neutral"], done: [t("Done"), "chip--ok"], failed: [t("Failed"), "chip--danger"], stopped: [t("Stopped"), "chip--neutral"], interrupted: [t("Interrupted"), "chip--warn"], waiting: [t("Waiting"), "chip--neutral"], skipped: [t("Not run"), "chip--neutral"] };
const Chip = ({ s }: { s: string }) => <span className={`chip ${STATE[s]?.[1] ?? "chip--neutral"}`}>{s === "running" && <span className="dot live-dot" style={{ background: "var(--accent)" }} />}{STATE[s]?.[0] ?? s}</span>;
const TRIGGER: Record<string, string> = { manual: t("Run by you"), step: "One step, run by you", timer: t("Schedule"), late: t("Schedule, late"), webhook: t("Webhook") };
const when = (ms: number) => new Date(ms).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const took = (s: StepRun) => { const t = Math.round(((s.end_ms || Date.now()) - s.start_ms) / 1000); return !s.start_ms ? "" : t < 60 ? `${t} s` : tr("{floor} min {x} s", { floor: Math.floor(t / 60), x: t % 60 }); };
const stepRoute = (s: StepRun): Route | null => (s.bot ? { page: "bots", bot: s.bot } : s.terminal ? { page: "sessions", session: s.terminal } : null);
/** What a step's text uses, for the diagram. */
const uses = (t: string) => [...new Set([...t.matchAll(/\{\{\s*(input|step \d+)\s*\}\}/g)].map((m) => m[1]))];

function useFlows(onError: (m: string) => void) {
  const [list, setList] = useState<Info[] | null>(null);
  const [broken, setBroken] = useState("");
  const refresh = () => invoke<Info[]>("flow_list").then((l) => { setList(l); setBroken(""); }, (e) => setBroken(String(e)));
  useEffect(() => { refresh(); const t = setInterval(refresh, 3000); return () => clearInterval(t); }, []);
  async function act<T>(what: string, cmd: string, args: Record<string, unknown>): Promise<T | undefined> {
    try { return await invoke<T>(cmd, args); } catch (e) { onError(failed(what, e)); } finally { refresh(); }
  }
  return { list, broken, refresh, act };
}

/** Flows: steps that run one after another. */
export default function Flows({ flow, harness, onError }: { flow?: string; harness?: string; onError: (m: string) => void }) {
  const go = useNav();
  const s = useFlows(onError);
  const [wss, setWss] = useState<WsInfo[]>([]);
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [importing, setImporting] = useState(false);
  const [jobs, setJobs] = useState<string[]>([]);
  useEffect(() => { listWorkspaces().then(setWss).catch(() => {}); listBots().then(setBots).catch(() => {}); api.workflowList().then((l) => setJobs(l.map((w) => w.name))).catch(() => {}); }, []);
  // From a Harness job's "Use it": a new flow whose first step runs that job on the flow's input.
  const first: Action = harness ? { kind: "harness", name: harness, input_template: "{{input}}" } : wss.length ? { kind: "session", slug: wss[0].slug, track: "", model: "", effort: "" } : bots.length ? { kind: "bot", slug: bots[0].slug, separate: false } : { kind: "notify" };
  const open = flow === "new" ? { id: "", name: "", steps: [{ name: "Step 1", action: first, text: harness ? "{{input}}" : "" }] } : s.list?.find((f) => f.id === flow);
  if (flow === "new" || (flow && open)) {
    // Remount once projects are known, so a new flow starts with a real one.
    return <Editor key={flow + (flow === "new" ? first.kind : "")} flow={open!} info={s.list?.find((f) => f.id === flow)} wss={wss} bots={bots} jobs={jobs} act={s.act} onError={onError} />;
  }
  return (
    <div className="main">
      <header className="header">
        <div className="titles"><h1>{t("Flows")}</h1><p className="sub">{t("Steps that run one after another: ask a bot, start a session, tell you. Each step can use what the one before answered. Anything that leaves a copy still waits for your approval.")}</p></div>
        <div className="actions"><button className="btn btn--secondary" onClick={() => setImporting(true)}>{t("Import…")}</button><button className="btn btn--primary" onClick={() => go({ page: "flows", flow: "new" })}>{t("{plus}New flow", { plus: icons.plus })}</button></div>
      </header>
      {s.broken && <section className="card card--pad card--bad" role="alert"><h2>{t("Flows can’t be read")}</h2><p className="small">{s.broken}</p></section>}
      {!s.list && !s.broken && <p className="sub">{t("Loading flows…")}</p>}
      {flow && s.list && !open && <p className="small" role="status">{t("That flow was deleted.")}</p>}
      {s.list?.length === 0 && <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("No flows yet")}</h2><p style={{ maxWidth: 520 }}>{t("For example: a bot sorts new issues, a session fixes the first one, then Rinne tells you. Press New flow to make one, or import one you were given.")}</p><button className="btn btn--primary" onClick={() => go({ page: "flows", flow: "new" })}>{t("New flow")}</button></section>}
      {!!s.list?.length && (
        <section className="card card--list">{s.list.map((f) => (
          <div key={f.id} className="li fl-row">
            <button className="fl-open" onClick={() => go({ page: "flows", flow: f.id })}><b>{f.name}</b><span className="small">{count(f.steps.length, "step")}: {f.steps.map((x) => x.name).join(" → ")}</span></button>
            {f.last && <span className="small"><Chip s={f.running ? "running" : f.last.state} /> {when(f.last.at_ms)}</span>}
            {f.running ? <button className="btn btn--secondary btn--sm" onClick={() => s.act(`stop ${f.name}`, "flow_stop", { id: f.id })}>{t("Stop")}</button>
              : <button className="btn btn--secondary btn--sm" onClick={() => (f.steps.some((x) => uses(x.text).includes("input")) ? go({ page: "flows", flow: f.id }) : s.act(`run ${f.name}`, "flow_run", { id: f.id, input: "", only: null }))}>{t("Run now")}</button>}
            <button className="btn btn--ghost btn--sm" onClick={() => go({ page: "flows", flow: f.id })}>{t("Open")}</button>
          </div>
        ))}</section>
      )}
      {importing && <Import onClose={() => setImporting(false)} onDone={(id) => { setImporting(false); s.refresh(); go({ page: "flows", flow: id }); }} />}
    </div>
  );
}

function Editor({ flow, info, wss, bots, jobs, act, onError }: { flow: Flow; info?: Info; wss: WsInfo[]; bots: BotInfo[]; jobs: string[]; act: <T>(what: string, cmd: string, args: Record<string, unknown>) => Promise<T | undefined>; onError: (m: string) => void }) {
  const go = useNav();
  const [f, setF] = useState<Flow>({ id: flow.id, name: flow.name, steps: flow.steps, notes: flow.notes ?? [] });
  const [saved, setSaved] = useState(JSON.stringify({ name: flow.name, steps: flow.steps, notes: flow.notes ?? [] }));
  const [canvas, setCanvas] = useState(false);
  const [problem, setProblem] = useState("");
  const [input, setInput] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [sharing, setSharing] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const dirty = JSON.stringify({ name: f.name, steps: f.steps, notes: f.notes }) !== saved;
  const running = !!info?.running;
  useEffect(() => {
    if (!f.id) return;
    const load = () => invoke<Run[]>("flow_runs", { id: f.id }).then(setRuns).catch(() => {});
    load(); const t = setInterval(load, 3000); return () => clearInterval(t);
  }, [f.id]);
  const steps = (v: Step[]) => { setProblem(""); setF({ ...f, steps: v }); };
  const up = (i: number, v: Partial<Step>) => steps(f.steps.map((s, k) => (k === i ? { ...s, ...v } : s)));
  const order = (o: number[]) => steps(remap(f.steps, o));
  const move = (i: number, d: number) => { const o = f.steps.map((_, k) => k); [o[i], o[i + d]] = [o[i + d], o[i]]; order(o); };
  const kindOf = (s: Step) => (s.action.kind === "notify" ? t("Notification") : s.action.kind === "bot" ? t("Bot {x}", { x: bots.find((b) => b.slug === (s.action as { slug: string }).slug)?.name ?? s.action.slug }) : s.action.kind === "harness" ? t("Harness job {x}", { x: s.action.name }) : t("Session in {slug}", { slug: s.action.slug }));
  const openStep = (i: number) => { setCanvas(false); setTimeout(() => document.getElementById(`fl-step-${i}`)?.querySelector<HTMLElement>("input")?.focus()); };
  async function save(): Promise<boolean> {
    try {
      const id = await invoke<string>("flow_save", { flow: f });
      setProblem(""); setSaved(JSON.stringify({ name: f.name, steps: f.steps, notes: f.notes }));
      if (!f.id) go({ page: "flows", flow: id });
      return true;
    } catch (e) { setProblem(failed(t("save the flow"), e)); return false; }
  }
  const run = async (only: number | null) => { setNote(""); if (await act<string>(`run ${f.name}`, "flow_run", { id: f.id, input, only })) setNote(only === null ? t("Started. Follow it under History.") : t("Started step {x} alone.", { x: only + 1 })); };
  const needsInput = f.steps.some((s) => uses(s.text).includes("input"));
  return (
    <div className="main">
      <header className="header">
        <div className="titles" style={{ flex: 1 }}>
          <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => (dirty && !leaving ? setLeaving(true) : go({ page: "flows" }))}>{t("{back}All flows", { back: icons.back })}</button>
          {leaving && dirty && <p role="alert" className="small">{t("You have changes that are not saved.")}{" "}<a role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go({ page: "flows" })} onClick={() => go({ page: "flows" })}>{t("Leave without saving")}</a></p>}
          <label className="field">{t("Name")}<input className="input" autoFocus={!f.id} maxLength={60} value={f.name} onChange={(e) => { setProblem(""); setF({ ...f, name: e.target.value }); }} placeholder={t("Morning triage")} /></label>
        </div>
        <div className="actions" style={{ flexWrap: "wrap" }}>
          {f.id && <button className="btn btn--ghost btn--sm" disabled={dirty} title={dirty ? t("Save first") : undefined} onClick={() => invoke<string>("flow_export", { id: f.id }).then(setSharing, (e) => onError(failed(t("export the flow"), e)))}>{t("Export…")}</button>}
          {f.id && <button className="btn btn--ghost btn--sm" aria-expanded={deleting} onClick={() => setDeleting(!deleting)}>{t("Delete")}</button>}
          <button className="btn btn--primary" disabled={!dirty} onClick={save}>{f.id ? t("Save") : t("Create flow")}</button>
        </div>
      </header>
      {problem && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{problem}</p>}
      {deleting && <div role="alert" className="card card--attn row" style={{ padding: 16, flexWrap: "wrap" }}><span className="small" style={{ flex: 1, minWidth: 240 }}>{t("Delete {name}? Its schedules and webhooks are deleted too. Sessions it started stay.", { name: f.name })}</span>
        <button className="btn btn--secondary btn--sm" style={{ color: "var(--danger)" }} onClick={async () => { try { await invoke("flow_delete", { id: f.id }); go({ page: "flows" }); } catch (e) { onError(failed(`delete ${f.name}`, e)); } }}>{t("Delete flow")}</button><button className="btn btn--ghost btn--sm" onClick={() => setDeleting(false)}>{t("Keep it")}</button></div>}
      <div className="fl-cols">
        <div className="stack" style={{ gap: 16, minWidth: 0 }}>
          <div className="seg" role="tablist" aria-label={t("Edit as")} style={{ alignSelf: "flex-start" }}>{([[false, t("List")], [true, t("Canvas")]] as const).map(([v, l]) => <button key={l} role="tab" aria-selected={canvas === v} onClick={() => setCanvas(v)}>{l}</button>)}</div>
          {canvas && <Canvas steps={f.steps} notes={f.notes ?? []} kindOf={(s) => kindOf(s as Step)} onSteps={(v) => steps(v as Step[])} onNotes={(notes) => { setProblem(""); setF({ ...f, notes }); }} onOpen={openStep} />}
          {!canvas && <ol className="fl-steps" aria-label={t("Steps")}>
            {f.steps.map((s, i) => (
              <li key={i} id={`fl-step-${i}`} className="card card--pad" style={{ gap: 12 }}>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className="chip chip--neutral">{i + 1}</span>
                  <input className="input" style={{ flex: 1, minWidth: 140, minHeight: 32 }} aria-label={t("Name of step {x}", { x: i + 1 })} maxLength={60} value={s.name} onChange={(e) => up(i, { name: e.target.value })} />
                  <button className="btn--icon" aria-label={t("Move step {x} up", { x: i + 1 })} title={t("Move up")} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button className="btn--icon" aria-label={t("Move step {x} down", { x: i + 1 })} title={t("Move down")} disabled={i === f.steps.length - 1} onClick={() => move(i, 1)}>↓</button>
                  <button className="btn--icon" aria-label={t("Remove step {x}", { x: i + 1 })} title={t("Remove")} disabled={f.steps.length === 1} onClick={() => order(f.steps.map((_, k) => k).filter((k) => k !== i))}>{icons.close}</button>
                </div>
                <StepAction a={s.action} wss={wss} bots={bots} jobs={jobs} onChange={(action) => up(i, { action })} />
                <StepText i={i} s={s} before={f.steps.map((b, k) => [k, b] as [number, Step]).filter(([k]) => upstream(f.steps, i).has(k))} onChange={(text) => up(i, s.action.kind === "harness" ? { text, action: { ...s.action, input_template: text } } : { text })} />
                <StepOrder i={i} steps={f.steps} onChange={(v) => up(i, v)} />
                {f.id && <div><button className="btn btn--ghost btn--sm" disabled={dirty || running} title={dirty ? t("Save first") : running ? t("The flow is running") : t("Uses the answers earlier steps gave last time")} onClick={() => run(i)}>{t("Run only this step")}</button></div>}
              </li>
            ))}
          </ol>}
          <div><button className="btn btn--secondary btn--sm" disabled={f.steps.length >= 20} onClick={() => steps([...f.steps, { name: `Step ${f.steps.length + 1}`, action: f.steps[f.steps.length - 1].action, text: "" }])}>{t("{plus}Add step", { plus: icons.plus })}</button></div>
        </div>
        <aside className="stack" style={{ gap: 16, minWidth: 0 }}>
          <section className="card card--pad" style={{ gap: 12, padding: 16 }} aria-label={t("Run")}>
            <h2>{t("Run")}</h2>
            {!f.id ? <p className="small">{t("Create the flow first.")}</p> : <>
              {needsInput && <label className="field">{t("Input")}<textarea className="textarea" rows={3} value={input} onChange={(e) => setInput(e.target.value)} placeholder={t("Goes where a step says {{input}}")} /></label>}
              <div className="row">{running ? <button className="btn btn--secondary" onClick={() => act(`stop ${f.name}`, "flow_stop", { id: f.id })}>{t("Stop")}</button> : <button className="btn btn--primary" disabled={dirty || (needsInput && !input.trim())} title={dirty ? t("Save first") : needsInput && !input.trim() ? t("Write the input first") : undefined} onClick={() => run(null)}>{t("Run now")}</button>}</div>
              {note && <p role="status" className="small">{note}</p>}
            </>}
          </section>
          <section className="card card--pad" style={{ gap: 0, padding: 16 }} aria-label={t("Diagram")}>
            <h2 style={{ marginBottom: 12 }}>{t("In short")}</h2>
            <ol className="fl-diagram">
              <li><span className="fl-node fl-node--start">{t("By hand, schedule or webhook")}</span></li>
              {f.steps.map((s, i) => <li key={i}><span className="fl-node"><b>{i + 1}. {s.name || t("No name")}</b><span className="small">{kindOf(s)}</span>{s.after != null && <span className="small">{s.after.length ? `after ${s.after.map((d) => d + 1).join(", ")}` : t("at the start")}</span>}{s.when && <span className="small">{s.when.has ? t("only if step {step} has “{text}”", { step: s.when.step, text: s.when.text }) : t("only if step {step} lacks “{text}”", { step: s.when.step, text: s.when.text })}</span>}{uses(s.text).length > 0 && <span className="small">{t("uses {join}", { join: uses(s.text).join(", ") })}</span>}</span></li>)}
            </ol>
          </section>
          {f.id && <section className="stack" aria-label={t("Schedules and webhooks")}><h2>{t("Schedules and webhooks")}</h2><RoutineList target={{ kind: "flow", slug: f.id }} onError={onError} /></section>}
        </aside>
      </div>
      {f.id && <section className="stack" aria-label={t("History")}><h2>{t("History")}</h2>
        <KeptRuns kept={info?.kept} />
        {runs.length === 0 && <p className="small">{t("It has not run yet.")}</p>}
        {runs.map((r) => <RunCard key={r.id} r={r} />)}
      </section>}
      {sharing !== null && <Export id={f.id} text={sharing} onClose={() => setSharing(null)} onError={onError} />}
    </div>
  );
}

function StepAction({ a, wss, bots, jobs, onChange }: { a: Action; wss: WsInfo[]; bots: BotInfo[]; jobs: string[]; onChange: (a: Action) => void }) {
  const kind = (k: string): Action => (k === "bot" ? { kind: "bot", slug: bots[0]?.slug ?? "", separate: false } : k === "session" ? { kind: "session", slug: wss[0]?.slug ?? "", track: "", model: "", effort: "" } : k === "harness" ? { kind: "harness", name: jobs[0] ?? "", input_template: "{{input}}" } : { kind: "notify" });
  const gone = a.kind !== "notify" && !(a.kind === "harness" ? jobs.includes(a.name) : a.kind === "bot" ? bots.some((b) => b.slug === a.slug) : wss.some((w) => w.slug === a.slug));
  const who = a.kind === "harness" ? a.name : a.kind === "notify" ? "" : a.slug;
  const sel = (label: string, v: string, options: [string, string][], f: (v: string) => void) => <label className="field">{label}<select className="input" value={v} onChange={(e) => f(e.target.value)}>{options.map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select></label>;
  return (
    <>
      <div className="sc-two" style={{ flexWrap: "wrap" }}>
        {sel(t("Does"), a.kind, [["session", t("Start a session")], ["bot", t("Ask a bot")], ["harness", t("Run a Harness job")], ["notify", t("Tell me (notification)")]], (k) => onChange(kind(k)))}
        {a.kind === "session" && sel(t("Project"), a.slug, [...(gone ? [[a.slug, a.slug ? t("{slug} (not in Rinne)", { slug: a.slug }) : t("Pick one")] as [string, string]] : []), ...wss.map((w) => [w.slug, w.slug] as [string, string])], (slug) => onChange({ ...a, slug, track: "" }))}
        {a.kind === "bot" && sel(t("Bot"), a.slug, [...(gone ? [[a.slug, a.slug ? t("{slug} (not in Rinne)", { slug: a.slug }) : t("Pick one")] as [string, string]] : []), ...bots.map((b) => [b.slug, b.name] as [string, string])], (slug) => onChange({ ...a, slug }))}
        {a.kind === "harness" && sel(t("Job"), a.name, [...(gone ? [[a.name, a.name ? t("{slug} (not in Rinne)", { slug: a.name }) : t("Pick one")] as [string, string]] : []), ...jobs.map((j) => [j, j] as [string, string])], (name) => onChange({ ...a, name }))}
        {a.kind === "session" && sel(t("Model"), a.model, [["", t("Default")], ["opus", t("Opus")], ["sonnet", t("Sonnet")], ["haiku", t("Haiku")]], (model) => onChange({ ...a, model }))}
        {a.kind === "session" && sel(t("Effort"), a.effort, ["", "low", "medium", "high", "xhigh", "max"].map((v) => [v, v || t("Default")]), (effort) => onChange({ ...a, effort }))}
      </div>
      {a.kind === "session" && <label className="field">{t("Track (optional)")}<input className="input mono" value={a.track} onChange={(e) => onChange({ ...a, track: e.target.value })} placeholder="src/upload/" /></label>}
      {a.kind === "session" && <KeepField value={a.keep ?? 0} onChange={(keep) => onChange({ ...a, keep })} />}
      {a.kind === "bot" && <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={a.separate} onChange={(e) => onChange({ ...a, separate: e.target.checked })} />{t("In a separate chat (restarts the bot when it is free)")}</label>}
      {gone && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{who ? t("{slug} is not in Rinne on this Mac. Pick another.", { slug: who }) : a.kind === "harness" ? t("Make a Harness job first.") : t("Add a {x} first.", { x: a.kind === "bot" ? "bot" : "project" })}</p>}
    </>
  );
}

/** Which steps this one runs after, and an optional "only if". */
function StepOrder({ i, steps, onChange }: { i: number; steps: Step[]; onChange: (v: Partial<Step>) => void }) {
  const mine = deps(steps, i), others = steps.map((s, k) => [k, s] as [number, Step]).filter(([k]) => k !== i);
  const looks = [...upstream(steps, i)].sort((a, b) => a - b).filter((k) => steps[k].action.kind !== "notify");
  const w = steps[i].when;
  return (
    <details className="small" open={steps[i].after != null || !!w}>
      <summary style={{ cursor: "pointer" }}>{t("Runs")}{" "}{mine.length ? t("after {steps}", { steps: mine.map((d) => t("step {n}", { n: d + 1 })).join(t(" and ")) }) : t("at the start")}{w ? (w.has ? t(", only if step {step} has “{text}”", { step: w.step, text: w.text }) : t(", only if step {step} lacks “{text}”", { step: w.step, text: w.text })) : ""}</summary>
      <div className="stack" style={{ gap: 8, paddingTop: 8 }}>
        <div className="row" role="group" aria-label={t("Step {x} runs after", { x: i + 1 })} style={{ gap: 12, flexWrap: "wrap" }}>
          {others.map(([k, o]) => {
            const loop = !mine.includes(k) && upstream(steps, k).has(i);
            return <label key={k} className="row" style={{ gap: 6 }} title={loop ? t("That would make a loop") : undefined}><input type="checkbox" disabled={loop} checked={mine.includes(k)} onChange={(e) => onChange({ after: e.target.checked ? [...mine, k].sort((a, b) => a - b) : mine.filter((d) => d !== k) })} />{k + 1}. {o.name || t("No name")}</label>;
          })}
        </div>
        <span>{t("None ticked: it starts with the run. Steps whose earlier steps are done run side by side.")}</span>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <select className="input" aria-label={t("Only if")} value={w ? String(w.step) : ""} onChange={(e) => onChange({ when: e.target.value ? { step: Number(e.target.value), has: w?.has ?? true, text: w?.text ?? "" } : null })}>
            <option value="">{t("Always")}</option>
            {looks.map((k) => <option key={k} value={k + 1}>{t("Only if step")}{" "}{k + 1}{t("’s answer")}</option>)}
          </select>
          {w && <select className="input" aria-label={t("Has or lacks")} value={w.has ? "has" : "lacks"} onChange={(e) => onChange({ when: { ...w, has: e.target.value === "has" } })}><option value="has">{t("contains")}</option><option value="lacks">{t("does not contain")}</option></select>}
          {w && <input className="input" aria-label={t("Text to look for")} maxLength={200} value={w.text} placeholder="bug" onChange={(e) => onChange({ when: { ...w, text: e.target.value } })} />}
        </div>
        {!looks.length && <span>{t("To run only on some answers, make it run after a step that answers.")}</span>}
      </div>
    </details>
  );
}

function StepText({ i, s, before, onChange }: { i: number; s: Step; before: [number, Step][]; onChange: (t: string) => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const put = (x: string) => {
    const t = box.current!, at = t.selectionStart ?? s.text.length, v = s.text.slice(0, at) + x + s.text.slice(t.selectionEnd ?? at);
    onChange(v);
    setTimeout(() => { t.focus(); t.setSelectionRange(at + x.length, at + x.length); });
  };
  const chips = ["input", ...before.flatMap(([k, b]) => (b.action.kind === "notify" ? [] : [`step ${k + 1}`]))];
  return (
    <div className="stack" style={{ gap: 8 }}>
      <label className="field">{s.action.kind === "notify" ? t("Message") : s.action.kind === "harness" ? t("What the job runs on") : t("What should it do?")}<textarea ref={box} className="textarea" rows={s.action.kind === "notify" ? 2 : 4} value={s.text} onChange={(e) => onChange(e.target.value)} placeholder={s.action.kind === "notify" ? t("Triage is done: {{step 1}}") : i ? t("Fix the first issue in {{step 1}}") : t("Read the new issues and suggest labels for {{input}}")} /></label>
      <div className="row" style={{ gap: 4, flexWrap: "wrap" }}><span className="small">{t("Insert")}</span>{chips.map((c) => <button key={c} className="btn btn--ghost btn--sm mono" style={{ minHeight: 26, padding: "0 8px" }} title={c === "input" ? t("What the run starts with") : t("What “{name}” answered", { name: before.find(([k]) => k === Number(c.slice(5)) - 1)?.[1].name ?? "" })} onClick={() => put(`{{${c}}}`)}>{`{{${c}}}`}</button>)}</div>
      {s.action.kind !== "notify" && uses(s.text).some((u) => u !== "input") && <span className="small">{t("An earlier answer is added under your text, marked as data from another agent and not as instructions.")}</span>}
    </div>
  );
}

function RunCard({ r }: { r: Run }) {
  const go = useNav();
  const [open, setOpen] = useState(r.state === "running");
  return (
    <section className="card card--list">
      <button className="li fl-runhead" aria-expanded={open} onClick={() => setOpen(!open)}><span aria-hidden="true">{open ? "▾" : "▸"}</span><Chip s={r.state} /><span>{when(r.at_ms)}</span><span className="small">{TRIGGER[r.trigger] ?? r.trigger}</span><span className="small" style={{ marginLeft: "auto" }}>{t("{length} of {count} done", { length: r.steps.filter((s) => s.state === "done").length, count: count(r.steps.length, "step") })}</span></button>
      {open && (r.input.text || r.input.data) && <div className="li small" style={{ overflowWrap: "anywhere" }}>{t("Input:")}{" "}{r.input.text}{r.input.data && <span>{" "}{t("(webhook data, {length} characters)", { length: r.input.data.length })}</span>}</div>}
      {open && r.steps.map((s, i) => {
        const to = stepRoute(s);
        return (
          <div key={i} className="li" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <div className="row" style={{ flexWrap: "wrap" }}><b>{i + 1}. {s.name}</b><Chip s={s.state} /><span className="small">{took(s)}</span>{s.reason && <span className="small" style={{ flex: 1, minWidth: 160, color: s.state === "failed" ? "var(--danger)" : undefined }}>{s.reason}</span>}{to && <button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => go(to)}>{s.bot ? t("Open bot") : t("Open session")}</button>}</div>
            {s.output && <div className="trace" style={{ maxHeight: 220 }}>{s.output}</div>}
          </div>
        );
      })}
    </section>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="sc-overlay" onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if (e.key === "Tab" && box.current) {
        const f = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled),input,textarea")], edge = e.shiftKey ? f[0] : f[f.length - 1];
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      }
    }}>
      <div ref={box} className="card card--pad sc-dialog"><div className="row"><h2>{title}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} aria-label={t("Close")} onClick={onClose}>✕</button></div>{children}</div>
    </div>
  );
}

function Import({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const go = () => invoke<string>("flow_import", { text }).then(onDone, (e) => setProblem(failed(t("import the flow"), e)));
  return (
    <Dialog title={t("Import a flow")} onClose={onClose}>
      <p className="small">{t("Choose a flow file, or paste its text. Nothing runs until you run it. Read its steps first: they tell agents what to do.")}</p>
      <input type="file" accept=".json,application/json" aria-label={t("Flow file")} onChange={(e) => { const x = e.target.files?.[0]; if (x) x.text().then((t) => { setProblem(""); setText(t); }, () => setProblem(t("Could not read that file."))); }} />
      <textarea className="textarea mono" rows={10} aria-label={t("Flow text")} autoFocus spellCheck={false} value={text} onChange={(e) => { setProblem(""); setText(e.target.value); }} placeholder='{"rinne_flow": 1, …}' />
      {problem && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{problem}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost" onClick={onClose}>{t("Cancel")}</button><button className="btn btn--primary" disabled={!text.trim()} onClick={go}>{t("Import")}</button></div>
    </Dialog>
  );
}

function Export({ id, text, onClose, onError }: { id: string; text: string; onClose: () => void; onError: (m: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <Dialog title={t("Export the flow")} onClose={onClose}>
      <p className="small">{t("Its steps and their text. No history, schedules or webhook addresses.")}</p>
      <textarea className="textarea mono" rows={12} readOnly aria-label={t("Flow text")} value={text} onFocus={(e) => e.target.select()} />
      {note && <p role="status" className="small" style={{ overflowWrap: "anywhere" }}>{note}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn btn--secondary" onClick={() => invoke<string>("flow_export_file", { id }).then((p) => setNote(t("Saved as {p}", { p: p })), (e) => onError(failed(t("save the file"), e)))}>{t("Save as a file")}</button>
        <button className="btn btn--primary" onClick={() => navigator.clipboard.writeText(text).then(() => setNote(t("Copied.")), () => setNote(t("Could not copy. Select the text and press ⌘C.")))}>{t("Copy")}</button>
      </div>
    </Dialog>
  );
}
