// node --experimental-strip-types scripts/harness-rows.check.ts   (the Harness screens' example/answer helpers)
import assert from "node:assert/strict";
import { answerText, asideCount, parseAnswer, parseRows, pendingIdea, readSaid, slug, squash, uniqueName, waiting, withAside } from "../app/src/pages/harness/rows.ts";
import type { StoryLine } from "../app/src/pages/harness/hx.ts";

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
// The story as harness_story returns it (core harness::story, oldest first) while an idea waits, then answered.
const L = (at_ms: number, kind: StoryLine["kind"], key: string, diff?: string): StoryLine => ({ at_ms, kind, text_key: `harness.story.${key}`, vars: {}, ...(diff ? { diff } : {}) });
const asking: StoryLine[] = [L(1, "trying", "trying"), L(2, "trying", "progress"), L(3, "result", "result"), L(4, "trying", "thinking"), L(5, "idea", "idea", "+a"), L(6, "ask", "ask", "+a")];
assert.equal(waiting(asking), true, "the newest line asks: the buttons show");
assert.equal(pendingIdea(asking)?.diff, "+a");
assert.equal(waiting([...asking].reverse()), false, "newest first would hide the buttons (the round 2 bug)");
assert.equal(waiting([...asking, L(7, "trying", "progress")]), true, "progress after the question still waits");
assert.equal(waiting([...asking, L(7, "undone", "skipped")]), false);
assert.deepEqual(squash(asking).map((l) => l.text_key.slice(14)), ["progress", "result", "thinking", "idea", "ask"]);
assert.equal(slug("  Tag issues! "), "tag-issues");
assert.equal(uniqueName("Tag issues", []), "Tag issues");
assert.equal(uniqueName("Tag issues", ["tag-issues", "Tag issues 2"]), "Tag issues 3", "a job folder or a draft's name takes it");
assert.equal(uniqueName("課題", ["job-1", "課題"]), "課題 2", "a name with no ASCII letters is compared as typed");
console.log("rows.check: ok");
