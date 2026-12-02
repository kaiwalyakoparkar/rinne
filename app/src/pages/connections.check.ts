// Self-check, run by hand: node app/src/pages/connections.check.ts
import { firstRows, minutesAgo, urgent } from "./connections.ts";
const eq = (a: unknown, b: unknown, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

const T = (name: string, status: string, source = "yours") => ({ name, status, source });
const tools = [T("a", "ready"), T("ctx", "sign_in", "plugin"), T("gmail", "sign_in", "claude.ai"), T("ts", "failed"), T("x", "unknown"), T("cal", "sign_in", "claude.ai"), T("am", "failed", "plugin")];
eq(urgent(tools).map((x) => x.name), ["ts", "am", "gmail", "cal", "ctx"], "not working first, then claude.ai sign-ins, then the rest");
eq(urgent([T("a", "ready")]), [], "nothing needs you");

eq(minutesAgo(0, 59_999), 0, "under a minute");
eq(minutesAgo(0, 60_000), 1, "one minute");
eq(minutesAgo(0, 9.5 * 60_000), 9, "rounds down");
eq(minutesAgo(10_000, 0), 0, "clock moved back");

eq([0, 8, 10, 11, 18].map(firstRows), [0, 8, 10, 8, 8], "all up to 10, else 8");
console.log("connections.check: ok");
