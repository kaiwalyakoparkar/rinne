import { Fragment, ReactNode } from "react";

/** Safe markdown: builds React elements, never HTML. Links show their text (the address is in the tooltip): clicking
 * one would take the app's window away from Rinne. */
function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|!?\[([^\]]*)\]\(([^)\s]+)\)|\*([^*\s][^*]*)\*/g;
  let at = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out.push(s.slice(at, m.index));
    const k = m.index;
    if (m[1] != null) out.push(<code key={k} className="in-code">{m[1]}</code>);
    else if (m[2] != null) out.push(<b key={k}>{m[2]}</b>);
    else if (m[4] != null) out.push(<span key={k} title={m[4]} style={{ textDecoration: "underline", textDecorationColor: "var(--line-strong)" }}>{m[3] || m[4]}</span>);
    else out.push(<i key={k}>{m[5]}</i>);
    at = m.index + m[0].length;
  }
  out.push(s.slice(at));
  return out;
}

const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  const special = (l: string) => !l.trim() || /^(#{1,6}\s|\s*```|\s*~~~|>)/.test(l) || RULE.test(l) || ITEM.test(l);
  while (i < lines.length) {
    const l = lines[i], key = i;
    const fence = /^\s*(```|~~~)/.exec(l);
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (!l.trim()) { i++; continue; }
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      out.push(<pre key={key} className="trace" style={{ margin: 0 }}>{body.join("\n")}</pre>);
    } else if (h) {
      out.push(<div key={key} role="heading" aria-level={Math.min(6, h[1].length + 1)} style={{ fontSize: [20, 17, 15, 14, 14, 14][h[1].length - 1], fontWeight: 600, marginTop: 8 }}>{inline(h[2])}</div>);
      i++;
    } else if (RULE.test(l)) {
      out.push(<hr key={key} style={{ width: "100%", border: 0, borderTop: "1px solid var(--line)" }} />);
      i++;
    } else if (l.startsWith(">")) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) body.push(lines[i].replace(/^>\s?/, ""));
      out.push(<blockquote key={key} style={{ margin: 0, paddingLeft: 12, borderLeft: "3px solid var(--line-strong)", color: "var(--ink-3)" }}>{body.map((b, n) => <div key={n}>{inline(b)}</div>)}</blockquote>);
    } else if (ITEM.test(l)) {
      const rows: [number, string, string][] = [];
      for (; i < lines.length; i++) {
        const m = ITEM.exec(lines[i]);
        if (m) rows.push([Math.floor(m[1].replace(/\t/g, "    ").length / 2), m[2], m[3]]);
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i])) rows[rows.length - 1][2] += ` ${lines[i].trim()}`;
        else break;
      }
      out.push(<div key={key} role="list" style={{ display: "flex", flexDirection: "column", gap: 4 }}>{rows.map(([d, mark, t], n) => {
        const box = /^\[([ xX])\]\s+(.*)$/.exec(t);
        return <div key={n} role="listitem" style={{ display: "flex", gap: 8, paddingLeft: d * 18 }}><span style={{ color: "var(--ink-3)", flex: "none" }}>{box ? (box[1] === " " ? "☐" : "☑") : /\d/.test(mark) ? mark : "•"}</span><span style={{ minWidth: 0 }}>{inline(box ? box[2] : t)}</span></div>;
      })}</div>);
    } else if (l.includes("|") && (lines[i + 1] ?? "").includes("|") && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(l), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      out.push(<div key={key} style={{ overflowX: "auto" }}><table className="t"><thead><tr>{head.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, k) => <td key={k}>{inline(r[k] ?? "")}</td>)}</tr>)}</tbody></table></div>);
    } else {
      const body = [l];
      for (i++; i < lines.length && !special(lines[i]); i++) body.push(lines[i]);
      out.push(<p key={key}>{body.map((b, n) => <Fragment key={n}>{n > 0 && " "}{inline(b)}</Fragment>)}</p>);
    }
  }
  return <div className="in-md">{out}</div>;
}
