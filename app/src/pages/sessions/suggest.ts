// No imports: scripts/suggest-name.check.ts runs this file in plain node.
// ponytail: "bot" is skipped too, because bot-2 would be a name kept for bots.
const STOP = new Set("fix add make the a an to in on for of and with when please update change create implement bug issue new bot".split(" "));

/** A session name from a first message: its first word that is not a filler word, as [a-z0-9], at most `room`
 * characters; -2, -3… when that name is taken. "" when no word fits. */
export function suggestName(text: string, taken: Set<string> | string[], room: number): string {
  const have = new Set(taken);
  const word = text.split(/\s+/).map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).find((w) => w && !STOP.has(w));
  if (!word) return "";
  for (let n = 1; ; n++) {
    const end = n > 1 ? `-${n}` : "";
    if (end.length >= room) return "";
    const c = word.slice(0, room - end.length) + end;
    if (!have.has(c)) return c;
  }
}
