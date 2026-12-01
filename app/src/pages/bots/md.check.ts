// Self-check, run by hand: node app/src/pages/bots/md.check.ts
import { blocks, inline } from "./md.ts";
import { duration, rowsOf } from "./rows.ts";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}\nwant ${JSON.stringify(b)}`); };
eq(inline("a **b** `c*d*` *e* x_y_z"), ["a ", { t: "b", c: ["b"] }, " ", { t: "code", c: ["c*d*"] }, " ", { t: "i", c: ["e"] }, " x_y_z"]);
eq(inline("[x](javascript:alert(1)) <b>"), ["[x](javascript:alert(1)) <b>"]);
eq(inline("see https://a.b/c."), ["see ", { t: "a", href: "https://a.b/c", c: ["https://a.b/c"] }, "."]);
eq(inline("[t](https://a.b)"), [{ t: "a", href: "https://a.b", c: ["t"] }]);
eq(inline("2 * 3 * 4"), ["2 * 3 * 4"]);
eq(blocks("# T\n\ntext\nmore\n- a\n  - b\n1. c\n\n```js\n# no\n```\n> q").map((b) => b.t), ["h", "p", "list", "code", "quote"]);
eq(blocks("```\nopen <script>").map((b) => b.t), ["code"]);
eq(blocks("| a | b |\n|---|---|\n| 1 | 2 |")[0].t, "table");
eq(blocks("---").map((b) => b.t), ["hr"]);
eq(blocks(">".repeat(50000) + "x").length, 1); // deep quotes must not overflow the stack
const it = (kind: string, id: string) => ({ id, kind, text: id, at: "", step: null }) as never;
eq(rowsOf([it("user", "u"), it("bot", "a"), it("step", "s"), it("bot", "b"), it("step", "t"), it("user", "v"), it("step", "w")]).map((r) => r.map((i) => i.id).join("+")), ["u", "a", "s+t", "b", "v", "w"]);
eq([duration(900), duration(65000), duration(3700000)], ["<1 s", "1 min 5 s", "1 h 1 min"]);
console.log("ok");
