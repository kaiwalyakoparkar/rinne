// The Inbox card of a bot's table_write: who wants to change which table, and the rows, as a small table.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { count } from "../../api";
import { t } from "../../i18n";

export const TABLE_WRITE = "mcp__sessions__table_write";
type Change = { action: "add" | "edit" | "delete"; cells: string[]; changed: number[]; problem: string; bad: [number, string][] };
type Preview = { bot: string; table: string; columns: string[]; changes: Change[]; fails: string };
type Input = { table?: string; add?: unknown[]; update?: unknown[]; delete?: unknown[] };

/** "add 2 rows, delete 1 row", from the call itself (no lookup), for titles and lists. */
export function tableWriteSummary(input: Record<string, unknown>): string {
  const i = input as Input;
  const n = (l?: unknown[]) => (Array.isArray(l) ? l.length : 0);
  const parts = ([["add", n(i.add)], ["edit", n(i.update)], ["delete", n(i.delete)]] as [string, number][]).filter(([, k]) => k > 0).map(([w, k]) => `${w} ${count(k, "row")}`);
  return parts.join(", ") || t("no rows");
}

const VERB = { add: t("Add"), edit: t("Edit"), delete: t("Delete") };

export function TableWrite({ session, input, max }: { session: string; input: Record<string, unknown>; max?: number }) {
  const [p, setP] = useState<Preview | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => { invoke<Preview>("table_write_preview", { session, input }).then(setP, (e) => setWhy(String(e))); }, [session, JSON.stringify(input)]);
  if (why) return <div className="stack" style={{ gap: 6 }}><span className="small" role="alert">{t("Rinne could not read this change against the table: {why}", { why: why })}</span><div className="trace" style={{ maxHeight: 160 }}>{JSON.stringify(input, null, 2)}</div></div>;
  if (!p) return <span className="small">{t("Reading the table…")}</span>;
  const shown = p.changes.slice(0, max ?? 50);
  return (
    <div className="stack" style={{ gap: 6 }}>
      {p.fails && <div className="tb-fails" role="alert"><b>{t("This change will fail as it is.")}</b> {p.fails} {" "}{t("Deny it, and give the bot the reason.")}</div>}
      <span><b>{p.bot || t("A session")}</b> {" "}{t("wants to change table")}{" "}<b>{p.table}</b>: {tableWriteSummary(input)}.</span>
      <div className="tb-mini" tabIndex={0} role="group" aria-label={t("Changes to {table}", { table: p.table })}>
        <table><thead><tr><th scope="col">{t("Change")}</th>{p.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{shown.map((c, i) => (
            <tr key={i} data-action={c.action}>
              <th scope="row">{VERB[c.action]}{c.problem && <span className="tb-problem"> · {c.problem}</span>}</th>
              {c.cells.map((v, j) => { const bad = c.bad?.find((b) => b[0] === j)?.[1]; return <td key={j} data-changed={c.action === "edit" && c.changed.includes(j) ? true : undefined} data-bad={bad ? true : undefined} title={bad}>{v || <span className="tb-empty">—</span>}{bad && <span className="tb-problem"><br />{bad}</span>}</td>; })}
            </tr>
          ))}</tbody></table>
      </div>
      {p.changes.length > shown.length && <span className="small">{t("and {count}.", { count: count(p.changes.length - shown.length, "more row") })}</span>}
    </div>
  );
}
