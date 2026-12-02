import { t } from "../../i18n";
// Tables (H1): types and the rules for showing rows. Self-check: node app/src/pages/bots/table.check.ts
export type Column = { id: string; name: string; kind: string; choices: string[] };
export type Row = { id: string; cells: Record<string, string> };
export type View = { name: string; layout: "grid" | "board"; sort: string; desc: boolean; filter: string; group: string; hidden: string[] };
export type Table = { id: string; name: string; columns: Column[]; rows: Row[]; views: View[]; free: string[]; rev: number };
export type TableSummary = { id: string; name: string; rows: number; columns: number; free: string[] };
/** Where a table lives: a bot's slug, or "" for shared. */
export type TableRef = { bot: string; id: string };

export const KINDS: [string, string][] = [["text", t("Text")], ["number", t("Number")], ["date", t("Date")], ["choice", t("Choice")], ["checkbox", t("Checkbox")], ["link", t("Link")]];
export const EMPTY_VIEW: View = { name: "", layout: "grid", sort: "", desc: false, filter: "", group: "", hidden: [] };

/** Rows that contain the filter words (any cell), sorted by the view's column: numbers as numbers, empty cells last. */
export function shown(t: Table, v: View): Row[] {
  const words = v.filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = t.rows.filter((r) => words.every((w) => Object.values(r.cells).some((c) => c.toLowerCase().includes(w))));
  const col = t.columns.find((c) => c.id === v.sort);
  if (!col) return rows;
  const num = col.kind === "number";
  return [...rows].sort((a, b) => {
    const x = a.cells[col.id] ?? "", y = b.cells[col.id] ?? "";
    if (!x || !y) return !x && !y ? 0 : !x ? 1 : -1; // empty last, either way
    const d = num ? Number(x) - Number(y) : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
    return v.desc ? -d : d;
  });
}

/** Board lanes: one per choice, in order, plus "No value" when some row has none. */
export function lanes(t: Table, v: View, rows: Row[]): [string, Row[]][] {
  const col = t.columns.find((c) => c.id === v.group && c.kind === "choice");
  if (!col) return [];
  const out: [string, Row[]][] = col.choices.map((ch) => [ch, rows.filter((r) => r.cells[col.id] === ch)]);
  const none = rows.filter((r) => !col.choices.includes(r.cells[col.id] ?? ""));
  return none.length ? [...out, ["", none]] : out;
}
