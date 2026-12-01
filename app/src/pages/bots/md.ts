/** A small safe Markdown reader: text in, plain data out. It never makes HTML, so a reply cannot inject any. */
export type Inline = string | { t: "code" | "b" | "i" | "s"; c: Inline[] } | { t: "a"; href: string; c: Inline[] };
export type Block =
  | { t: "h"; n: number; c: Inline[] }
  | { t: "p"; c: Inline[] }
  | { t: "code"; lang: string; text: string }
  | { t: "list"; ordered: boolean; items: { depth: number; mark: string; c: Inline[] }[] }
  | { t: "quote"; c: Block[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

const INLINE = /(`+)(.+?)\1(?!`)|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)\]"'`]+)/;

export function inline(s: string): Inline[] {
  if (s.length > 20000) return [s];
  const out: Inline[] = [];
  let rest = s;
  for (;;) {
    const m = INLINE.exec(rest);
    if (!m) break;
    if (m.index) out.push(rest.slice(0, m.index));
    if (m[2] != null) out.push({ t: "code", c: [m[2]] });
    else if (m[3] ?? m[4]) out.push({ t: "b", c: inline(m[3] ?? m[4]) });
    else if (m[5]) out.push({ t: "s", c: inline(m[5]) });
    else if (m[6]) out.push({ t: "i", c: inline(m[6]) });
    else if (m[8]) out.push({ t: "a", href: m[8], c: [m[7]] });
    else { const u = m[9].replace(/[.,;:!?]+$/, ""); out.push({ t: "a", href: u, c: [u] }); rest = rest.slice(m.index + u.length); continue; }
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push(rest);
  return out;
}

const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));

export function blocks(src: string, depth = 0): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) out.push({ t: "p", c: inline(para.join("\n")) }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(l);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push({ t: "code", lang: fence[2], text: body.join("\n") });
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(l);
    if (h) { flush(); out.push({ t: "h", n: h[1].length, c: inline(h[2]) }); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out.push({ t: "hr" }); continue; }
    if (/^\s*>/.test(l) && depth < 5) {
      flush();
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      i--;
      out.push({ t: "quote", c: blocks(q.join("\n"), depth + 1) });
      continue;
    }
    if (l.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      flush();
      const head = cells(l);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push({ t: "table", head, rows });
      continue;
    }
    const li = LIST.exec(l);
    if (li) {
      flush();
      const items: { depth: number; mark: string; text: string }[] = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]);
        if (m) items.push({ depth: Math.min(4, Math.floor(m[1].length / 2)), mark: /\d/.test(m[2]) ? m[2].replace(")", ".") : "•", text: m[3] });
        else if (/^\s+\S/.test(lines[i]) && items.length && !/^\s*```/.test(lines[i])) items[items.length - 1].text += "\n" + lines[i].trim();
        else break;
      }
      i--;
      out.push({ t: "list", ordered: /\d/.test(li[2]), items: items.map((x) => ({ depth: x.depth, mark: x.mark, c: inline(x.text) })) });
      continue;
    }
    para.push(l);
  }
  flush();
  return out;
}
