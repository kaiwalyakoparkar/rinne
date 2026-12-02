// No imports: scripts/suggest-name.check.ts runs this file in plain node.
// ponytail: "bot" is skipped too, because bot-2 would be a name kept for bots.
const STOP = new Set("fix add make the a an to in on for of and with when please update change create implement bug issue new bot".split(" "));

/** `name` if it is free, else name-2, name-3… cut to `room` characters. "" when no such name fits. */
export function freeName(name: string, taken: Set<string> | string[], room: number): string {
  const have = new Set(taken);
  for (let n = 1; ; n++) {
    const end = n > 1 ? `-${n}` : "";
    if (end.length >= room) return "";
    const c = name.slice(0, room - end.length).replace(/-+$/, "") + end;
    if (!have.has(c)) return c;
  }
}

/** A session name from a first message: its first word that is not a filler word, as [a-z0-9], at most `room`
 * characters; -2, -3… when that name is taken. "" when no word fits. */
export function suggestName(text: string, taken: Set<string> | string[], room: number): string {
  const word = text.split(/\s+/).map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).find((w) => w && !STOP.has(w));
  return word ? freeName(word, taken, room) : "";
}
