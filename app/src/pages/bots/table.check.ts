// Self-check, run by hand: node app/src/pages/bots/table.check.ts
import { EMPTY_VIEW, lanes, shown, type Table } from "./table.ts";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}\nwant ${JSON.stringify(b)}`); };
const t: Table = {
  id: "t", name: "T", rev: 1, free: [], views: [],
  columns: [{ id: "n", name: "Name", kind: "text", choices: [] }, { id: "s", name: "Size", kind: "number", choices: [] }, { id: "st", name: "Status", kind: "choice", choices: ["New", "Won"] }],
  rows: [
    { id: "a", cells: { n: "Ada", s: "10", st: "Won" } },
    { id: "b", cells: { n: "bob", s: "9" } },
    { id: "c", cells: { n: "Cy", st: "New" } },
  ],
};
const ids = (r: { id: string }[]) => r.map((x) => x.id);
eq(ids(shown(t, { ...EMPTY_VIEW, sort: "s" })), ["b", "a", "c"]); // 9 before 10, empty last
eq(ids(shown(t, { ...EMPTY_VIEW, sort: "s", desc: true })), ["a", "b", "c"]); // empty still last
eq(ids(shown(t, { ...EMPTY_VIEW, sort: "n" })), ["a", "b", "c"]); // any case
eq(ids(shown(t, { ...EMPTY_VIEW, filter: "  WON " })), ["a"]);
eq(ids(shown(t, { ...EMPTY_VIEW, filter: "ada won" })), ["a"]);
eq(lanes(t, { ...EMPTY_VIEW, group: "st" }, t.rows).map(([k, r]) => [k, ids(r)]), [["New", ["c"]], ["Won", ["a"]], ["", ["b"]]]);
eq(lanes(t, { ...EMPTY_VIEW, group: "n" }, t.rows), []); // only a choice column makes lanes
console.log("table.check: ok");
