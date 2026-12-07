// node --experimental-strip-types scripts/harness-rows.check.ts   (the Harness screens' example/answer helpers)
import assert from "node:assert/strict";
import { answerText, asideCount, gaps, parseAnswer, parseRows, pendingIdea, readSaid, slug, squash, uniqueName, waiting, withAside } from "../app/src/pages/harness/rows.ts";
import type { Draft, StoryLine } from "../app/src/pages/harness/hx.ts";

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
// The job sheet's gaps, lantern scenario (docs/superpowers/plans/2026-12-07-harness-job-from-chat.md): only #455 and
// 3 more examples need you.
const ln = (n: number, a: string[]) => ({ id: `x${n}`, input: `#${n}: issue ${n}`, answer: a, aside: false });
const lantern: Draft = {
  name: "Tag lantern issues", job: "", template: "chat", instructions: "Tag each issue.", answer_kind: "labels", choices: ["bug", "docs", "feature", "P1", "P2", "P3"],
  examples: [ln(451, ["bug", "P1"]), ln(453, ["bug", "P1"]), ln(455, ["feature", "P3"]), ln(456, ["docs", "P3"]), ln(458, ["bug", "P3"])],
  check: { kind: "labels" }, practice: { preset: "normal", ask_each: true },
  from_chat: { source: { kind: "bot", slug: "triage-bot" }, title: "", picked: 5, rules: [], doubts: [],
    marks: { x451: { status: "fixed", first_answer: ["bug", "P2"] }, x453: { status: "okayed" }, x455: { status: "unsure" }, x456: { status: "okayed" }, x458: { status: "fixed" } } },
};
assert.deepEqual(gaps(lantern, true), [{ kind: "row", id: "x455", status: "unsure" }, { kind: "more", n: 3 }]);
const yes = { ...lantern, from_chat: { ...lantern.from_chat!, marks: { ...lantern.from_chat!.marks, x455: { status: "okayed" as const } } } };
assert.deepEqual(gaps(yes, true), [{ kind: "more", n: 3 }], "saying yes to #455 leaves only the 3 examples");
const pulled = { ...yes, examples: [...yes.examples, ln(460, ["bug", "P3"]), ln(461, [])], from_chat: { ...yes.from_chat, marks: { ...yes.from_chat.marks, x460: { status: "suggested" as const }, x461: { status: "needs_answer" as const } } } };
assert.deepEqual(gaps(pulled, true).map((g) => g.kind), ["row", "row", "more"], "suggested and unanswered rows are blanks; they count toward the 8");
assert.equal((gaps(pulled, true).at(-1) as { n: number }).n, 1);
assert.deepEqual(gaps({ ...lantern, from_chat: { ...lantern.from_chat!, doubts: [{ about: "instructions", question: "P1 for docs?" }] } }, false, { check: "Describe it." }).map((g) => g.kind), ["fits", "doubt", "row", "more", "check"]);
console.log("rows.check: ok");
