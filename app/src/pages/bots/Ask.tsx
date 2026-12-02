import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { failed } from "../../api";
import { describe, Pending } from "../Inbox";
import { STATUS } from "../../status";
import { Asking } from "./types";
import { Md } from "./Markdown";
import { TABLE_WRITE, TableWrite } from "./TableWrite";
import { t } from "../../i18n";

export function ApprovalCard({ p, onError }: { p: Pending; onError: (m: string) => void }) {
  const go = useNav();
  const d = describe(p);
  const decide = (action: "allow" | "deny") => invoke("gate_decide", { id: p.id, action }).catch((e) => onError(String(e)));
  return (
    <div className="card card--pad card--attn" style={{ gap: 8 }}>
      <span className="eyebrow">{STATUS.needs.label}</span>
      <b>{d.title}</b>
      {p.tool_name === TABLE_WRITE ? <TableWrite session={p.session} input={p.tool_input} max={5} /> : <div className="trace" style={{ maxHeight: 120 }}>{d.body}</div>}
      <div className="row"><button className="btn btn--primary btn--sm" onClick={() => decide("allow")}>{t("Approve")}</button><button className="btn btn--secondary btn--sm" onClick={() => go({ page: "inbox", approve: p.session })}>{t("Edit")}</button><button className="btn btn--ghost btn--sm" onClick={() => decide("deny")}>{t("Deny")}</button></div>
    </div>
  );
}

/** Claude's own question, answered in the bot's terminal after Rinne checked that this question is on its screen. */
export function QuestionCard({ slug, ask, onDone, onError }: { slug: string; ask: Asking; onDone: () => void; onError: (m: string) => void }) {
  const [picked, setPicked] = useState<number[][]>(ask.questions.map(() => []));
  const [own, setOwn] = useState<string[]>(ask.questions.map(() => ""));
  const [busy, setBusy] = useState(false);
  const pick = (q: number, o: number, multi: boolean) => {
    setPicked(picked.map((p, i) => (i !== q ? p : !multi ? [o] : p.includes(o) ? p.filter((x) => x !== o) : [...p, o])));
    if (!multi) setOwn(own.map((t, i) => (i === q ? "" : t)));
  };
  const type = (q: number, t: string, multi: boolean) => {
    setOwn(own.map((x, i) => (i === q ? t : x)));
    if (!multi && t) setPicked(picked.map((p, i) => (i === q ? [] : p)));
  };
  const ready = ask.questions.every((_, i) => picked[i].length > 0 || own[i].trim());
  async function run(cmd: string, args: object, what: string) {
    setBusy(true);
    try { await invoke(cmd, { slug, id: ask.id, ...args }); onDone(); } catch (e) { onError(failed(what, e)); } finally { setBusy(false); }
  }
  return (
    <div className="card card--pad card--attn" role="group" aria-label={t("Question")} style={{ gap: 16 }}>
      <span className="eyebrow">{t("Asks you")}</span>
      {ask.questions.map((q, i) => (
        <fieldset key={i} className="bt-fieldset stack" style={{ gap: 8 }}>
          <legend style={{ fontWeight: 600 }}>{q.question}</legend>
          {q.multiSelect && <span className="small">{t("Choose one or more.")}</span>}
          {q.options.map((o, j) => (
            <label key={j} className="bt-opt" data-on={picked[i].includes(j)}>
              <input type={q.multiSelect ? "checkbox" : "radio"} name={`${ask.id}-${i}`} checked={picked[i].includes(j)} onChange={() => pick(i, j, q.multiSelect)} />
              <span className="sx-text"><b>{o.label}</b>{o.description && <span className="small">{o.description}</span>}</span>
            </label>
          ))}
          <input className="input" aria-label={t("Your own answer to: {question}", { question: q.question })} placeholder={t("Or write your own answer")} maxLength={2000} value={own[i]} onChange={(e) => type(i, e.target.value, q.multiSelect)} onKeyDown={(e) => { if (e.key === "Enter" && ready && !busy) { e.preventDefault(); run("bot_answer", { answers: picked.map((choices, k) => ({ choices, custom: own[k] })) }, "answer"); } }} />
        </fieldset>
      ))}
      <div className="row"><button className="btn btn--primary btn--sm" disabled={!ready || busy} onClick={() => run("bot_answer", { answers: picked.map((choices, k) => ({ choices, custom: own[k] })) }, "answer")}>{busy ? t("Answering…") : t("Answer")}</button><button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run("bot_answer_skip", {}, t("skip the question"))}>{t("Skip")}</button></div>
    </div>
  );
}

export function PlanCard({ slug, ask, onDone, onError }: { slug: string; ask: Asking; onDone: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function run(approve: boolean) {
    setBusy(true);
    try { await invoke("bot_plan", { slug, id: ask.id, approve }); onDone(); } catch (e) { onError(failed(approve ? t("approve the plan") : t("send the plan back"), e)); } finally { setBusy(false); }
  }
  return (
    <div className="card card--pad card--attn" style={{ gap: 12 }}>
      <span className="eyebrow">{t("Its plan")}</span>
      {ask.plan ? <Md text={ask.plan} /> : <span className="small">{t("The plan is on the bot’s screen. Open its session to read it.")}</span>}
      <div className="row" style={{ flexWrap: "wrap" }}><button className="btn btn--primary btn--sm" disabled={busy} onClick={() => run(true)}>{t("Approve plan")}</button><button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run(false)}>{t("Keep planning")}</button><span className="small">{t("Edits still follow its permission mode, and what leaves its copy still waits for you.")}</span></div>
    </div>
  );
}

/** Claude Code asks before it works with a folder you allowed in settings. */
export function FolderCard({ slug, folder, onDone, onError }: { slug: string; folder: string; onDone: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="card card--attn card--pad" style={{ gap: 8, alignItems: "flex-start" }}>
      <b>{t("Claude Code asks whether to add this folder")}</b>
      <span className="mono small" style={{ wordBreak: "break-all" }}>{folder}</span>
      <span className="small">{t("You listed it under Folders in this bot’s settings. Adding it lets Claude Code read and search there, and load that folder’s own skills and commands; writing there still waits for you.")}</span>
      <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => { setBusy(true); invoke("bot_allow_folder", { slug, folder }).then(onDone, (e) => onError(failed(t("add the folder"), e))).finally(() => setBusy(false)); }}>{busy ? t("Adding…") : t("Add this folder")}</button>
    </div>
  );
}
