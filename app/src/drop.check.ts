// Self-check, run by hand: node app/src/drop.check.ts
import { inside, pairer } from "./drop.ts";
const eq = (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

// A pane at CSS 400..800 x 100..500. On a Retina screen (devicePixelRatio 2) macOS still reports the drop in points
// from the webview's top-left, so a drop at (600, 300) is in the pane as given; halving it (the old bug) misses.
const pane = { left: 400, top: 100, right: 800, bottom: 500 };
eq(inside(pane, { x: 600, y: 300 }), true, "middle");
eq(inside(pane, { x: 600 / 2, y: 300 / 2 }), false, "divided by devicePixelRatio");
eq(inside(pane, { x: 400, y: 100 }), true, "top-left edge");
eq(inside(pane, { x: 800, y: 300 }), false, "right edge is outside");
eq(inside(pane, { x: 600, y: 20 }), false, "over the title bar area");
eq(inside(pane, null), false, "no position");

// Pairing the page's drop with the app's files-dropped event, either order.
let at = 0, pending: (() => void) | null = null;
const timers = { set: (f: () => void) => { pending = f; return 1; }, clear: () => { pending = null; } };
const run = () => { const f = pending; pending = null; f?.(); };
const log: string[] = [];
const p = pairer((id) => log.push(`take ${id}`), () => log.push("lost"), 2000, timers);
p.page(at = 1000); p.event(7, at += 300); run();          // page first, event within 2 s
eq(log, ["take 7"], "page first");
p.event(8, at += 10_000); p.page(at += 100); run();        // event first, then the page's drop
eq(log, ["take 7", "take 8"], "event first");
p.page(at += 10_000); run();                               // no event at all
eq(log, ["take 7", "take 8", "lost"], "no event");
console.log("drop.check: ok");
