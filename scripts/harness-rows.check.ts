// node --experimental-strip-types scripts/harness-rows.check.ts   (the Harness screens' example/answer helpers)
import assert from "node:assert/strict";
import { answerText, asideCount, parseAnswer, parseRows, readSaid, withAside } from "../app/src/pages/harness/rows.ts";

assert.deepEqual(parseAnswer(" bug; docs ,", "labels"), ["bug", "docs"]);
assert.deepEqual(parseAnswer("amount: 12 · date: 2026-11-03", "fields", ["amount", "date", "vendor"]), { amount: "12", date: "2026-11-03", vendor: "" });
const rows = parseRows("input\tanswer\nCrash on start\tbug, needs-repro\nTypo, in docs\n\n", "labels");
assert.equal(rows.length, 2);
assert.deepEqual(rows[0].answer, ["bug", "needs-repro"]);
assert.deepEqual([rows[1].input, rows[1].answer], ["Typo", ["in docs"]]); // no tab: the first comma splits
const inv = parseRows("Bill #8\t310\t2026-10-12\tAcme", "fields", ["amount", "date", "vendor"]);
assert.deepEqual(inv[0].answer, { amount: "310", date: "2026-10-12", vendor: "Acme" });
const ex = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, input: "x", answer: "y", aside: false }));
assert.equal(asideCount(ex), 3);
assert.equal(withAside(ex).map((e) => e.aside).lastIndexOf(false), 8);
assert.equal(asideCount([{ ...ex[0], aside: true }, ex[1]]), 1);
assert.equal(answerText({ amount: "1", date: "2" }), "amount: 1 · date: 2");
assert.deepEqual(readSaid("LABELS: bug, needs-repro", "labels"), ["bug", "needs-repro"]);
assert.equal(readSaid("ANSWER: billing", "choice"), "billing");
assert.deepEqual(readSaid('{"amount": 12, "date": "2026-11-03"}', "fields", ["amount", "date"]), { amount: "12", date: "2026-11-03" });
assert.equal(readSaid("Paris, France", "text"), "Paris, France");
console.log("rows.check: ok");
