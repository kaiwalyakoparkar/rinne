// Self-check, run by hand: node app/src/pages/bots/send.check.ts
import { bubble, oneAtATime, outgoing } from "./send.ts";
const eq = (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

// Enter three times while the first send is still on its way: one send. After it ends, the next one goes.
const once = oneAtATime();
let sent = 0, done = () => {};
const slow = () => { sent++; return new Promise<void>((ok) => { done = ok; }); };
const first = once(slow);
once(slow); once(slow);
eq(sent, 1, "presses while sending");
done(); await first;
await once(async () => { sent++; });
eq(sent, 2, "after the first ended");
await once(async () => { throw new Error("x"); }).catch(() => {});
await once(async () => { sent++; });
eq(sent, 3, "a failed send does not block the next");

// What the bot gets, and the bubble you see.
const body = outgoing(" what is this? ", ["/r/att/Shot 1.png", "/r/att/a.pdf"]);
eq(body, "what is this?\n\nAttached files:\n/r/att/Shot 1.png\n/r/att/a.pdf");
eq(outgoing("", ["/r/a.pdf"]), "Attached files:\n/r/a.pdf");
eq(bubble(body), { text: "what is this?", files: ["/r/att/Shot 1.png", "/r/att/a.pdf"], pictures: 0 }, "an older chat");
eq(bubble("Attached files:\n/r/a.pdf"), { text: "", files: ["/r/a.pdf"], pictures: 0 }, "files only");
// Claude Code took the picture's path out and left "[Image #3]"; its note names the file.
eq(bubble("[Image #3]what do read from this?\n\nAttached files:", ["/r/att/Shot 1.png"]), { text: "what do read from this?", files: ["/r/att/Shot 1.png"], pictures: 0 });
eq(bubble("[Image #3]what do read from this?\n\nAttached files:"), { text: "what do read from this?", files: [], pictures: 1 }, "no note: still shown as a picture");
eq(bubble("[Image #3]hi\n\nAttached files:\n/r/a.pdf", ["/r/s.png"]), { text: "hi", files: ["/r/a.pdf", "/r/s.png"], pictures: 0 }, "one taken, one left");
eq(bubble("Attached files: see below\nnot a path"), { text: "Attached files: see below\nnot a path", files: [], pictures: 0 }, "words of your own stay");
eq(bubble("plain"), { text: "plain", files: [], pictures: 0 });
console.log("ok");
