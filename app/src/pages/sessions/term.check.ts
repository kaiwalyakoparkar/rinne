// Self-check, run by hand: node app/src/pages/sessions/term.check.ts
import { base64, branchOk, findAll, stepTo, typedPath } from "./term.ts";
const assert = { deepEqual: (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }, equal: (a: unknown, b: unknown, m = "") => { if (a !== b) throw new Error(`${m} got ${a} want ${b}`); } };

const rows = ["Error: one", "nothing", "error error", "ERRORerror"];
const t = { buffer: { active: { length: rows.length, getLine: (y: number) => ({ translateToString: () => rows[y] }) } } };
assert.deepEqual(findAll(t, "error"), [[0, 0], [2, 0], [2, 6], [3, 0], [3, 5]]);
assert.deepEqual(findAll(t, ""), []);
assert.deepEqual(findAll(t, "aa"), []);
const aa = { buffer: { active: { length: 1, getLine: () => ({ translateToString: () => "aaaa" }) } } };
assert.deepEqual(findAll(aa, "aa"), [[0, 0], [0, 2]], "matches do not overlap");
assert.equal(stepTo(0, 5, 0), 5, "a new text selects the newest");
assert.equal(stepTo(5, 5, 1), 1, "next wraps to the oldest");
assert.equal(stepTo(1, 5, -1), 5, "previous wraps to the newest");
assert.equal(stepTo(9, 3, -1), 2, "a shorter list keeps the step in range");
assert.equal(typedPath("/Users/me/Rinne/a b (2).png"), "/Users/me/Rinne/a\\ b\\ \\(2\\).png");
assert.equal(typedPath("/x/$(id);'.png"), "/x/\\$\\(id\\)\\;\\'.png");
assert.equal(base64(new Uint8Array(70000).fill(65).buffer), btoa("A".repeat(70000)));
assert.equal(base64(new TextEncoder().encode("hi").buffer as ArrayBuffer), "aGk=");
for (const ok of ["", "fix/upload-crash", "kai/2026.12_try"]) assert.equal(branchOk(ok), true, ok);
for (const bad of ["-x", "a b", "a..b", "a~1", "a:b", "/a", "a/", "a//b", "a.lock", ".a", "a/.b", "HEAD", "@{-1}", "é"]) assert.equal(branchOk(bad), false, bad);
console.log("term ok");
