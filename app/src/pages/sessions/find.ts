/** What findAll needs of an xterm Terminal. */
type Buf = { buffer: { active: { length: number; getLine(y: number): { translateToString(trim?: boolean): string } | undefined } } };

/** Where `q` is in the terminal's whole buffer, scrollback included, ignoring case: [row, column], oldest first.
 * ponytail: one row at a time, so a match that wraps onto the next row is not found, and columns are off after wide
 * characters (CJK, emoji) on the same row. At most 5000 matches. */
export function findAll(t: Buf, q: string): [number, number][] {
  const b = t.buffer.active, needle = q.toLowerCase(), out: [number, number][] = [];
  if (!needle) return out;
  for (let y = 0; y < b.length && out.length < 5000; y++) {
    const row = b.getLine(y)?.translateToString(true).toLowerCase() ?? "";
    for (let i = row.indexOf(needle); i >= 0 && out.length < 5000; i = row.indexOf(needle, i + needle.length)) out.push([y, i]);
  }
  return out;
}

/** The match to select (1-based) of `n`: `step` 0 = the newest, 1 = next, -1 = previous, wrapping around. */
export const stepTo = (at: number, n: number, step: 0 | 1 | -1) => (step === 0 ? n : ((Math.min(Math.max(at, 1), n) - 1 + step + n) % n) + 1);
