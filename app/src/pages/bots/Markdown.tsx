import { memo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Block, blocks, Inline } from "./md";
import { t } from "../../i18n";

const In = ({ c }: { c: Inline[] }): React.ReactNode => c.map((x, i) => {
  if (typeof x === "string") return x;
  switch (x.t) {
    case "code": return <code key={i}>{x.c as string[]}</code>;
    case "b": return <b key={i}><In c={x.c} /></b>;
    case "i": return <i key={i}><In c={x.c} /></i>;
    case "s": return <s key={i}><In c={x.c} /></s>;
    case "a": return <a key={i} href={x.href} title={x.href} onClick={(e) => { e.preventDefault(); invoke("open_link", { url: x.href }).catch(() => {}); }}><In c={x.c} /></a>;
  }
});

function Code({ lang, text }: { lang: string; text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="bt-code">
      <div className="bt-codehead"><span>{lang || "text"}</span><button type="button" className="btn btn--ghost btn--sm" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {})}>{done ? t("Copied") : t("Copy")}</button></div>
      <pre tabIndex={0}>{text}</pre>
    </div>
  );
}

const Bl = ({ b }: { b: Block }): React.ReactNode => {
  switch (b.t) {
    case "h": return <div role="heading" aria-level={Math.min(6, b.n + 2)} className={`bt-h bt-h${Math.min(3, b.n)}`}><In c={b.c} /></div>;
    case "p": return <p><In c={b.c} /></p>;
    case "code": return <Code lang={b.lang} text={b.text} />;
    case "list": return <div role="list" className="bt-list">{b.items.map((x, i) => <div role="listitem" key={i} style={{ paddingLeft: x.depth * 20 }}><span aria-hidden={!b.ordered}>{x.mark}</span><span><In c={x.c} /></span></div>)}</div>;
    case "quote": return <blockquote>{b.c.map((x, i) => <Bl key={i} b={x} />)}</blockquote>;
    case "table": return <div className="bt-table" tabIndex={0}><table><thead><tr>{b.head.map((h, i) => <th key={i}><In c={h} /></th>)}</tr></thead><tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}><In c={c} /></td>)}</tr>)}</tbody></table></div>;
    case "hr": return <hr />;
  }
};

/** Markdown as React elements: no HTML is ever parsed or inserted. */
export const Md = memo(function Md({ text }: { text: string }) {
  return <div className="bt-md">{blocks(text).map((b, i) => <Bl key={i} b={b} />)}</div>;
});
