import { ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import type { WsInfo } from "../Sessions";
import { DiffView } from "./Code";
import { icons } from "../../shell/Shell";
import { t } from "../../i18n";

export const FILE_TOOLS = ["Edit", "MultiEdit", "Write"]; // i18n: English (Claude Code tool names)

/** An Edit, MultiEdit or Write call waiting for approval, as a diff of the file now against what it would become
 * (src-tauri project.rs change_diff, which checks the path). Falls back to `plain` when it cannot be shown. */
export function CallDiff({ session, tool, input, plain }: { session: string; tool: string; input: Record<string, unknown>; plain: ReactNode }) {
  const [c, setC] = useState<{ at: string; rel: string; patch: string; new_file: boolean } | string | null>(null);
  const [side, setSide] = useState(false);
  useEffect(() => { setC(null); invoke<{ at: string; rel: string; patch: string; new_file: boolean }>("change_diff", { term: session, tool, input }).then(setC, (e) => setC(String(e))); }, [session, tool, JSON.stringify(input)]);
  if (c == null) return <p className="small">{t("Comparing with the file…")}</p>;
  if (typeof c === "string") return <><p className="small">{t("No diff to show: {c}", { c: c })}</p>{plain}</>;
  return (
    <div className="stack" style={{ gap: 6, minWidth: 0 }}>
      <div className="row small" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="mono in-trunc in-grow" title={c.rel}>{c.new_file ? t("New file ") : ""}{c.rel} · {c.at === "repo" ? "repo" : c.at.startsWith("session:") ? t("its own copy") : c.at === "notes" ? t("project notes") : t("attached folder")}</span>
        <div className="seg sx-seg" role="tablist" aria-label={t("Show changes")}>{([false, true] as const).map((s) => <button key={String(s)} role="tab" aria-selected={side === s} onClick={() => setSide(s)}>{s ? t("Side by side") : t("Inline")}</button>)}</div>
      </div>
      <div style={{ maxHeight: 320, overflow: "auto", display: "flex", border: "1px solid var(--line)", borderRadius: 8 }}><DiffView patch={c.patch} side={side} /></div>
    </div>
  );
}

/** "a", "a and b", "a, b and c". Strings give a string; nodes give nodes. */
export function listOf(xs: string[]): string;
export function listOf(xs: ReactNode[]): ReactNode;
export function listOf(xs: ReactNode[]): ReactNode {
  if (xs.length < 2) return xs[0] ?? "";
  const head = xs.slice(0, -1), last = xs[xs.length - 1];
  if (xs.every((x) => typeof x === "string")) return t("{list} and {last}", { list: head.join(", "), last: last as string });
  return t("{list} and {last}", { list: head.flatMap((x, i) => (i ? [", ", x] : [x])), last });
}

/** Files two sessions changed, each with a message to both. Sessions go by the title their branch shows on the Git
 * tab, their short name on hover. */
export function Overlaps({ ws, onError }: { ws: WsInfo; onError: (m: string) => void }) {
  const [sent, setSent] = useState<string[]>([]);
  async function coordinate(f: string, ss: string[]) {
    try {
      for (const s of ss) await invoke("session_message", { slug: ws.slug, to: s, text: `${ss.filter((x) => x !== s).join(" and ")} also changed ${f}. Agree with them (message_session) who edits it, before you change it further.` }); // to the agent: English
      setSent((x) => [...x, f]);
    } catch (e) { onError(failed(t("send the message"), e)); }
  }
  const title = (n: string) => { const s = ws.sessions.find((x) => x.name === n); return s?.title || s?.cc_title || s?.task || n; };
  return <>
    {Object.entries(ws.overlaps).map(([f, ss]) => (
      <div key={f} role="alert" className="card gt-alert">
        <div className="gt-alert-text">
          <p className="gt-alert-head">{icons.alert}<span><span className="mono">{f}</span>{" "}{t("is changed by")}{" "}{listOf(ss.map((s) => <b key={s} title={s}>{title(s)}</b>))}.</span></p>
          <p className="small">{t("Whoever merges second is put on top of the newer {base} first, and may hit a conflict.", { base: ws.base })}</p>
        </div>
        {sent.includes(f) ? <span className="small gt-sent" role="status">{t("Sent to both sessions.")}</span>
          : <button className="btn btn--secondary btn--sm" onClick={() => coordinate(f, ss)}>{t("Ask them to coordinate")}</button>}
      </div>
    ))}
  </>;
}
