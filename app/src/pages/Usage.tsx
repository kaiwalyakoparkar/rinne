import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { failed, insight, UseRow } from "../api";
import { useNav } from "../shell/nav";
import { t } from "../i18n";

const WEEKS = 26;
const DAY_NAMES = [t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat"), t("Sun")];
type Sum = { input: number; output: number; cache_read: number; cache_write: number; replies: number; cost: number; unpriced: number; priced: number };
const zero = (): Sum => ({ input: 0, output: 0, cache_read: 0, cache_write: 0, replies: 0, cost: 0, unpriced: 0, priced: 0 });
const tokens = (r: { input: number; output: number; cache_read: number; cache_write: number }) => r.input + r.output + r.cache_read + r.cache_write;
function add(s: Sum, r: UseRow) {
  s.input += r.input; s.output += r.output; s.cache_read += r.cache_read; s.cache_write += r.cache_write; s.replies += r.replies;
  if (r.cost == null) s.unpriced += tokens(r); else { s.cost += r.cost; s.priced += tokens(r); }
}
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const num = (n: number) => (n < 10000 ? n.toLocaleString("en") : compact.format(n));
const usd = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : `$${n.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const costText = (s: Sum) => (s.unpriced && !s.priced ? t("no price") : s.unpriced ? t("{usd} + no price", { usd: usd(s.cost) }) : usd(s.cost));
const dayText = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

/** First moment of each local day, from the Monday 25 weeks ago to today. Date handles clock changes. */
function dayStarts(now = new Date()): number[] {
  const n = (WEEKS - 1) * 7 + ((now.getDay() + 6) % 7) + 1;
  return Array.from({ length: n }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - i)).getTime());
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const o = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Round top of an axis: 1, 2 or 4 times a power of ten (so half of it is round too), at or above the largest value. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 4, 6, 8, 10].find((m) => m * p >= v) ?? 10) * p;
}

function Tip({ x, w, title, lines, y = 8 }: { x: number; w: number; title: string; lines: [string, string][]; y?: number }) {
  const left = x > w / 2;
  return (
    <div className="in-tip" style={{ top: y, left: left ? undefined : x + 12, right: left ? w - x + 12 : undefined }}>
      <div className="small">{title}</div>
      {lines.map(([v, k]) => <div key={k}><b>{v}</b> <span className="small">{k}</span></div>)}
    </div>
  );
}

type Bar = { at: number; value: number; lines: [string, string][] };
/** One bar per day; hover, or focus and arrow keys, shows the day. The same numbers are in the Day table below. */
function Bars({ bars, label, fmt }: { bars: Bar[]; label: string; fmt: (n: number) => string }) {
  const [ref, w] = useWidth();
  const [on, setOn] = useState<number | null>(null);
  const H = 200, L = 56, B = 24, T = 8;
  const max = niceMax(Math.max(0, ...bars.map((b) => b.value)));
  const slot = Math.max(1, (w - L) / bars.length), bw = Math.max(1, Math.min(24, slot - 2));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const every = Math.ceil(bars.length / Math.max(1, Math.floor((w - L) / 72)));
  const i = on != null && on < bars.length ? on : null; // the range may have shrunk
  const b = i != null ? bars[i] : null;
  const key = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setOn(i == null ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, i + (e.key === "ArrowLeft" ? -1 : 1))));
  };
  return (
    <div ref={ref} className="in-plot" style={{ height: H }}>
      {w > 0 && (
        <svg width={w} height={H} role="img" tabIndex={0} aria-label={b ? `${dayText(b.at)}: ${b.lines.map((l) => l.join(" ")).join(", ")}` : t("{label}. Use the left and right arrow keys to read each day.", { label: label })}
          onKeyDown={key} onBlur={() => setOn(null)} onMouseLeave={() => setOn(null)}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={L} x2={w} y1={y(max * f)} y2={y(max * f)} stroke="var(--line)" />
              <text x={L - 8} y={y(max * f) + 4} textAnchor="end" className="in-axis">{fmt(max * f)}</text>
            </g>
          ))}
          {bars.map((d, n) => {
            const x = L + n * slot + (slot - bw) / 2, top = y(d.value), r = Math.max(0, Math.min(4, bw / 2, H - B - top));
            return (
              <g key={d.at} onMouseEnter={() => setOn(n)}>
                <rect x={L + n * slot} y={T} width={slot} height={H - T - B} fill="transparent" />
                {d.value > 0 && <path d={`M${x},${H - B} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${H - B} Z`} fill={i === n ? "var(--amber-6)" : "var(--amber-5)"} />}
                {(bars.length - 1 - n) % every === 0 && <text x={Math.min(L + n * slot + slot / 2, w - 22)} y={H - 6} textAnchor="middle" className="in-axis">{new Date(d.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</text>}
              </g>
            );
          })}
        </svg>
      )}
      {b && i != null && <Tip x={L + i * slot + slot / 2} w={w} title={dayText(b.at)} lines={b.lines} />}
    </div>
  );
}

const STEPS = ["var(--surface-3)", "var(--amber-2)", "var(--amber-3)", "var(--amber-4)", "var(--amber-6)"];
function Heat({ days }: { days: { at: number; sum: Sum }[] }) {
  const [ref, w] = useWidth();
  const [on, setOn] = useState<number | null>(null);
  const L = 32, T = 18, gap = 2, cell = Math.max(8, Math.min(22, Math.floor((w - L) / WEEKS) - gap)), pitch = cell + gap;
  // Steps by rank among the busy days, so one huge day does not wash out the rest.
  const busy = useMemo(() => days.map((d) => d.sum.replies).filter((n) => n > 0).sort((a, b) => a - b), [days]);
  const step = (n: number) => (n === 0 ? 0 : 1 + Math.min(3, Math.floor((busy.findIndex((x) => x >= n) / busy.length) * 4)));
  const d = on != null ? days[on] : null;
  const move: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
  const lines = (s: Sum): [string, string][] => [[num(s.replies), s.replies === 1 ? "reply" : "replies"], [num(tokens(s)), "tokens"], [costText(s), "estimated"]];
  return (
    <div ref={ref} className="in-plot">
      {w > 0 && (
        <svg width={Math.min(w, L + WEEKS * pitch)} height={T + 7 * pitch} tabIndex={0} role="img" style={{ display: "block" }}
          aria-label={d ? `${dayText(d.at)}: ${lines(d.sum).map((l) => l.join(" ")).join(", ")}` : t("Replies per day, last 26 weeks. Use the arrow keys to read each day.")}
          onKeyDown={(e) => { if (move[e.key]) { e.preventDefault(); setOn((i) => (i == null ? days.length - 1 : Math.max(0, Math.min(days.length - 1, i + move[e.key])))); } }}
          onBlur={() => setOn(null)} onMouseLeave={() => setOn(null)}>
          {[0, 2, 4].map((r) => <text key={r} x={0} y={T + r * pitch + cell - 2} className="in-axis">{DAY_NAMES[r]}</text>)}
          {days.map((x, i) => {
            const col = Math.floor(i / 7), date = new Date(x.at), prev = i >= 7 ? new Date(days[i - 7].at) : null;
            return (
              <g key={x.at}>
                {i % 7 === 0 && prev && prev.getMonth() !== date.getMonth() && <text x={L + col * pitch} y={11} className="in-axis">{date.toLocaleDateString(undefined, { month: "short" })}</text>}
                <rect x={L + col * pitch} y={T + (i % 7) * pitch} width={cell} height={cell} rx={3} fill={STEPS[step(x.sum.replies)]} stroke={on === i ? "var(--ink)" : "none"} strokeWidth={1.5} onMouseEnter={() => setOn(i)} />
              </g>
            );
          })}
        </svg>
      )}
      {d && on != null && <Tip x={L + Math.floor(on / 7) * pitch + cell / 2} y={T + (on % 7) * pitch} w={w} title={dayText(d.at)} lines={lines(d.sum)} />}
      <div className="row small" style={{ gap: 4, marginTop: 8 }} aria-hidden="true">{t("Less")}{" "}{STEPS.map((c) => <span key={c} style={{ width: 12, height: 12, borderRadius: 3, background: c }} />)} {" "}{t("More")}</div>
    </div>
  );
}

type By = "day" | "model" | "session" | "bot" | "project";
const BY: [By, string][] = [["day", t("Day")], ["model", t("Model")], ["session", t("Session")], ["bot", t("Bot")], ["project", t("Project")]];

export function Usage({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const [starts, setStarts] = useState(() => dayStarts());
  const [data, setData] = useState<{ rows: UseRow[]; prices_read: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState(false);
  const [range, setRange] = useState<7 | 30 | 90>(30);
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");
  const [by, setBy] = useState<By>("model");
  const load = () => {
    const s = dayStarts();
    setBusy(true);
    insight.usage(s).then((d) => { setStarts(s); setData(d); setBad(false); }).catch((e) => { setBad(true); onError(failed(t("read your usage"), e)); }).finally(() => setBusy(false));
  };
  useEffect(load, []);

  const first = starts.length - range;
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => r.day >= first), [data, first]);
  const all = useMemo(() => { const s = zero(); rows.forEach((r) => add(s, r)); return s; }, [rows]);
  const perDay = useMemo(() => { const d = starts.map((at) => ({ at, sum: zero() })); data?.rows.forEach((r) => d[r.day] && add(d[r.day].sum, r)); return d; }, [data, starts]);
  const table = useMemo(() => {
    const g = new Map<string, { key: string; label: string; sub?: string; sum: Sum; row: UseRow }>();
    for (const r of rows) {
      if ((by === "session" && r.kind !== "session") || (by === "bot" && r.kind !== "bot")) continue;
      const [key, label, sub] = by === "day" ? [String(r.day), dayText(starts[r.day])] : by === "model" ? [r.model, r.model || t("Model not recorded")]
        : by === "project" ? [r.project, r.project] : by === "bot" ? [r.bot ?? r.name, r.title || r.name, r.project] : [r.terminal, r.name, `${r.project}${r.title ? ` · ${r.title}` : ""}`];
      const x = g.get(key) ?? { key, label, sub, sum: zero(), row: r };
      add(x.sum, r);
      g.set(key, x);
    }
    return [...g.values()].sort((a, b) => (by === "day" ? b.row.day - a.row.day : b.sum.cost - a.sum.cost || tokens(b.sum) - tokens(a.sum)));
  }, [rows, by, starts]);
  const unknown = [...new Set(rows.filter((r) => r.cost == null).map((r) => r.model || t("a model that is not recorded")))];
  const bars: Bar[] = perDay.slice(first).map((d) => ({ at: d.at, value: metric === "cost" ? d.sum.cost : tokens(d.sum), lines: [[costText(d.sum), "estimated"], [num(tokens(d.sum)), "tokens"], [num(d.sum.output), t("written by Claude")]] }));
  const seg = <T extends string | number>(label: string, opts: [T, string][], v: T, set: (x: T) => void) => (
    <div className="seg" role="tablist" aria-label={label}>{opts.map(([k, t]) => <button key={k} role="tab" aria-selected={v === k} onClick={() => set(k)}>{t}</button>)}</div>
  );
  const open = (r: UseRow): (() => void) | null =>
    by === "bot" && r.bot ? () => go({ page: "bots", bot: r.bot! }) : by === "session" && r.status !== "discarded" ? () => go({ page: "sessions", session: r.terminal }) : null;

  return (
    <div className="main">
      <header className="header">
        <div className="titles"><h1>{t("Usage")}</h1><p className="sub">{t("What your Rinne sessions and bots used, read from Claude Code's own records on this Mac.")}</p></div>
        <div className="actions"><button className="btn btn--secondary btn--sm" onClick={load} disabled={busy}>{busy ? t("Reading…") : t("Refresh")}</button></div>
      </header>
      {!data ? (
        <section className="card empty" aria-busy={busy}><p>{bad ? t("Rinne could not read your usage. Press Refresh to try again.") : t("Reading Claude Code's records. The first time can take a moment.")}</p></section>
      ) : data.rows.length === 0 ? (
        <section className="card empty"><h2 style={{ color: "var(--ink)" }}>{t("Nothing used in the last 26 weeks")}</h2><p>{t("Start a session or a bot. Its tokens and estimated cost show here after Claude's first reply.")}</p><button className="btn btn--primary" onClick={() => go({ page: "sessions", create: true })}>{t("New session")}</button></section>
      ) : (
        <>
          <div className="row" style={{ flexWrap: "wrap" }}>
            {seg<7 | 30 | 90>(t("Days"), [[7, t("7 days")], [30, t("30 days")], [90, t("90 days")]], range, setRange)}
            <span className="small" style={{ flex: 1, minWidth: 260 }}>{t("Costs are estimated, not a bill. They use list prices read {prices_read}; a Claude subscription does not charge per token.", { prices_read: data.prices_read })}</span>
          </div>
          <div className="in-tiles">
            {([[t("Estimated cost"), costText(all)], [t("Tokens"), num(tokens(all))], [t("Written by Claude"), num(all.output)], [t("Replies"), num(all.replies)]] as const).map(([k, v]) => (
              <section key={k} className="card in-tile"><span className="small">{k}</span><b>{v}</b></section>
            ))}
          </div>
          {unknown.length > 0 && <p className="small">{t("Rinne has no price for {join}. Their {num} tokens are counted but are not in the cost.", { join: unknown.join(", "), num: num(all.unpriced) })}</p>}
          <section className="card card--pad">
            <div className="row"><h2>{t("Per day")}</h2><span style={{ marginLeft: "auto" }}>{seg<"cost" | "tokens">(t("Show"), [["cost", t("Cost")], ["tokens", t("Tokens")]], metric, setMetric)}</span></div>
            <Bars bars={bars} label={metric === "cost" ? t("Estimated cost per day") : t("Tokens per day")} fmt={(n) => (metric === "cost" ? `$${n && n < 10 ? Number(n.toPrecision(2)) : num(n)}` : num(n))} />
          </section>
          <section className="card" style={{ overflow: "hidden" }}>
            <div className="row" style={{ padding: "16px 16px 4px", flexWrap: "wrap" }}><h2>{t("Breakdown")}</h2><span style={{ marginLeft: "auto" }}>{seg(t("Group by"), BY, by, setBy)}</span></div>
            <div style={{ overflow: "auto", maxHeight: 480 }}>
              {table.length === 0 ? <p className="small" style={{ padding: 16 }}>{t("No {by} used anything in the last {range} days.", { by: by, range: range })}</p> : (
                <table className="t">
                  <thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th className="num">{t("Replies")}</th><th className="num">{t("Input")}</th><th className="num">{t("Output")}</th><th className="num">{t("Cache read")}</th><th className="num">{t("Cache write")}</th><th className="num">{t("Estimated cost")}</th></tr></thead>
                  <tbody>
                    {table.map((t) => {
                      const f = open(t.row);
                      return (
                        <tr key={t.key}>
                          <td style={{ maxWidth: 260 }}>
                            {f ? <button className="in-link" onClick={f}>{t.label}</button> : t.label}
                            {t.sub && <div className="small in-trunc" title={t.sub}>{t.row.status !== "active" && by === "session" ? `${t.row.status} · ` : ""}{t.sub}</div>}
                          </td>
                          <td className="num">{num(t.sum.replies)}</td><td className="num">{num(t.sum.input)}</td><td className="num">{num(t.sum.output)}</td><td className="num">{num(t.sum.cache_read)}</td><td className="num">{num(t.sum.cache_write)}</td>
                          <td className="num">{costText(t.sum)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
          <section className="card card--pad">
            <div className="row"><h2>{t("Activity")}</h2><span className="small">{t("Replies per day, last 26 weeks")}</span></div>
            <Heat days={perDay} />
          </section>
        </>
      )}
    </div>
  );
}
