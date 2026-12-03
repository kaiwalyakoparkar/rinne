import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { count, failed } from "../api";
import { icons } from "../shell/Shell";
import { Route, useNav } from "../shell/nav";
import { t, t as tr } from "../i18n";

type Event = { at_ms: number; kind: "approval" | "trust" | "schedule" | "flow" | "session" | "merge"; who: string; what: string; result: string; detail: string; terminal: string | null; bot: string | null; flow: string | null };
type StepRun = { name: string; state: "waiting" | "running" | "done" | "failed" | "skipped"; start_ms: number; end_ms: number; reason: string };
/** One event said as a sentence: what the list and the detail show. */
type Said = { icon: ReactNode; tone: "ok" | "bad" | "auto" | ""; says: ReactNode; sub: ReactNode; code?: string; quote?: string; to: Route | null; open: string };

const bad = (e: Event) => e.result === "failed" || e.result === "interrupted";
const FILTERS: [string, string, (e: Event) => boolean][] = [
  ["", t("All"), () => true],
  ["problems", t("Problems"), bad],
  ["approvals", t("Approvals and trust"), (e) => e.kind === "approval" || e.kind === "trust"],
  ["runs", t("Schedules and flows"), (e) => e.kind === "schedule" || e.kind === "flow"],
  ["sessions", t("Sessions and merges"), (e) => e.kind === "session" || e.kind === "merge"],
];
const WHO: Record<string, string> = { You: t("You"), Schedule: t("A schedule"), Webhook: t("A webhook"), Rinne: t("Rinne") };
/** "lantern--upload-bug" → upload-bug, lantern. */
const sess = (terminal: string | null) => { const k = terminal ?? "", i = k.indexOf("--"); return i < 0 ? { name: k, slug: "" } : { name: k.slice(i + 2), slug: k.slice(0, i) }; };
const B = (s: string) => <b>{s}</b>;
const keyOf = (e: Event) => `${e.at_ms} ${e.kind} ${e.what} ${e.terminal ?? ""}`;
const day0 = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const dayName = (ms: number) => {
  const n = Math.round((day0(Date.now()) - day0(ms)) / 864e5);
  return n === 0 ? t("Today") : n === 1 ? t("Yesterday") : new Date(ms).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", ...(new Date(ms).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
};
const took = (ms: number) => (ms < 60e3 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60e3)} min`);
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Rinne records events in English words (what, result); here they become plain, translated sentences. */
function say(e: Event): Said {
  const s = sess(e.terminal);
  const to: Route | null = e.flow ? { page: "flows", flow: e.flow } : e.bot ? { page: "bots", bot: e.bot } : e.terminal ? { page: "sessions", session: e.terminal } : e.kind === "schedule" ? { page: "schedules" } : null;
  const open = e.flow ? t("Open flow") : e.bot ? t("Open bot") : e.terminal ? t("Open session") : e.kind === "schedule" ? t("Open schedules") : "";
  const base = { to, open, tone: "" as Said["tone"] };
  if (e.kind === "approval") {
    const [tool, ...rest] = e.what.split(" "), arg = rest.join(" ") || tool;
    const what = tool === "Bash" ? t("a command") : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) ? t("a file change") : /^Web(Fetch|Search)$/.test(tool) ? t("a web lookup") : t("a tool call");
    const v = { what, session: B(s.name) };
    const says = e.result === "denied" ? t("You refused {what} in {session}", v) : e.result === "edited" ? t("You allowed {what} in {session}, with your edit", v) : t("You allowed {what} in {session}", v);
    return { ...base, icon: e.result === "denied" ? icons.close : icons.check, tone: e.result === "denied" ? "" : "ok", says, sub: <span className="mono">{arg}</span>, code: arg, quote: e.detail };
  }
  if (e.kind === "trust") return { ...base, icon: icons.lock, says: t("You trusted the folder of {session}’s copy", { session: B(s.name) }), sub: [s.slug, e.detail && tr("The same click also answered another session of this repo.")].filter(Boolean).join(" · ") };
  if (e.kind === "schedule") {
    const name = B(e.what);
    const says = e.result === "skipped" ? t("{name} was skipped", { name }) : e.result === "failed" ? t("{name} could not start", { name }) : e.who === "You" ? t("You ran {name}", { name }) : e.who === "Webhook" ? t("{name} ran from its webhook", { name }) : t("{name} ran on time", { name });
    const did = e.result !== "started" ? e.detail : e.terminal ? tr("Started session {session} in {project}", { session: s.name, project: s.slug }) : e.bot ? tr("Sent to the bot {bot}", { bot: e.bot }) : e.flow ? tr("Started its flow") : e.detail;
    return { ...base, icon: e.result === "failed" ? icons.alert : icons.clock, tone: e.result === "failed" ? "bad" : e.result === "started" ? "auto" : "", says, sub: did };
  }
  if (e.kind === "flow") {
    const name = B(e.what), i = e.detail.indexOf(": "), step = i > 0 ? e.detail.slice(0, i) : "", why = i > 0 ? e.detail.slice(i + 2) : e.detail;
    const says = e.result === "done" ? t("{name} finished", { name }) : e.result === "running" ? t("{name} is running", { name }) : e.result === "stopped" ? t("{name} was stopped", { name })
      : e.result === "interrupted" ? t("{name} was cut off when Rinne closed", { name }) : step ? t("{name} stopped at the step {step}", { name, step: B(step) }) : t("{name} stopped", { name });
    const by = e.who === "You" ? tr("Started by you") : e.who === "Webhook" ? tr("Started by its webhook") : tr("Started by a schedule");
    return { ...base, icon: bad(e) ? icons.alert : icons.flow, tone: bad(e) ? "bad" : e.result === "done" ? "ok" : "auto", says, sub: why || by, quote: why ? by : undefined };
  }
  if (e.kind === "merge") {
    const m = e.what.match(/^Merged (.+) into (.+) of (.+)$/);
    const says = e.result === "pull request" ? t("You opened a pull request for {session}", { session: B(s.name) }) : m ? t("You merged {session} into {base} of {project}", { session: B(m[1]), base: m[2], project: m[3] }) : e.what;
    return { ...base, icon: icons.git, tone: "ok", says, sub: e.result === "pull request" ? e.detail : s.slug };
  }
  // session
  const v = { session: B(s.name) };
  if (e.result === "deleted") return { ...base, icon: icons.bots, says: t("You deleted the bot {bot}", { bot: B(e.what.replace(/^Bot /, "")) }), sub: tr("Its notes and files went to the Trash.") };
  const says = e.result === "started" ? t("Session {session} started in {project}", { ...v, project: s.slug })
    : e.result === "discarded" ? (e.who === "You" ? t("You discarded the session {session}", v) : t("The session {session} was cleared away", v))
    : e.result === "forked" ? t("You made {session} as a copy of another session", v) : e.result === "archived" ? t("You archived {session}", v)
    : e.result === "unarchived" ? t("You took {session} out of the archive", v) : e.result === "accepted a change" ? t("You accepted a change in {session}", v) : e.what;
  return { ...base, icon: icons.sessions, says, sub: e.result === "started" ? (e.detail ? `“${e.detail}”` : s.slug) : e.detail || s.slug, quote: e.result === "started" ? e.detail : undefined };
}

/** Activity: what happened, newest first; pick a line to see all of it. Read from Rinne's own records; nothing here can be changed. */
export function Activity({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [list, setList] = useState<Event[] | null>(null);
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [n, setN] = useState(100);
  const [sel, setSel] = useState("");
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const load = () => invoke<Event[]>("activity_list").then(setList, (e) => { setList([]); onError(failed(tr("read the activity"), e)); });
    load(); const h = setInterval(load, 10000); return () => clearInterval(h);
  }, []);
  const words = q.trim().toLowerCase();
  const test = FILTERS.find(([k]) => k === kind)![2];
  const found = (list ?? []).filter((e) => test(e) && (!words || `${e.what} ${e.detail} ${e.terminal ?? ""} ${e.who} ${e.result}`.toLowerCase().includes(words)));
  const shown = found.slice(0, n);
  const pick = shown.find((e) => keyOf(e) === sel) ?? shown[0];
  const problems = (list ?? []).filter(bad).length;
  const move = (ev: KeyboardEvent) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    const i = Math.max(0, Math.min(shown.length - 1, shown.indexOf(pick) + (ev.key === "ArrowDown" ? 1 : -1)));
    setSel(keyOf(shown[i]));
    rows.current?.querySelectorAll<HTMLElement>(".ac-item")[i]?.focus();
  };
  let day = "";
  return (
    <div className="main ac">
      <header className="header"><div className="titles"><h1>{t("Activity")}</h1><p className="sub">{t("What happened, newest first. Pick a line to see all of it.")}</p></div></header>
      <div className="ac-bar">
          <div className="ac-chips" role="tablist" aria-label={t("Show")}>
            {FILTERS.map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} className={k === "problems" && problems ? "ac-chip ac-chip--bad" : "ac-chip"} onClick={() => { setKind(k); setN(100); }}>{k === "problems" && !!problems && <i aria-hidden />}{l}{k === "problems" && !!problems && ` ${problems}`}</button>)}
          </div>
          <input className="input" type="search" aria-label={t("Search activity")} placeholder={t("Search a name, a command, a word…")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="ac-split">
        <div className="ac-col">
          {!list && <p className="sub">{t("Loading activity…")}</p>}
          {list && found.length === 0 && <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{list.length ? t("Nothing matches") : t("Nothing yet")}</h2><p>{list.length ? t("Try another word or pick All.") : t("What you approve, and what schedules, flows and sessions do, shows up here.")}</p></section>}
          {shown.length > 0 && (
            <div className="ac-list" ref={rows} onKeyDown={move} aria-label={t("Activity")}>
              {shown.map((e) => {
                const d = dayName(e.at_ms), head = d !== day, x = say(e), on = e === pick;
                day = d;
                const ofDay = head ? found.filter((y) => dayName(y.at_ms) === d) : [];
                const badOfDay = ofDay.filter(bad).length;
                return (
                  <div key={keyOf(e)} role="presentation">
                    {head && <h2 className="ac-day">{d}<span>{count(ofDay.length, "thing")}{badOfDay ? ` · ${count(badOfDay, "problem")}` : ""}</span></h2>}
                    <button className="ac-item" data-tone={x.tone || undefined} aria-current={on || undefined} tabIndex={on ? 0 : -1} onClick={() => { setSel(keyOf(e)); if (matchMedia("(max-width: 980px)").matches) requestAnimationFrame(() => document.querySelector(".ac-detail")?.scrollIntoView({ block: "nearest", behavior: "smooth" })); }}>
                      <span className="ac-icon" data-tone={x.tone || undefined}>{x.icon}</span>
                      <span className="ac-text"><span className="ac-says">{x.says}</span>{x.sub && <span className="small ac-sub">{x.sub}</span>}</span>
                      <span className="small ac-time">{clock(e.at_ms)}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {found.length > n && <div><button className="btn btn--secondary btn--sm" onClick={() => setN(n + 200)}>{t("Show more")}</button></div>}
        </div>
        {pick && <Detail key={keyOf(pick)} e={pick} go={go} />}
      </div>
    </div>
  );
}

function Detail({ e, go }: { e: Event; go: (r: Route) => void }) {
  const x = say(e), s = sess(e.terminal);
  const [steps, setSteps] = useState<StepRun[] | null>(null);
  useEffect(() => {
    if (e.kind === "flow" && e.flow) invoke<{ at_ms: number; steps: StepRun[] }[]>("flow_runs", { id: e.flow }).then((r) => setSteps(r.find((y) => y.at_ms === e.at_ms)?.steps ?? null), () => setSteps(null));
  }, []);
  const when = `${dayName(e.at_ms)}, ${clock(e.at_ms)}`;
  const STEP: Record<string, string> = { done: t("done"), failed: t("stopped"), running: t("running"), waiting: t("did not run"), skipped: t("skipped") };
  return (
    <section className="card ac-detail" aria-live="polite" aria-label={t("Details")}>
      <div className="ac-dhead"><span className="ac-icon ac-icon--big" data-tone={x.tone || undefined}>{x.icon}</span><div><h2>{x.says}</h2><p className="small">{when}</p></div></div>
      <dl className="ac-facts">
        <dt>{t("Who")}</dt><dd>{WHO[e.who] ?? e.who}</dd>
        {s.slug && <><dt>{t("Project")}</dt><dd>{s.slug}</dd></>}
        {e.terminal && <><dt>{t("Session")}</dt><dd className="mono">{s.name}</dd></>}
        {e.bot && <><dt>{t("Bot")}</dt><dd>{e.bot}</dd></>}
      </dl>
      {x.code && <pre className="ac-code">{x.code}</pre>}
      {steps && steps.length > 0 && (
        <ol className="ac-steps" aria-label={t("Steps")}>
          {steps.map((st, i) => (
            <li key={i} data-state={st.state}>
              <span className="ac-n">{i + 1}</span><b>{st.name}</b>
              <span className="small">{STEP[st.state] ?? st.state}{st.end_ms > st.start_ms && st.start_ms ? ` · ${took(st.end_ms - st.start_ms)}` : ""}</span>
              {st.state === "failed" && st.reason && <span className="ac-why">{st.reason}</span>}
            </li>
          ))}
        </ol>
      )}
      {x.quote && <p className="ac-quote">{e.kind === "session" ? `“${x.quote}”` : x.quote}</p>}
      {!x.code && !x.quote && !steps?.length && typeof x.sub === "string" && x.sub && x.sub !== s.slug && <p className="sub">{x.sub}</p>}
      {x.to && <div className="row"><button className="btn btn--secondary" onClick={() => go(x.to!)}>{x.open}</button></div>}
    </section>
  );
}
