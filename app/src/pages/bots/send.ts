// Sending from a message box: one send at a time, what a bot gets, and how your sent message shows. No imports, so
// `node app/src/pages/bots/send.check.ts` checks it.

/** One at a time: while the last call still runs, another does nothing. A plain variable (keep the guard in a
 * useRef), not React state, so two presses of Enter before the next render cannot both get through. */
export function oneAtATime() {
  let busy = false;
  return async (f: () => Promise<unknown>) => {
    if (busy) return;
    busy = true;
    try { await f(); } finally { busy = false; }
  };
}

const HEAD = "Attached files:"; // i18n: English (sent to the bot)

/** What the bot gets: your words, then the attached files' paths (it reads them from there). */
export const outgoing = (text: string, files: string[]) => [text.trim(), ...(files.length ? [`${HEAD}\n${files.join("\n")}`] : [])].filter(Boolean).join("\n\n");

export const IMG = /\.(png|jpe?g|gif|webp)$/i;
const PICTURE = /\[Image #\d+\]/g;

/** Your sent message as it shows: the words, and the files as chips. Claude Code may have turned a picture's path into
 * "[Image #n]"; `known` (from its note of where the picture came from) names those files, and `pictures` counts the
 * ones nothing names. Older chats show the same way. Last lines that are not all paths stay text. */
export function bubble(raw: string, known: string[] = []): { text: string; files: string[]; pictures: number } {
  const tokens = raw.match(PICTURE)?.length ?? 0;
  let text = raw.replace(PICTURE, "");
  let files: string[] = [];
  const i = text.lastIndexOf(HEAD);
  const lines = text.slice(i + HEAD.length).split("\n").map((l) => l.trim()).filter(Boolean);
  if (i >= 0 && (i === 0 || text[i - 1] === "\n") && lines.every((l) => l.startsWith("/"))) { files = lines; text = text.slice(0, i); }
  files = [...files, ...known.filter((f) => !files.includes(f))];
  return { text: text.trim(), files, pictures: Math.max(0, tokens - known.length) };
}
