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

/** A quick look at a branch name while typing ("" = the default). Rinne checks it again with git check-ref-format. */
export const branchOk = (b: string) => !b || (b.length <= 200 && /^[A-Za-z0-9._/-]+$/.test(b) && !/^[-/]|\/$|\.\.|\/\/|\.lock$|(^|\/)\.|^HEAD$/.test(b));

/** A path as a Mac terminal types a dropped file: anything but plain letters gets a backslash, so a space stays in. */
export const typedPath = (p: string) => p.replace(/[^\w@%+=:,./-]/g, "\\$&");

/** Base64 of bytes, a piece at a time (one big String.fromCharCode overflows the stack). */
export function base64(b: ArrayBuffer) {
  const u = new Uint8Array(b);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
