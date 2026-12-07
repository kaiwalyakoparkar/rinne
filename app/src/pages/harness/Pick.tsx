// Pick mode: a bot chat or a session as exchanges with a tick each, what Rinne will take from each, then Build the job.
// docs/superpowers/plans/2026-12-07-harness-job-from-chat.md, screens 1 and 2. Styles: styles/harness-pick.css.
import { Fragment, ReactNode, useEffect, useId, useRef, useState } from "react";
import { count } from "../../api";
import { t } from "../../i18n";
import { useNav } from "../../shell/nav";
import claudeLogo from "../../assets/claude-code.svg";
import { Md } from "../bots/Markdown";
import { bubble } from "../bots/send";
import { dayOf, timeOf } from "../bots/types";
import { hx, type ChatPick, type ChatSource, type PickExchange, type PickItem, type PickMark } from "./hx";

const svg = (d: ReactNode, w = 1.6, size = 14) => <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
const ICON = {
  check: svg(<path d="M3 8.5l3.2 3L13 4.5" />, 1.9),
  pen: svg(<path d="M3 13l.8-3.2L10.6 3l2.4 2.4-6.8 6.8z" />),
  x: svg(<path d="M4 4l8 8M12 4l-8 8" />, 1.8),
  q: svg(<><circle cx="8" cy="8" r="6" /><path d="M6.4 6.3a1.7 1.7 0 0 1 3.2.6c0 1.1-1.6 1.4-1.6 2.4M8 11.6v.1" /></>),
  rule: svg(<path d="M3 4h10M3 8h10M3 12h6" />),
  step: svg(<path d="M6 4l4 4-4 4" />, 1.7, 12),
  pick: svg(<><rect x="2.5" y="2.5" width="11" height="11" rx="3" /><path d="M5.3 8.2l2 1.9 3.5-4" /></>, 1.6, 16),
};

/** Each mark: its chip, and what it means in the pane for one and for more. In the pane's order. */
const MARKS: Record<PickMark, { k: string; icon?: ReactNode; chip: string; one: string; many: string }> = {
  task: { k: "rule", icon: ICON.rule, chip: t("The task"), one: t("becomes what Claude starts with"), many: t("becomes what Claude starts with") },
  rule: { k: "rule", icon: ICON.rule, chip: t("A rule"), one: t("is added to what Claude starts with"), many: t("are added to what Claude starts with") },
  okayed: { k: "ok", icon: ICON.check, chip: t("You okayed it"), one: t("becomes an example as it is"), many: t("become examples as they are") },
  fixed: { k: "fixed", icon: ICON.pen, chip: t("Fixed by you"), one: t("becomes an example with your fix, and your words become a rule"), many: t("become examples with your fix, and your words become rules") },
  unsure: { k: "unsure", icon: ICON.q, chip: t("Not sure"), one: t("Rinne asks you if the answer was right"), many: t("Rinne asks you if the answers were right") },
  turned_down: { k: "no", icon: ICON.x, chip: t("Turned down"), one: t("Rinne asks you for the right answer"), many: t("Rinne asks you for the right answers") },
  chatter: { k: "rule", chip: t("Other"), one: t("read for context only"), many: t("read for context only") },
};
const Chip = ({ m }: { m: PickMark }) => <span className={`hfc-chip hfc-chip--${MARKS[m].k}`}>{MARKS[m].icon}{MARKS[m].chip}</span>;

const CALL = { allowed: ["ok", ICON.check, t("You approved it")], edited: ["fixed", ICON.pen, t("You edited it")], denied: ["no", ICON.x, t("You turned it down")] } as const;

/** The edited part of a call: what you took out struck through, what you put in marked. Cut at word edges. */
function changed(a: string, b: string): ReactNode {
  let i = 0, j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  while (i > 0 && /\w/.test(a[i - 1])) i--;
  while (j > 0 && /\w/.test(a[a.length - j])) j--;
  const out = a.slice(i, a.length - j), put = b.slice(i, b.length - j);
  return <>{a.slice(0, i)}{out && <del>{out}</del>}{out && put && " "}{put && <ins>{put}</ins>}{a.slice(a.length - j)}</>;
}

/** "Read issue #453, #455, #458": the words every step starts with, said once. */
function stepLine(steps: PickItem[]) {
  const w = steps.map((s) => s.text.split("\n")[0].split(" "));
  let k = 0;
  while (w.length > 1 && w.every((x) => x.length > k + 1 && x[k] === w[0][k])) k++;
  return k ? `${w[0].slice(0, k).join(" ")} ${w.map((x) => x.slice(k).join(" ")).join(", ")}` : w.map((x) => x.join(" ")).join(", ");
}

/** What the exchange ended with: your version of the last call it ran, else its last reply. */
function answer(ex: PickExchange): ReactNode {
  const call = ex.items.filter((i) => i.call && i.call.result !== "denied").pop()?.call;
  if (call) return <code className="hfc-lab hfc-ans">{call.edited ?? call.line}</code>;
  return <b className="hfc-ans">{ex.items.filter((i) => i.who === "bot").pop()?.text}</b>;
}

/** What Rinne will take from an exchange, in plain words. */
function reads(ex: PickExchange): ReactNode {
  const fix = ex.items.find((i) => i.id === ex.fix);
  const words = ex.mark === "fixed" && fix && (fix.call?.note || fix.text);
  switch (ex.mark) {
    case "fixed": case "okayed": return words ? t("Example: {answer} · rule {rule}", { answer: answer(ex), rule: <b><q>{words}</q></b> }) : t("Example: {answer}", { answer: answer(ex) });
    case "unsure": return t("You didn’t say. Rinne will ask you if it was right.");
    case "turned_down": return t("You turned it down. Rinne will ask you for the right answer.");
    case "task": return t("Becomes what Claude starts with");
    case "rule": return t("Added to what Claude starts with");
    default: return null;
  }
}

function Msg({ it, avatar }: { it: PickItem; avatar: ReactNode }) {
  const reacts = it.reactions?.length ? <div className="hfc-reacts">{it.reactions.map((r) => <span key={r}>{r}</span>)}</div> : null;
  if (it.who === "you") return <div className="bt-msg bt-msg--you"><div className="bt-you">{bubble(it.text).text}<span className="bt-time">{timeOf(it.at)}</span></div>{reacts}</div>;
  return <div className="bt-msg"><div className="bt-them">{avatar}<div style={{ flex: 1, minWidth: 0 }}><Md text={it.text} /><span className="bt-time">{timeOf(it.at)}</span>{reacts}</div></div></div>;
}

/** A call held in your Inbox, and what you did with it. `again`: it came after one you turned down. */
function Call({ call, again }: { call: NonNullable<PickItem["call"]>; again: boolean }) {
  const [k, icon, words] = CALL[call.result];
  const note = call.note && <q>{call.note}</q>;
  return (
    <div className="hfc-call">
      <div className="hd"><span>{again ? t("Tried again") : t("Wanted to run · held in your Inbox")}</span><span className={`hfc-chip hfc-chip--${k}`}>{icon}{words}</span></div>
      <code>{call.result === "edited" && call.edited ? changed(call.line, call.edited) : call.line}</code>
      {note && <div className="hfc-why">{call.result === "denied" ? t("Your reason: {note}", { note }) : t("Your note: {note}", { note })}</div>}
    </div>
  );
}

function Exchange({ ex, on, avatar, onTick }: { ex: PickExchange; on: boolean; avatar: ReactNode; onTick: () => void }) {
  // Steps fold into one line; a call you decided in the Inbox shows as its card.
  const parts: (PickItem | PickItem[])[] = [];
  for (const it of ex.items) {
    const last = parts[parts.length - 1];
    if (it.who === "step" && !it.call) { if (Array.isArray(last)) last.push(it); else parts.push([it]); } else parts.push(it);
  }
  const first = ex.items.find((i) => i.who !== "step")?.text.trim().split("\n")[0] ?? "";
  let prev: PickItem["call"];
  return (
    <div className="hfc-ex" data-on={on || undefined} data-mark={ex.mark}>
      <label className="hfc-tick"><input type="checkbox" checked={on} onChange={onTick} aria-label={t("Use “{x}”", { x: first.length > 60 ? `${first.slice(0, 60).trimEnd()}…` : first })} />{ICON.check}</label>
      <div className="hfc-exbody">
        {parts.map((p) => {
          if (Array.isArray(p)) return <div key={p[0].id} className="hfc-step">{ICON.step}<span>{count(p.length, "step")} · {stepLine(p)}</span></div>;
          if (!p.call) return <Msg key={p.id} it={p} avatar={avatar} />;
          const again = prev?.result === "denied";
          prev = p.call;
          return <Call key={p.id} call={p.call} again={again} />;
        })}
        {ex.mark !== "chatter" && <div className="hfc-reads"><Chip m={ex.mark} /><span>{reads(ex)}</span></div>}
      </div>
    </div>
  );
}

/** "Convert into Harness job" wears a gold dot until you first open pick mode, from anywhere. */
const SEEN = "harness-convert-seen";
export const convertIsNew = () => !localStorage.getItem(SEEN);

/** Pick mode for a bot chat (`head`: the chat's header, `avatar` and `name`: the bot's) or a session. Cancel leaves it. */
export function Pick({ source, head, avatar, name: known, onCancel }: { source: ChatSource; head?: ReactNode; avatar?: ReactNode; name?: string; onCancel: () => void }) {
  const go = useNav();
  const [data, setData] = useState<ChatPick | null>(null);
  const [err, setErr] = useState("");
  const [on, setOn] = useState<Set<string>>(new Set());
  const thread = useRef<HTMLDivElement>(null);
  const why = useId();
  const key = JSON.stringify(source);
  useEffect(() => localStorage.setItem(SEEN, "1"), []);
  useEffect(() => {
    let live = true;
    setData(null); setErr("");
    hx.chatRead(source).then((d) => { if (!live) return; setData(d); setOn(new Set(d.exchanges.filter((e) => e.picked).map((e) => e.id))); }, (e) => live && setErr(String(e).replace(/^Error:\s*/, "")));
    return () => { live = false; };
  }, [key]);
  useEffect(() => { if (data) thread.current?.querySelector("input")?.focus({ preventScroll: true }); }, [data]);

  const bot = source.kind === "bot";
  const name = data?.name ?? known ?? (source.kind === "session" ? source.name : source.slug);
  const picked = data?.exchanges.filter((e) => on.has(e.id)) ?? [];
  const n = picked.length;
  const tick = (id: string) => setOn((s) => { const x = new Set(s); if (!x.delete(id)) x.add(id); return x; });
  const face = avatar ?? <span className="hfc-cc"><img src={claudeLogo} alt="" width={16} height={16} /></span>;
  let lastDay = "";
  return (
    <div className="hfc">
      <div className="hfc-col">
        {head}
        <div className="hfc-pickbar">
          {ICON.pick}
          <span><b>{t("Pick where the job was done.")}</b> {bot ? t("Tick each exchange that shows it. Your fixes become rules.") : t("Tick each part that shows it. Your fixes become rules.")}</span>
          <button type="button" className="btn btn--ghost btn--sm" disabled={!data || n === data.exchanges.length} onClick={() => setOn(new Set(data!.exchanges.map((e) => e.id)))}>{t("Select all")}</button>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onCancel}>{t("Cancel")}</button>
        </div>
        <div className="scroll">
          <div className="hfc-thread" ref={thread} aria-busy={!data && !err}>
            {!data && !err && <p className="small" role="status">{bot ? t("Reading the chat…") : t("Reading the session…")}</p>}
            {err && <div className="card card--pad" role="alert"><b>{bot ? t("Could not read this chat.") : t("Could not read this session.")}</b><span className="small">{err}</span><div className="row"><button type="button" className="btn btn--secondary btn--sm" onClick={onCancel}>{t("Cancel")}</button></div></div>}
            {data && !data.exchanges.length && <div className="empty"><p>{bot ? t("This chat has nothing to pick yet.") : t("This session has nothing to pick yet.")}</p></div>}
            {data?.exchanges.map((ex) => {
              const d = dayOf(ex.items[0]?.at ?? "");
              const sep = !!d && d !== lastDay;
              if (sep) lastDay = d;
              return <Fragment key={ex.id}>{sep && <div role="separator" className="bt-day">{d}</div>}<Exchange ex={ex} on={on.has(ex.id)} avatar={face} onTick={() => tick(ex.id)} /></Fragment>;
            })}
          </div>
        </div>
      </div>
      <aside className="hfc-pane" aria-label={t("New Harness job")}>
        <header>
          <h2>{t("New Harness job")}</h2>
          <p className="small">{bot ? t("From this chat with {name}. Nothing runs until you start it.", { name }) : t("From session {name} in {where}. Nothing runs until you start it.", { name, where: data?.where ?? source.slug })}</p>
        </header>
        <div className="hfc-pbody">
          {data && <div className="hfc-picked" aria-live="polite">{t("{n} picked", { n: <b>{bot ? count(n, "exchange") : count(n, "part")}</b> })}</div>}
          {n > 0 && <ul className="hfc-legend">{(Object.keys(MARKS) as PickMark[]).map((m) => {
            const k = picked.filter((e) => e.mark === m).length;
            return k > 0 && <li key={m}><Chip m={m} /><span><span className="n">{k}</span><span className="to">{k === 1 ? MARKS[m].one : MARKS[m].many}</span></span></li>;
          })}</ul>}
          <p className="small" style={{ margin: 0 }}>{bot ? t("Rinne reads the chat, your reactions and pins. Nothing in it changes.") : t("Rinne reads the session and your Inbox decisions. Nothing in it changes.")}</p>
        </div>
        <div className="hfc-pfoot">
          <button type="button" className="btn btn--primary" disabled={!n} aria-describedby={why} onClick={() => go({ page: "newworkflow", fromChat: { source, picked: picked.map((e) => e.id) } })}>{t("Build the job")}</button>
          <span className="small" id={why}>{data && !n ? (bot ? t("Tick at least one exchange first.") : t("Tick at least one part first.")) : t("Rinne reads only what you picked, with no tools. About 30 seconds.")}</span>
        </div>
      </aside>
    </div>
  );
}
