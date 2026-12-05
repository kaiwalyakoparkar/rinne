import { memo, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";

// ------------------------------------------------------------------------------------------- syntax colours

type Tok = [cls: string, text: string];
const WORDS = new Set("abstract and any as assert async await bool boolean break case catch char class const constructor continue crate def default defer del do double elif else end enum except export extends extern false final finally float fn for from func function global go goto if impl implements import in include instanceof int interface is lambda let long loop match mod module move mut namespace new nil none None not null number object of operator or package pass private protected pub public raise readonly ref return select self Self short static str string struct super switch then this throw throws trait true True False try type typedef typeof undefined union unsafe unsigned until use using var virtual void where while with yield" // i18n: English (code keywords)
  .split(" "));
const STR = String.raw`"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?`;
const RULES: Record<string, RegExp> = {
  c: new RegExp(String.raw`(?<c>\/\/.*|\/\*[\s\S]*?(?:\*\/|$))|(?<s>${STR}|${"`"}(?:\\[\s\S]|[^${"`"}\\])*${"`"}?)|(?<n>\b\d[\w.]*)|(?<w>[A-Za-z_$][\w$]*)`, "g"),
  rs: new RegExp(String.raw`(?<c>\/\/.*|\/\*[\s\S]*?(?:\*\/|$))|(?<s>"(?:\\[\s\S]|[^"\\])*"?|'(?:\\[^']+|[^'\\\n])')|(?<n>\b\d[\w.]*)|(?<w>[A-Za-z_$][\w$]*)`, "g"),
  hash: new RegExp(String.raw`(?<c>#.*)|(?<s>"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|${STR})|(?<n>\b\d[\w.]*)|(?<w>[A-Za-z_$][\w$]*)`, "g"),
  sql: new RegExp(String.raw`(?<c>--.*|\/\*[\s\S]*?(?:\*\/|$))|(?<s>${STR})|(?<n>\b\d[\w.]*)|(?<w>[A-Za-z_$][\w$]*)`, "g"),
  css: new RegExp(String.raw`(?<c>\/\*[\s\S]*?(?:\*\/|$))|(?<s>${STR})|(?<n>#[0-9a-fA-F]{3,8}\b|\b\d[\w.%]*)|(?<k>[@.#]?[\w-]+(?=[^;{}]*\{)|--[\w-]+)`, "g"),
  xml: new RegExp(String.raw`(?<c><!--[\s\S]*?(?:-->|$))|(?<k><\/?[A-Za-z][\w:-]*|\/?>)|(?<s>"[^"]*"?|'[^'\n]*'?)`, "g"),
};
const FAMILY: Record<string, string> = { rs: "rs", py: "hash", rb: "hash", sh: "hash", zsh: "hash", bash: "hash", yml: "hash", yaml: "hash", toml: "hash", r: "hash", pl: "hash", conf: "hash", sql: "sql", lua: "sql", css: "css", scss: "css", html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml" };
const PLAIN = new Set(["md", "markdown", "txt", "log", "csv", "tsv", ""]);

/** Small tokenizer: comments, strings, numbers, common words. Wrong now and then (a regex holding a quote), never slow. */
function tokens(text: string, ext: string): Tok[] {
  const re = PLAIN.has(ext) ? null : RULES[FAMILY[ext] ?? "c"];
  if (!re) return [["", text]];
  const out: Tok[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const g = m.groups!, cls = g.c != null ? "c" : g.s != null ? "s" : g.n != null ? "n" : g.k != null ? "k" : g.w != null && WORDS.has(ext === "sql" ? g.w.toLowerCase() : g.w) ? "k" : "";
    if (!cls) continue;
    if (m.index > at) out.push(["", text.slice(at, m.index)]);
    out.push([cls, m[0]]);
    at = m.index + m[0].length;
  }
  out.push(["", text.slice(at)]);
  return out;
}

const COLOUR_LIMIT = 300_000;
export const extOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");

function linesOf(text: string, ext: string): Tok[][] {
  const lines: Tok[][] = [[]];
  for (const [cls, t] of text.length > COLOUR_LIMIT ? [["", text] as Tok] : tokens(text, ext)) {
    t.split("\n").forEach((part, i) => { if (i) lines.push([]); if (part) lines[lines.length - 1].push([cls, part]); });
  }
  return lines;
}
const spans = (l: Tok[]) => l.map(([c, t], i) => (c ? <span key={i} className={`pj-${c}`}>{t}</span> : t));

const BLOCK = 200;
/** Read-only text with line numbers. Blocks off screen are not drawn. `line` (from 1) is marked and scrolled to. */
export const CodeView = memo(function CodeView({ text, name, wrap, line }: { text: string; name: string; wrap: boolean; line?: number }) {
  const lines = useMemo(() => linesOf(text.endsWith("\n") ? text.slice(0, -1) : text, extOf(name)), [text, name]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (line) box.current?.querySelector(`[data-n="${Math.min(line, lines.length)}"]`)?.scrollIntoView({ block: "center" }); }, [line, lines]);
  const blocks = Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, b) => b);
  return (
    <div ref={box} className={`pj-code ${wrap ? "pj-wrap" : ""}`} tabIndex={0} aria-label={t("Text of {name}", { name: name })}>
      {blocks.map((b) => (
        <div key={b} className="pj-block" style={{ containIntrinsicSize: `auto ${BLOCK * 20}px` }}>
          {lines.slice(b * BLOCK, (b + 1) * BLOCK).map((l, i) => { const n = b * BLOCK + i + 1; return <div key={n} data-n={n} className={`pj-line ${n === line ? "pj-line--on" : ""}`}><span className="pj-no" aria-hidden="true">{n}</span><span className="pj-text">{spans(l)}</span></div>; })}
        </div>
      ))}
    </div>
  );
});

/** The text is typed in a see-through textarea over its coloured copy: same font, same wrapping. */
export function CodeEdit({ text, name, wrap, line, mark, sel, onChange, onSave }: { text: string; name: string; wrap: boolean; line?: number; /** A line (from 1) to mark and scroll to, keeping focus where it is: Find. */ mark?: number; /** [start, end] to select: Find closed on a match. */ sel?: [number, number]; onChange: (t: string) => void; onSave: () => void }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const colour = text.length <= COLOUR_LIMIT / 3;
  // One block per line, numbered by CSS: the numbers wrap with their line, as the text above them does.
  const rows = useMemo(() => (colour ? linesOf(text, extOf(name)) : text.split("\n").map((l): Tok[] => [["", l]])), [text, name, colour]);
  useEffect(() => {
    const t = ta.current;
    if (!t || !sel) return;
    t.focus();
    t.setSelectionRange(sel[0], sel[1]);
    t.closest(".pj-edit")?.scrollTo({ top: Math.max(0, text.slice(0, sel[0]).split("\n").length * 20 - 200) });
  }, [sel?.[0], sel?.[1]]);
  useEffect(() => { if (mark) ta.current?.closest(".pj-edit")?.scrollTo({ top: Math.max(0, mark * 20 - 200) }); }, [mark]);
  const go = (n: number) => {
    const t = ta.current, rows = text.split("\n");
    if (!t) return;
    const at = rows.slice(0, Math.min(n, rows.length) - 1).reduce((a, r) => a + r.length + 1, 0);
    t.focus();
    t.setSelectionRange(at, at + (rows[Math.min(n, rows.length) - 1]?.length ?? 0));
    t.closest(".pj-edit")?.scrollTo({ top: Math.max(0, n * 20 - 200) });
  };
  useEffect(() => { if (line) go(line); else ta.current?.focus(); }, [line]);
  return (
    <div className={`pj-edit ${wrap ? "pj-wrap" : ""}`}>
      <div className="pj-stack">
        <pre aria-hidden="true" style={colour ? undefined : { color: "transparent" }}>{rows.map((l, i) => <div key={i} className={`pj-eline ${mark === i + 1 ? "pj-line--on" : ""}`} data-n={i + 1}>{spans(l)}</div>)}</pre>
        <textarea ref={ta} aria-label={t("Edit {name}", { name: name })} value={text} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap={wrap ? "soft" : "off"} style={{ color: colour ? "transparent" : "var(--ink)" }}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.metaKey && e.key.toLowerCase() === "s") { e.preventDefault(); onSave(); } }} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ diff

type Row = { kind: " " | "+" | "-" | "@"; a?: number; b?: number; text: string };
export function parsePatch(patch: string): Row[] {
  const out: Row[] = [];
  let a = 0, b = 0, on = false;
  for (const l of patch.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (h) { a = Number(h[1]); b = Number(h[2]); on = true; out.push({ kind: "@", text: l }); continue; }
    if (!on || l.startsWith("\\")) continue;
    if (l[0] === "+") out.push({ kind: "+", b: b++, text: l.slice(1) });
    else if (l[0] === "-") out.push({ kind: "-", a: a++, text: l.slice(1) });
    else if (l[0] === " ") out.push({ kind: " ", a: a++, b: b++, text: l.slice(1) });
  }
  return out;
}

/** Changed lines as side by side shows them: a removed line and the line that replaced it count once. */
export function changedLines(patch: string) {
  let n = 0, del = 0, ins = 0;
  for (const r of [...parsePatch(patch), { kind: " " } as Row]) {
    if (r.kind === "-") del++;
    else if (r.kind === "+") ins++;
    else { n += Math.max(del, ins); del = ins = 0; }
  }
  return n;
}

/** `heads`: what each side is, over the two columns of side by side. */
export function DiffView({ patch, side, heads }: { patch: string; side: boolean; heads?: [ReactNode, ReactNode] }) {
  const rows = useMemo(() => parsePatch(patch), [patch]);
  if (!rows.length) return <p className="small" style={{ padding: 16 }}>{patch ? t("Git shows no lines for this file; it may not be text.") : t("No changes.")}</p>;
  const cell = (r: Row | undefined, n?: number) => <><td className="pj-no">{r ? n : ""}</td><td className={r ? `pj-d${r.kind === "+" ? "a" : r.kind === "-" ? "d" : ""}` : "pj-dx"}>{r && r.kind !== " " ? <span aria-hidden="true">{r.kind} </span> : "  "}{r?.text}</td></>;
  const pairs: [Row | undefined, Row | undefined][] = [];
  if (side) {
    for (let i = 0; i < rows.length; ) {
      if (rows[i].kind === "@" || rows[i].kind === " ") { pairs.push([rows[i], rows[i]]); i++; continue; }
      const del: Row[] = [], ins: Row[] = [];
      while (i < rows.length && rows[i].kind === "-") del.push(rows[i++]);
      while (i < rows.length && rows[i].kind === "+") ins.push(rows[i++]);
      for (let k = 0; k < Math.max(del.length, ins.length); k++) pairs.push([del[k], ins[k]]);
    }
  }
  return (
    <div className="pj-code" tabIndex={0} aria-label={t("Changes")}>
      <table className={side ? "pj-diff pj-diff--side" : "pj-diff"} style={side ? { tableLayout: "fixed" } : undefined}>{side && <colgroup><col style={{ width: 44 }} /><col /><col style={{ width: 44 }} /><col /></colgroup>}
        {side && heads && <thead><tr><th colSpan={2} scope="colgroup">{heads[0]}</th><th colSpan={2} scope="colgroup">{heads[1]}</th></tr></thead>}<tbody>
        {side
          ? pairs.map(([l, r], i) => (l?.kind === "@" ? <tr key={i}><td colSpan={4} className="pj-hunk">{l.text}</td></tr> : <tr key={i}>{cell(l, l?.a)}{cell(r, r?.b)}</tr>))
          : rows.map((r, i) => (r.kind === "@" ? <tr key={i}><td colSpan={3} className="pj-hunk">{r.text}</td></tr> : <tr key={i}><td className="pj-no">{r.a ?? ""}</td>{cell(r, r.b)}</tr>))}
      </tbody></table>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ JSON

/** Where JSON is broken, with a line and column (the browser's own message has none in WebKit). null = it is fine. */
export function jsonError(s: string): { message: string; line: number; col: number } | null {
  let i = 0;
  const bad = (message: string): never => { throw { message }; };
  const ws = () => { while (i < s.length && " \t\r\n".includes(s[i])) i++; };
  const str = () => {
    if (s[i] !== '"') bad(t("A name in double quotes should be here."));
    for (i++; s[i] !== '"'; i++) {
      if (i >= s.length || s[i] === "\n") bad(t("This text is not closed with a double quote."));
      if (s[i] === "\\") { i++; if (s[i] === "u") { if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) bad("\\u needs four hex digits."); i += 4; } else if (!'"\\/bfnrt'.includes(s[i] ?? " ")) bad("This \\ escape is not known."); }
      else if (s[i] < " ") bad(t("A control character cannot be inside text."));
    }
    i++;
  };
  const value = () => {
    ws();
    const c = s[i];
    if (c === "{" || c === "[") {
      const end = c === "{" ? "}" : "]";
      i++; ws();
      if (s[i] === end) { i++; return; }
      for (;;) {
        if (end === "}") { ws(); str(); ws(); if (s[i] !== ":") bad(t("A : should be here.")); i++; }
        value(); ws();
        if (s[i] === ",") { i++; ws(); if (s[i] === end) bad(t("There is a comma too many before this.")); continue; }
        if (s[i] === end) { i++; return; }
        bad(t("A , or {end} should be here.", { end: end }));
      }
    }
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(s.slice(i, i + 400));
    if (!m) bad(i >= s.length ? t("The file ends too early.") : t("A value should be here."));
    i += m![0].length;
  };
  try { value(); ws(); if (i < s.length) bad(t("There is something after the end.")); return null; }
  catch (e) {
    const before = s.slice(0, i).split("\n");
    return { message: e instanceof RangeError ? t("It is nested too deep to show.") : (e as { message: string }).message, line: before.length, col: before[before.length - 1].length + 1 };
  }
}

const KIDS = 500;
export function JsonTree({ value, name, depth = 0 }: { value: unknown; name?: string; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  const label = name != null ? <span className="pj-k">{name}: </span> : null;
  if (value === null || typeof value !== "object") return <div className="pj-leaf">{label}<span className={typeof value === "string" ? "pj-s" : "pj-n"}>{JSON.stringify(value)}</span></div>;
  const kids = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  return (
    <details open={open} onToggle={(e) => { e.stopPropagation(); setOpen(e.currentTarget.open); }} className="pj-leaf">
      <summary>{label}<span className="small">{Array.isArray(value) ? `${kids.length} item${kids.length === 1 ? "" : "s"}` : `${kids.length} field${kids.length === 1 ? "" : "s"}`}</span></summary>
      {open && <div style={{ paddingLeft: 18 }}>{kids.slice(0, KIDS).map(([k, v]) => <JsonTree key={k} name={k} value={v} depth={depth + 1} />)}{kids.length > KIDS && <p className="small">{kids.length - KIDS} {" "}{t("more are not shown. Switch to Text to see them.")}</p>}</div>}
    </details>
  );
}

/** A page from a file, with nothing live in it: no scripts, no origin, no forms, no pop-ups, and no network (the CSP). */
export function HtmlPreview({ text, name }: { text: string; name: string }) {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
  return <iframe title={t("Preview of {name}", { name: name })} sandbox="" referrerPolicy="no-referrer" srcDoc={csp + text} className="pj-frame" style={{ background: "#fff" }} />;
}
