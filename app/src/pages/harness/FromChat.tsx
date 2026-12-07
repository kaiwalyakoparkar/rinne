// The job sheet: a Harness job written from the exchanges you picked in a bot chat or a session. What Rinne could tell
// from the chat is plain text; what it could not is a gold blank. Saved as a draft as you go, like the setup, and Start
// practising stays off until no blank is left. Plan: docs/superpowers/plans/2026-12-07-harness-job-from-chat.md.
import { ReactNode, useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { api, failed } from "../../api";
import { needYou, Route, useNav } from "../../shell/nav";
import { listBots, timeOf } from "../bots/types";
import { Answer, AnswerKind, answerText, ChatSource, CheckKind, counted, Draft, Example, FromChatMark, Gap, gaps, hx, MIN_EXAMPLES, parseRows, pending, uniqueName, withAside } from "./hx";
import type { FromChat as Built } from "./hx";
import { AnswerCell } from "./Examples";
import { CheckPicker, checkBlocker, RECOMMENDED } from "./Check";
import { blocker, MADE_KEY, PracticeStep, store } from "./Setup";
import { PRESET_WORDS } from "./words";

const svg = (d: ReactNode) => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
const I = { check: svg(<path d="M3 8.5l3.2 3L13 4.5" />), pen: svg(<path d="M3 13l.8-3.2L10.6 3l2.4 2.4-6.8 6.8z" />), back: svg(<path d="M10 3L5 8l5 5" />) };

/** "An answer is right when …", by check. */
const JUDGE: Record<CheckKind, string> = {
  exact: t("it is exactly the right answer"), labels: t("every tag matches"), contains: t("it says the words you listed"), number: t("the number is close enough"),
  fields: t("every field matches"), claude: t("Claude says it fits your description"), python: t("your Python check passes"),
};
/** Why the recommended check was picked, by kind of answer. */
const PICKED: Record<AnswerKind, string> = {
  labels: t("Picked because the answers are tags"), choice: t("Picked because each answer is one choice"), yesno: t("Picked because the answers are yes or no"),
  fields: t("Picked because the answers are fields"), text: t("Picked because the answers are free text"),
};
const SHOWN = 200; // ponytail: as the setup's table; the rest are kept as they are.
/** An input that starts with an issue number: "#455" is shown bold and names the row. */
const NUM = /^\s*(?:(?:issue|pull request|tag)\s+)?(#\d+)[:.]?\s*/i;
const rowName = (e: Example, i: number) => e.input.match(NUM)?.[1] ?? t("example {n}", { n: i + 1 });
const issueNo = (s: string) => s.match(/#(\d+)/)?.[1];
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const bare = (line: string) => line.replace(/^\s*[-*•]\s*/, "").trim();
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const takenNames = () => Promise.all([api.workflowList().catch(() => []), hx.drafts().catch(() => [])]).then(([ws, ds]) => [...ws.flatMap((w) => [w.name, w.title]), ...ds.map((x) => x.name)]);

function Ans({ a, kind }: { a: Answer; kind: AnswerKind }) {
  if (Array.isArray(a)) return a.length ? <span className="hfc-labs">{a.map((x) => <span key={x} className="hfc-lab">{x}</span>)}</span> : <span className="small">{t("No tags")}</span>;
  const s = answerText(a);
  return !s ? <span className="small">—</span> : kind === "choice" || kind === "yesno" ? <span className="hfc-lab">{s}</span> : <span>{s}</span>;
}

/** How Rinne knows a row's answer, for the rows that are not blanks. */
function known(m: FromChatMark | undefined, session: boolean): { text: string; ok: boolean } {
  if (!m) return { text: t("You added it"), ok: true };
  if (m.status === "fixed") { const was = answerText(m.first_answer ?? null); return { text: was ? t("You fixed it (it said {a})", { a: was }) : t("You fixed it"), ok: false }; }
  if (m.status === "retold") return { text: t("You edited it"), ok: false };
  return { text: m.evidence === "sheet" ? t("You said it was right") : session ? t("You approved it") : t("You okayed it"), ok: true };
}

type Build = { source: ChatSource; picked: string[] };

export function FromChat({ build, draft: saved, savedAs: was, onError }: { build?: Build; draft?: Draft; savedAs?: string; onError: (m: string) => void }) {
  const go = useNav();
  const [d, setD] = useState<Draft | null>(saved ?? null);
  const [state, setState] = useState<"building" | "ready" | "error" | "nofit">(saved ? "ready" : "building");
  const [attempt, setAttempt] = useState(0);
  const [writing, setWriting] = useState(false);
  const [err, setErr] = useState("");
  const [whyNot, setWhyNot] = useState("");
  const [fresh, setFresh] = useState(false);
  const [saving, setSaving] = useState<"" | "saving" | "saved">(saved ? "saved" : "");
  const [botName, setBotName] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<"" | "say" | "instr" | "check" | "practice" | "paste">("");
  const [editing, setEditing] = useState<{ id: string; a: Answer } | null>(null);
  const [settled, setSettled] = useState<string[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullNote, setPullNote] = useState("");
  const h1 = useRef<HTMLHeadingElement>(null);
  const nameWas = useRef("");
  const savedAs = useRef(was ?? "");
  const gone = useRef(false);
  const first = useRef(true);
  // One build per attempt, kept across React's dev double-mount so the model is called once.
  const job = useRef<{ n: number; p: Promise<Built> } | null>(null);
  const source = build?.source ?? saved?.from_chat?.source;
  const session = source?.kind === "session";
  const backTo: Route = source?.kind === "session" ? { page: "sessions", session: `${source.slug}--${source.name}` } : { page: "bots", bot: source?.slug };
  const backText = source?.kind === "session" ? t("Back to session {name}", { name: source.name }) : botName ? t("Back to the chat with {bot}", { bot: botName }) : t("Back to the chat");
  const backShort = session ? t("Back to the session") : t("Back to the chat");

  function save(x: Draft) {
    if (gone.current || !x.name.trim()) return;
    setSaving("saving");
    hx.draftSave(x, savedAs.current || undefined).then(() => { savedAs.current = x.name; setSaving("saved"); }, (e) => { setSaving(""); onError(failed(t("save the draft"), e)); });
  }
  useEffect(() => {
    if (!build) return;
    let live = true;
    setState("building"); setWriting(false);
    if (job.current?.n !== attempt) job.current = { n: attempt, p: hx.fromChat(build.source, build.picked) };
    // ponytail: the backend reports no progress; reading the picked part is quick, the rest is the one model call.
    const tm = setTimeout(() => live && setWriting(true), 1500);
    job.current.p.then(async (r) => {
      const x = r.fits ? { ...r.draft, name: uniqueName(r.draft.name.trim() || t("New job"), await takenNames()) } : r.draft;
      if (!live) return;
      setD(x);
      if (!r.fits) { setWhyNot(r.why_not); setState("nofit"); return; }
      setFresh(true); setState("ready"); save(x); // saved at once: leaving now loses nothing
    }, (e) => { if (live) { setErr(String(e).replace(/^Error:\s*/, "")); setState("error"); } }).finally(() => clearTimeout(tm));
    return () => { live = false; clearTimeout(tm); };
  }, [attempt]);
  useEffect(() => { if (source?.kind === "bot") listBots().then((bs) => setBotName(bs.find((b) => b.slug === source.slug)?.name ?? "")).catch(() => {}); }, []);
  useEffect(() => { h1.current?.focus(); }, [state]);
  // Saved as you go, like the setup (the first version was saved when it arrived, or was loaded).
  useEffect(() => {
    if (!d || state !== "ready") return;
    if (first.current) { first.current = false; return; }
    const h = setTimeout(() => save(d), 600);
    return () => clearTimeout(h);
  }, [d]);

  const set = (p: Partial<Draft>) => setD((x) => (x ? { ...x, ...p } : x));
  const mark = (id: string, m: FromChatMark) => setD((x) => (x?.from_chat ? { ...x, from_chat: { ...x.from_chat, marks: { ...x.from_chat.marks, [id]: m } } } : x));
  const settle = (id: string) => { setSettled((s) => [...s, id]); setTimeout(() => setSettled((s) => s.filter((x) => x !== id)), 800); };
  const toggle = (k: typeof open) => setOpen((o) => (o === k ? "" : k));

  async function start() {
    if (!d) return;
    setBusy(true); gone.current = true;
    try {
      const name = await hx.create({ ...d, name: d.name.trim(), examples: withAside(d.examples) }, true);
      store.set(MADE_KEY, "1");
      go({ page: "workflow", name });
    } catch (e) { gone.current = false; onError(failed(t("start practising"), e)); } finally { setBusy(false); }
  }
  /** Not a repeatable job: today's four questions, filled with what was found. */
  async function byHand() {
    if (!d) return;
    const { from_chat: _, ...rest } = d;
    const x: Draft = { ...rest, name: uniqueName(d.name.trim() || t("New job"), await takenNames()), step: 0 };
    try { await hx.draftSave(x); go({ page: "newworkflow", draft: x.name, step: 0 }); } catch (e) { onError(failed(t("save the draft"), e)); }
  }

  const head = (title: ReactNode) => <>
    <div className="hfc-top">
      <button type="button" className="hfc-back" onClick={() => go(backTo)}>{I.back}{backText}</button>
      <span className="small" aria-live="polite">{saving === "saving" ? t("Saving draft…") : saving === "saved" ? t("Draft saved") : ""}</span>
    </div>
    {title}
  </>;

  if (state !== "ready" || !d) {
    const n = build?.picked.length ?? 0;
    return (
      <>
        <div className="main--centered hfc-page"><div>
          {head(<div className="hfc-title"><h1 ref={h1} tabIndex={-1}>{t("New Harness job")}</h1></div>)}
          {state === "building" && <>
            <div className="hfc-status" role="status">
              <span className="hfc-dots" aria-hidden="true"><i /><i /><i /></span>
              <span>{writing ? t("Writing the job… up to a minute.") : session ? t("Reading the {n} parts of the session you picked…", { n }) : t("Reading the {n} exchanges you picked…", { n })}</span>
              <span className="small hfc-status-r">{t("Uses no tools. Changes nothing.")}</span>
            </div>
            <div className="hfc-sheet" aria-hidden="true">
              <section className="hfc-sec"><div className="hfc-ghost"><i style={{ width: "70%" }} /></div></section>
              <section className="hfc-sec"><h2>{t("What Claude starts with")}</h2><div className="hfc-ghost"><i style={{ width: "92%" }} /><i style={{ width: "60%" }} /><i style={{ width: "75%" }} /></div></section>
              <section className="hfc-sec"><h2>{t("Examples")}</h2><div className="hfc-ghost"><i style={{ width: "96%" }} /><i style={{ width: "90%" }} /><i style={{ width: "94%" }} /><i style={{ width: "88%" }} /></div></section>
              <section className="hfc-sec"><div className="hfc-ghost"><i style={{ width: "55%" }} /></div></section>
            </div>
          </>}
          {state === "error" && (
            <div className="hfc-fail" role="alert">
              <b>{t("Rinne could not write the job.")}</b>
              <p>{err}</p>
              <div className="row"><button type="button" className="btn btn--primary btn--sm" onClick={() => setAttempt((a) => a + 1)}>{t("Try again")}</button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => go(backTo)}>{backShort}</button></div>
            </div>
          )}
          {state === "nofit" && (
            <div className="hfc-fail">
              <b>{t("This does not look like a job that repeats.")}</b>
              <p>{whyNot}</p>
              <div className="row"><button type="button" className="btn btn--primary btn--sm" onClick={() => go(backTo)}>{backShort}</button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={byHand}>{t("Set it up by hand")}</button></div>
            </div>
          )}
        </div></div>
        {state === "building" && <div className="hfc-foot"><div><span /><span className="hfc-go"><span>{t("Writing the job…")}</span><button type="button" className="btn btn--primary" disabled>{t("Start practising")}</button></span></div></div>}
      </>
    );
  }

  const fc = d.from_chat ?? { source: source!, title: "", picked: 0, marks: {}, rules: [], doubts: [] };
  const todo = gaps(d, true, { job: blocker(d, 0), check: checkBlocker(d.check) });
  const n = counted(d), need = MIN_EXAMPLES - n;
  const lines = d.instructions.split("\n");
  const rules = fc.rules.filter((r) => lines.some((l) => bare(l) === r.text.trim()));
  const base = lines.filter((l) => !rules.some((r) => bare(l) === r.text.trim())).join("\n").trim();
  /** The sections write themselves in, top to bottom, when the build has just arrived; the strip comes last. */
  const reveal = (i: number, cls: string) => (fresh ? { className: `${cls} hfc-reveal`, style: { animationDelay: `${i * 110}ms` } } : { className: cls });
  const where = (g: Gap) => (g.kind === "row" ? `hfc-ex-${g.id}` : g.kind === "more" ? "hfc-more" : g.kind === "doubt" ? `hfc-doubt-${g.i}` : g.kind === "check" ? "hfc-check" : "hfc-instr");
  function jump(g: Gap) {
    const el = document.getElementById(where(g));
    el?.scrollIntoView({ behavior: still() ? "auto" : "smooth", block: "center" });
    el?.querySelector<HTMLElement>("button, input, textarea")?.focus({ preventScroll: true });
  }
  function gapText(g: Gap): string {
    if (g.kind === "row") {
      const i = d!.examples.findIndex((e) => e.id === g.id), e = d!.examples[i], x = rowName(e, i);
      return g.status === "unsure" ? t("Was “{a}” right for {x}?", { a: answerText(e.answer), x }) : g.status === "suggested" ? t("Claude’s answer for {x}", { x }) : t("The right answer for {x}", { x });
    }
    if (g.kind === "more") return g.n === 1 ? t("1 more example") : t("{n} more examples", { n: g.n });
    if (g.kind === "doubt") { const q = fc.doubts[g.i].question; return q.length > 48 ? `${q.slice(0, 46)}…` : q; }
    if (g.kind === "fits") return t("Not a job that repeats");
    return g.text;
  }
  const yes = (e: Example) => { mark(e.id, { ...fc.marks[e.id], status: "okayed", evidence: "sheet" }); settle(e.id); };
  function saveFix() {
    const e = editing && d!.examples.find((x) => x.id === editing.id);
    if (!e || !editing) return;
    const m = fc.marks[e.id], same = answerText(editing.a) === answerText(e.answer);
    setD((x) => x && { ...x, examples: x.examples.map((y) => (y.id === e.id ? { ...y, answer: editing.a } : y)) });
    if (m && !(same && !pending(m))) mark(e.id, same ? { ...m, status: "okayed", evidence: "sheet" } : { ...m, status: "fixed", evidence: "sheet", first_answer: m.first_answer ?? e.answer });
    setEditing(null); settle(e.id);
  }
  const answerDoubt = (i: number, a: string) => setD((x) => (x?.from_chat ? { ...x, instructions: `${x.instructions.trimEnd()}\n${a}`, from_chat: { ...x.from_chat, doubts: x.from_chat.doubts.map((q, j) => (j === i ? { ...q, answer: a } : q)) } } : x));
  /** "Pull N from <repo>'s open issues": issues not already among the examples, with Claude's suggested answers, which
   * stay blanks until you say yes or fix them. */
  async function pull() {
    const repo = fc.more_from?.repo;
    if (!repo || need <= 0) return;
    setPulling(true); setPullNote("");
    try {
      const nums = new Set(d!.examples.map((e) => issueNo(e.input)).filter(Boolean)), ins = new Set(d!.examples.map((e) => e.input.trim())), ids = new Set(d!.examples.map((e) => e.id));
      const got = (await hx.importGithub({ repo, kind: "issues", state: "open", limit: need + d!.examples.length, takeLabels: false }))
        .filter((e) => !ins.has(e.input.trim()) && !nums.has(issueNo(e.input))).slice(0, need);
      if (!got.length) { setPullNote(t("{repo} has no open issues that are not already here.", { repo })); return; }
      let said: Answer[] = [];
      try { said = await hx.suggest(d!, got.map((e) => e.input)); } catch (e) { onError(failed(t("get Claude’s suggestions"), e)); }
      const rows = got.map((e, i) => ({ ...e, id: ids.has(e.id) ? `${e.id}-${i}` : e.id, answer: said[i] ?? null, aside: false }));
      setD((x) => x?.from_chat ? { ...x, examples: [...x.examples, ...rows], from_chat: { ...x.from_chat, marks: { ...x.from_chat.marks, ...Object.fromEntries(rows.map((r) => [r.id, { status: answerText(r.answer) ? "suggested" : "needs_answer" } as FromChatMark])) } } } : x);
      setPullNote(t("{n} issues pulled from {repo}: {list}. Say yes or fix each above.", { n: rows.length, repo: repo.split("/").pop() ?? repo, list: rows.map((r) => r.input.match(/#\d+/)?.[0] ?? "").filter(Boolean).join(", ") }));
    } catch (e) { onError(failed(t("bring in the GitHub issues"), e)); } finally { setPulling(false); }
  }
  const p = d.practice;
  const whyOff = todo.length === 1 ? t("Fill the gold blank first") : todo.length ? t("Fill the {n} gold blanks first", { n: todo.length }) : "";
  const kindLine = d.answer_kind === "labels" ? t("It answers with tags from: {list}", { list: <Ans a={d.choices ?? []} kind="labels" /> })
    : d.answer_kind === "choice" ? t("It answers with one of: {list}", { list: <Ans a={d.choices ?? []} kind="labels" /> })
    : d.answer_kind === "yesno" ? t("It answers yes or no.") : d.answer_kind === "fields" ? t("It fills in: {list}", { list: <Ans a={d.check.fields ?? []} kind="labels" /> }) : t("It answers in free text.");

  return (
    <>
      <div className="main--centered hfc-page"><div>
        {head(
          <div className="hfc-title">
            {renaming ? (
              <input className="input hfc-name" autoFocus aria-label={t("Name")} value={d.name} onChange={(e) => set({ name: e.target.value })}
                onBlur={() => { if (!d.name.trim()) set({ name: nameWas.current }); setRenaming(false); }}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { set({ name: nameWas.current }); setRenaming(false); } }} />
            ) : <><h1 ref={h1} tabIndex={-1}>{d.name}</h1><button type="button" className="btn btn--ghost btn--sm" onClick={() => { nameWas.current = d.name; setRenaming(true); }}>{t("Rename")}</button></>}
          </div>,
        )}
        <p className="hfc-src">
          {t("Built from {what} in {where}.", { what: <b>{session ? (fc.picked === 1 ? t("1 part") : t("{n} parts", { n: fc.picked })) : fc.picked === 1 ? t("1 exchange") : t("{n} exchanges", { n: fc.picked })}</b>, where: <b>{fc.title}</b> })}{" "}
          {rules.length === 1 ? t("Your fix became a rule.") : rules.length > 1 ? t("Your {n} fixes became rules.", { n: rules.length }) : ""}{" "}
          {t("Change anything you like.")}
        </p>
        <div data-done={!todo.length || undefined} {...reveal(4, "hfc-needs")}>
          {todo.length ? <>
            <b aria-live="polite">{needYou(todo.length)}</b>
            {todo.slice(0, 4).map((g) => <button key={where(g)} type="button" onClick={() => jump(g)}>{gapText(g)}</button>)}
            {todo.length > 4 && <span>{t("and {n} more", { n: todo.length - 4 })}</span>}
            <span className="hfc-rest">{session ? t("The rest came from the session.") : t("The rest came from the chat.")}</span>
          </> : <><b aria-live="polite">{I.check}{t("Everything is filled in.")}</b><span>{t("Read it once, then start practising.")}</span></>}
        </div>

        <div className="hfc-sheet">
          <section aria-label={t("What it does")} {...reveal(0, "hfc-sec")}>
            {open === "say" ? (
              <div className="stack" style={{ gap: 14 }}>
                <label className="field">{t("What it does, in one sentence")}<input className="input" autoFocus value={d.job} onChange={(e) => set({ job: e.target.value })} /></label>
                {(d.answer_kind === "labels" || d.answer_kind === "choice") && (
                  <label className="field">{d.answer_kind === "labels" ? t("The tags it may use") : t("The choices it may pick from")}
                    <input className="input" defaultValue={(d.choices ?? []).join(", ")} onChange={(e) => { const c = list(e.target.value); set({ choices: c, check: { ...d.check, allowed: c } }); }} />
                    <span className="small hx-plain">{t("Separate them with commas.")}</span></label>
                )}
                <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen("")}>{t("Done")}</button></div>
              </div>
            ) : (
              <div className="hfc-h"><p className="hfc-say">{d.job && <>{d.job}{" "}</>}{kindLine}</p><button type="button" className="btn btn--ghost btn--sm" onClick={() => toggle("say")}>{t("Edit")}</button></div>
            )}
          </section>

          <section id="hfc-instr" aria-labelledby="hfc-instr-h" {...reveal(1, "hfc-sec")}>
            <div className="hfc-h"><h2 id="hfc-instr-h">{t("What Claude starts with")}</h2><button type="button" className="btn btn--ghost btn--sm" onClick={() => toggle("instr")}>{open === "instr" ? t("Done") : t("Edit")}</button></div>
            {open === "instr" ? <textarea className="textarea" rows={8} autoFocus aria-labelledby="hfc-instr-h" value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} />
              : !d.instructions.trim() ? <div className="hfc-blank"><em>{blocker(d, 0)}</em><button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen("instr")}>{t("Write them")}</button></div>
              : <div className="hfc-instr">
                  {base && <p className="hfc-pre">{base}</p>}
                  {rules.map((r) => <div key={r.text} className="hfc-rule"><span>{r.text}</span><span className="hfc-from">{I.pen}{r.at ? t("Your fix, {at}", { at: timeOf(r.at) || r.at }) : t("Your fix")}</span></div>)}
                </div>}
            {fc.doubts.map((x, i) => !x.answer?.trim() && <Doubt key={i} id={`hfc-doubt-${i}`} q={x.question} onAnswer={(a) => answerDoubt(i, a)} />)}
          </section>

          <section aria-labelledby="hfc-ex-h" {...reveal(2, "hfc-sec")}>
            <div className="hfc-h"><h2 id="hfc-ex-h">{t("Examples")}</h2>
              <span className="small">{n >= MIN_EXAMPLES ? t("{n} examples.", { n }) : t("{n} of the {min} it needs.", { n, min: MIN_EXAMPLES })} {t("A few are kept aside to check, at the end, that it really improved.")}</span></div>
            <div className="hfc-rows" role="table" aria-labelledby="hfc-ex-h">
              <div role="row" className="hx-sr"><span role="columnheader">{t("What Claude gets")}</span><span role="columnheader">{t("The right answer")}</span><span role="columnheader">{t("How Rinne knows")}</span></div>
              {d.examples.slice(0, SHOWN).map((e, i) => {
                const m = fc.marks[e.id], x = rowName(e, i), ed = editing?.id === e.id, blank = pending(m), k = known(m, session), hit = e.input.match(NUM);
                return (
                  <div key={e.id} id={`hfc-ex-${e.id}`} role="row" className="hfc-row" data-blank={blank || undefined} data-editing={ed || undefined} data-settle={settled.includes(e.id) || undefined}>
                    <span role="cell" className="hfc-in" title={e.input}>{hit ? <><b>{hit[1]}</b>{e.input.slice(hit[0].length)}</> : e.input}</span>
                    <span role="cell" className="hfc-ans">{ed ? <AnswerCell d={d} value={editing!.a} onChange={(a) => setEditing({ id: e.id, a })} label={t("The right answer for {x}", { x })} /> : <Ans a={m?.status === "needs_answer" ? null : e.answer} kind={d.answer_kind} />}</span>
                    <span role="cell" className="hfc-how">
                      {ed ? <span className="hfc-ask"><button type="button" className="btn btn--primary btn--sm" disabled={!answerText(editing!.a).trim()} onClick={saveFix}>{t("Save")}</button><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditing(null)}>{t("Cancel")}</button></span>
                        : blank ? <span className="hfc-ask">
                            <em>{m!.status === "unsure" ? t("You didn’t say. Was it right?") : m!.status === "suggested" ? t("Claude suggests. Right?") : t("You turned it down. What is right?")}</em>
                            {m!.status !== "needs_answer" && <button type="button" className="btn btn--secondary btn--sm" aria-label={t("Yes, the answer for {x} is right", { x })} onClick={() => yes(e)}>{t("Yes")}</button>}
                            <button type="button" className="btn btn--ghost btn--sm" aria-label={t("Fix the answer for {x}", { x })} onClick={() => setEditing({ id: e.id, a: e.answer ?? m!.first_answer ?? (d.answer_kind === "labels" ? [] : "") })}>{m!.status === "needs_answer" ? t("Answer it") : t("Fix it")}</button>
                          </span>
                        : <button type="button" className={`hfc-from${k.ok ? " hfc-from--ok" : ""}`} title={t("Change the answer")} aria-label={`${k.text}. ${t("Change the answer for {x}", { x })}`} onClick={() => setEditing({ id: e.id, a: e.answer ?? (d.answer_kind === "labels" ? [] : "") })}>{k.ok ? I.check : I.pen}{k.text}</button>}
                    </span>
                  </div>
                );
              })}
            </div>
            {d.examples.length > SHOWN && <p className="small">{t("and {n} more, kept as they are", { n: d.examples.length - SHOWN })}</p>}
            {need > 0 ? (
              <div className="hfc-blank hfc-more" id="hfc-more">
                <span><em>{need === 1 ? t("1 more needed.") : t("{n} more needed.", { n: need })}</em>{" "}
                  {fc.more_from ? t("Claude suggests an answer for each new issue; you say yes or fix each, like in the chat.") : t("Paste them from a spreadsheet, or bring in a file.")}
                  {pullNote && <span className="hfc-note">{pullNote}</span>}</span>
                <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                  {fc.more_from && <button type="button" className="btn btn--primary btn--sm" disabled={pulling} onClick={pull}>{pulling ? t("Pulling them in…") : t("Pull {n} from {repo}’s open issues", { n: need, repo: fc.more_from.repo.split("/").pop() ?? fc.more_from.repo })}</button>}
                  <button type="button" className="btn btn--secondary btn--sm" aria-expanded={open === "paste"} onClick={() => toggle("paste")}>{t("Paste them")}</button>
                </span>
              </div>
            ) : pullNote && <p className="hfc-pulled">{I.check}{pullNote}</p>}
            {open === "paste" && <Paste d={d} onAdd={(rows) => { set({ examples: [...d.examples, ...rows] }); setOpen(""); }} onClose={() => setOpen("")} onError={onError} />}
          </section>

          <section id="hfc-check" aria-label={t("How an answer is judged")} {...reveal(3, "hfc-sec")}>
            {open === "check" ? <>
              <div className="hfc-h"><h2>{t("How an answer is judged")}</h2><button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen("")}>{t("Done")}</button></div>
              <CheckPicker check={d.check} setCheck={(check) => set({ check })} choices={d.choices} examples={d.examples} kind={d.answer_kind} recommended={RECOMMENDED[d.answer_kind]} onError={onError} />
            </> : checkBlocker(d.check) ? <div className="hfc-blank"><em>{checkBlocker(d.check)}</em><button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen("check")}>{t("Fill it in")}</button></div>
              : <div className="hfc-h hfc-judge"><span>{t("An answer is right when {rule}", { rule: <span className="hfc-tok">{JUDGE[d.check.kind]}</span> })}</span>
                  <span className="small">{d.check.kind === RECOMMENDED[d.answer_kind] && <>{PICKED[d.answer_kind]}{" · "}</>}<button type="button" className="btn btn--ghost btn--sm" onClick={() => setOpen("check")}>{t("Change")}</button></span></div>}
          </section>

          {open === "practice" && (
            <section className="hfc-sec" id="hfc-practice" aria-labelledby="hfc-pr-h">
              <div className="hfc-h"><h2 id="hfc-pr-h">{t("How much should it practise?")}</h2><button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen("")}>{t("Done")}</button></div>
              <PracticeStep d={d} set={set} onError={onError} />
            </section>
          )}
        </div>
      </div></div>
      <div className="hfc-foot"><div>
        <span>{t("Practice: {preset} · {ask}", { preset: PRESET_WORDS[p.preset].title, ask: p.ask_each ? t("asks you before each change it tries") : t("changes its instructions on its own") })}{" "}
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={open === "practice"} onClick={() => { toggle("practice"); setTimeout(() => document.getElementById("hfc-practice")?.scrollIntoView({ behavior: still() ? "auto" : "smooth", block: "start" }), 0); }}>{t("Change")}</button></span>
        <span className="hfc-go"><span id="hfc-why">{whyOff}</span>
          <button type="button" className="btn btn--primary" disabled={busy || !!todo.length} aria-describedby="hfc-why" onClick={start}>{busy ? t("Starting…") : t("Start practising")}</button></span>
      </div></div>
    </>
  );
}

/** A question Claude had about the job: your short answer is added to the instructions. */
function Doubt({ id, q, onAnswer }: { id: string; q: string; onAnswer: (a: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="hfc-blank hfc-doubt" id={id}>
      <label className="field"><em>{q}</em><input className="input" value={v} onChange={(e) => setV(e.target.value)} placeholder={t("Your answer is added to the instructions")} onKeyDown={(e) => { if (e.key === "Enter" && v.trim()) onAnswer(v.trim()); }} /></label>
      <button type="button" className="btn btn--secondary btn--sm" disabled={!v.trim()} onClick={() => onAnswer(v.trim())}>{t("Add it")}</button>
    </div>
  );
}

/** "Paste them": rows from a spreadsheet, or a file, as in the setup's examples step. */
function Paste({ d, onAdd, onClose, onError }: { d: Draft; onAdd: (rows: Example[]) => void; onClose: () => void; onError: (m: string) => void }) {
  const [text, setText] = useState("");
  const rows = text.trim() ? parseRows(text, d.answer_kind, d.check.fields) : [];
  async function file() {
    try { const got = await hx.importFile(); if (got.length) onAdd(got); } catch (e) { onError(failed(t("read the file"), e)); }
  }
  return (
    <div className="hx-panel hfc-paste">
      <label className="field">{t("Paste rows from a spreadsheet")}
        <textarea className="textarea mono" rows={5} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={t("What Claude gets [tab] The right answer")} />
        <span className="small hx-plain">{t("One example per line. Columns split by a tab, or by the first comma.")}</span>
      </label>
      <div className="row">
        <button type="button" className="btn btn--primary btn--sm" disabled={!rows.length} onClick={() => onAdd(rows)}>{t("Add {n} examples", { n: rows.length })}</button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={file}>{t("Import a file")}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>{t("Cancel")}</button>
      </div>
    </div>
  );
}
