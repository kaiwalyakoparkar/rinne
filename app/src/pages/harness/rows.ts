// Pure helpers for examples and answers (no app imports, so scripts/harness-rows.check.ts runs under plain node).
import type { Answer, AnswerKind, Draft, Example, ExampleStatus, FromChatMark, StoryLine } from "./hx";

export const MIN_EXAMPLES = 8;

/** How many examples are set aside: the ones marked by hand, else the newest ~20 % (rounded up). */
export const asideCount = (ex: Example[]) => { const marked = ex.filter((e) => e.aside).length; return marked || (ex.length ? Math.ceil(ex.length * 0.2) : 0); };
/** The examples as they are sent: when none is marked, the last ~20 % rows (the newest) are marked. */
export const withAside = (ex: Example[]) => (ex.some((e) => e.aside) ? ex : ex.map((e, i) => ({ ...e, aside: i >= ex.length - asideCount(ex) })));

/** An answer as one line of text, for cells and side-by-side views. */
export const answerText = (a: Answer): string =>
  a == null ? "" : typeof a === "string" ? a : Array.isArray(a) ? a.join(", ") : Object.entries(a).map(([k, v]) => `${k}: ${v}`).join(" · ");

/** Text typed or pasted for one answer, read for the kind of answer. Tags: comma or semicolon separated. */
export function parseAnswer(text: string, kind: AnswerKind, fields: string[] = []): Answer {
  const s = text.trim();
  if (kind === "labels") return s ? s.split(/[,;]/).map((x) => x.trim()).filter(Boolean) : [];
  if (kind === "fields") {
    const out: Record<string, string> = {};
    for (const part of s.split(/[·|]/)) { const i = part.indexOf(":"); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
    for (const f of fields) out[f] ??= "";
    return out;
  }
  return s;
}

/** Claude's raw answer ("LABELS: bug, docs", "ANSWER: billing", a JSON object for fields) read as the user would
 * write it. */
export function readSaid(said: string, kind: AnswerKind, fields: string[] = []): Answer {
  const s = said.trim().replace(/^[A-Z][A-Z _]*:\s*/, "");
  if (kind === "fields" && s.startsWith("{")) {
    try { const o = JSON.parse(s); if (o && typeof o === "object" && !Array.isArray(o)) return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v ?? "")])); } catch { /* not JSON: read as "k: v" */ }
  }
  return parseAnswer(s, kind, fields);
}

/** A job's folder name from its typed name, as the backend makes it (bots::slugify). */
export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
/** "Tag issues", else "Tag issues 2", 3…: the first whose folder name is not taken. */
export function uniqueName(base: string, taken: string[]): string {
  const slugs = new Set(taken.map(slug).filter(Boolean)), names = new Set(taken.map((x) => x.trim().toLowerCase()));
  for (let i = 1; ; i++) { const n = i === 1 ? base : `${base} ${i}`; if (!names.has(n.toLowerCase()) && !(slug(n) && slugs.has(slug(n)))) return n; }
}

let seq = 0;
export const newId = () => `x${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Rows pasted from a spreadsheet: tab separated (or, without tabs, the first comma splits input from answer). For
 * fields, each column after the input fills the next field. A first row naming the columns ("input", "answer") is
 * skipped. */
export function parseRows(text: string, kind: AnswerKind, fields: string[] = []): Example[] {
  const out: Example[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.includes("\t") ? line.split("\t") : (() => { const i = line.indexOf(","); return i < 0 ? [line] : [line.slice(0, i), line.slice(i + 1)]; })();
    if (!out.length && /^\s*(input|what claude gets)\s*$/i.test(cols[0])) continue;
    const input = cols[0].trim();
    let answer: Answer;
    if (kind === "fields") { answer = {}; fields.forEach((f, i) => { (answer as Record<string, string>)[f] = (cols[i + 1] ?? "").trim(); }); }
    else answer = parseAnswer(cols.slice(1).join(kind === "labels" ? "," : "\t"), kind, fields);
    out.push({ id: newId(), input, answer, aside: false });
  }
  return out;
}

// ---- The job sheet built from a chat (FromChat.tsx) ----
/** A mark whose answer is not yours yet: a gold blank on the sheet. Suggestions never count until you say yes. */
export const pending = (m?: FromChatMark) => !!m && (m.status === "unsure" || m.status === "suggested" || m.status === "needs_answer");
/** Examples toward MIN_EXAMPLES: an input with an answer, or with a blank that asks for yours (that blank is its own gap). */
export const counted = (d: Draft) => d.examples.filter((e) => e.input.trim() && (answerText(e.answer).trim() || pending(d.from_chat?.marks[e.id]))).length;
/** One thing the sheet still needs from you, in the order the sheet shows them. */
export type Gap = { kind: "fits" } | { kind: "job"; text: string } | { kind: "doubt"; i: number } | { kind: "row"; id: string; status: ExampleStatus } | { kind: "more"; n: number } | { kind: "check"; text: string };
/** Everything between the sheet and Start practising. `why`: the setup's own reasons (Setup's blocker(d, 0) and
 * Check's checkBlocker), passed in so this file stays free of app imports. */
export function gaps(d: Draft, fits: boolean, why: { job?: string | null; check?: string | null } = {}): Gap[] {
  const fc = d.from_chat, out: Gap[] = [];
  if (!fits) out.push({ kind: "fits" });
  if (why.job) out.push({ kind: "job", text: why.job });
  fc?.doubts.forEach((x, i) => { if (!x.answer?.trim()) out.push({ kind: "doubt", i }); });
  for (const e of d.examples) { const m = fc?.marks[e.id]; if (m && pending(m)) out.push({ kind: "row", id: e.id, status: m.status }); }
  const n = MIN_EXAMPLES - counted(d);
  if (n > 0) out.push({ kind: "more", n });
  if (why.check) out.push({ kind: "check", text: why.check });
  return out;
}

// The story comes oldest first (harness_story and the live events alike); the page shows it newest at top.
/** Progress lines replace the one before them, so the story reads one line per step. */
export const squash = (lines: StoryLine[]) => lines.filter((l, i) => !(l.kind === "trying" && lines[i + 1]?.kind === "trying"));
/** An idea waits for you when the last line that is not progress asks. */
export const waiting = (lines: StoryLine[]) => [...lines].reverse().find((l) => l.kind !== "trying")?.kind === "ask";
/** The idea that waits: the newest ask (it carries the change). */
export const pendingIdea = (lines: StoryLine[]) => (waiting(lines) ? [...lines].reverse().find((l) => l.kind === "ask") : undefined);
