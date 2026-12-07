// How a Harness job is built, for developers: its parts and what flows between them, played one step at a time.
// The parts and steps follow core/src: workflow.rs (files), vault.rs (sealed files), looprun.rs (the steps of a
// practice), stats.rs (the keep rule) and runner.rs (every Claude call is a one-shot `claude -p`).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { icons } from "../../shell/Shell";

type Side = "t" | "r" | "b" | "l";
type Kind = "claude" | "code" | "you" | "file" | "sealed";

/** The parts, placed by grid area (see .hx-stage): the practice ring in the middle two rows, inputs above, outputs right. */
const NODES: { id: string; kind: Kind; title: string; code?: string; note: string }[] = [
  { id: "ex", kind: "file", title: t("Examples"), code: "cases/*.json", note: t("Inputs only, never the answers") },
  { id: "va", kind: "sealed", title: t("Sealed"), code: "labels · holdout · score.py", note: t("AES-256-GCM, a key only you can read") },
  { id: "fi", kind: "code", title: t("Final check"), code: "holdout.used", note: t("Start against tuned, once") },
  { id: "in", kind: "file", title: t("Instructions"), code: "worker/CLAUDE.md", note: t("The only thing that changes") },
  { id: "tr", kind: "claude", title: t("Claude tries"), code: "claude -p", note: t("Each example 3 times") },
  { id: "ch", kind: "code", title: t("Check"), code: "score.py", note: t("Scores every answer") },
  { id: "ke", kind: "code", title: t("Keep rule"), code: "Δ ≥ 2σ ∧ low > 0", note: t("Gain paired per example") },
  { id: "re", kind: "file", title: t("Job repo"), code: "git commit · tag vN", note: t("Every kept change") },
  { id: "yo", kind: "you", title: t("You"), note: t("With Ask me on: see the change, test or skip") },
  { id: "sa", kind: "code", title: t("Safety rules"), code: "git diff worker/", note: t("Undo if a rule is broken") },
  { id: "co", kind: "claude", title: t("Coach"), code: "claude -p", note: t("Edits one rule, never sees answers") },
  { id: "us", kind: "file", title: t("Used by"), code: "workflow.md", note: t("Sessions, bots, schedules, flows") },
];

/** Wires: from part, side, where along it (0–1) → to part, side, where; and what travels on it. */
const WIRES: Record<string, [string, Side, number, string, Side, number, string]> = {
  inputs: ["ex", "b", 0.5, "tr", "t", 0.32, t("inputs")],
  aside: ["va", "b", 0.22, "tr", "t", 0.8, t("set-aside, once")],
  instr: ["in", "r", 0.5, "tr", "l", 0.5, t("instructions")],
  answers: ["tr", "r", 0.5, "ch", "l", 0.5, t("answers")],
  truth: ["va", "b", 0.72, "ch", "t", 0.5, t("right answers")],
  scores: ["ch", "r", 0.5, "ke", "l", 0.5, t("scores")],
  result: ["ke", "t", 0.5, "fi", "b", 0.5, t("start against tuned")],
  commit: ["ke", "r", 0.5, "re", "l", 0.5, t("commit or revert")],
  misses: ["ke", "b", 0.5, "co", "t", 0.5, t("worst misses")],
  edit: ["co", "l", 0.5, "sa", "r", 0.5, t("one edit")],
  diff: ["sa", "l", 0.5, "yo", "r", 0.5, t("the diff")],
  test: ["yo", "t", 0.5, "in", "b", 0.5, t("test it")],
  listed: ["re", "b", 0.5, "us", "t", 0.5, "workflow.md"],
};

/** The steps of a job's life. Each wire starts at its order × STEP; a phase holds a moment after its last wire lands. */
const PHASES: { title: string; text: string; code?: string; tries?: string; wires: [string, number][] }[] = [
  { title: t("Measure the start"), text: t("Every example goes to Claude 3 times, each try in a fresh copy of the instructions. The sealed check scores each answer. How much the 3 tries differ is the noise."), code: "claude -p --permission-mode dontAsk --strict-mcp-config", wires: [["inputs", 0], ["instr", 0], ["answers", 1], ["truth", 1], ["scores", 2]] },
  { title: t("The coach proposes"), text: t("The coach reads the worst misses, your corrections and its journal, then edits one rule. It never sees the right answers."), code: "report.md · failures.md · tuner/journal.md", wires: [["misses", 0], ["edit", 1]] },
  { title: t("Safety rules"), text: t("Plain code checks the edit. It is undone if it touched the permission file, anything outside the instructions, the sealed files, or deleted a rule from your corrections."), code: "worker/.claude/settings.json", wires: [["diff", 0]] },
  { title: t("You look first"), text: t("With Ask me before each change on, you see the diff, then test it or skip it."), wires: [["test", 0]] },
  { title: t("Old against new"), text: t("The old and the new instructions both answer every example 3 times. The gain is paired per example, with a bootstrap 95 % range."), code: "runs/<n>/{old,new}/scores.json", tries: t("Old and new, 3 times each"), wires: [["inputs", 0], ["instr", 0], ["answers", 1], ["truth", 1], ["scores", 2]] },
  { title: t("Keep or undo"), text: t("Kept only if the gain is at least twice the noise and the range stays above zero: a git commit. Anything else is reverted, and the coach tries again."), code: "gain ≥ 2σ && low > 0", wires: [["commit", 0]] },
  { title: t("Final check"), text: t("The first time a change is kept, the set-aside examples are decrypted, once. The starting and the tuned instructions both answer them."), code: "holdout.enc → holdout.used", tries: t("Set-aside, start and tuned"), wires: [["aside", 0], ["instr", 0], ["answers", 1], ["truth", 1], ["scores", 2], ["result", 3]] },
  { title: t("Use it"), text: t("Sessions and bots you allow are told about the job, and schedules and flows run it."), code: "~/Rinne/workflows/<job>/workflow.md", wires: [["listed", 0]] },
];

const STEP = 850, TRAVEL = 800, EVERY = 1500, HOLD = 1900;
const length = (p: (typeof PHASES)[number]) => (Math.max(...p.wires.map(([, o]) => o)) + 1) * STEP + TRAVEL + HOLD;
const OUT: Record<Side, [number, number]> = { t: [0, -1], r: [1, 0], b: [0, 1], l: [-1, 0] };
const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/** A point on a part's side, in the stage's coordinates. */
function at(r: DOMRect, side: Side, f: number, o: DOMRect): [number, number] {
  const x = r.left - o.left, y = r.top - o.top;
  return side === "t" ? [x + r.width * f, y] : side === "b" ? [x + r.width * f, y + r.height] : side === "l" ? [x, y + r.height * f] : [x + r.width, y + r.height * f];
}

type Geo = Record<string, { d: string; x: number; y: number }>;

export function Arch() {
  const still = useRef(typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches).current;
  const [phase, setPhase] = useState(0);
  const [playing, setPlaying] = useState(!still);
  const [geo, setGeo] = useState<Geo>({});
  const stage = useRef<HTMLDivElement>(null);
  const parts = useRef<Record<string, HTMLDivElement | null>>({});
  const wires = useRef<Record<string, SVGPathElement | null>>({});
  const dots = useRef<Record<string, SVGCircleElement | null>>({});
  const tags = useRef<Record<string, HTMLSpanElement | null>>({});
  const bar = useRef<HTMLButtonElement | null>(null);

  // Wires are drawn between where the parts really are, again whenever the stage changes size.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const draw = () => {
      const o = el.getBoundingClientRect(), g: Geo = {};
      for (const [id, [a, sa, fa, b, sb, fb]] of Object.entries(WIRES)) {
        const ra = parts.current[a]?.getBoundingClientRect(), rb = parts.current[b]?.getBoundingClientRect();
        if (!ra || !rb) continue;
        const p = at(ra, sa, fa, o), e = at(rb, sb, fb, o);
        const q: [number, number] = [e[0] + OUT[sb][0] * 3, e[1] + OUT[sb][1] * 3]; // the arrow's tip meets the border
        const k = Math.max(26, Math.hypot(q[0] - p[0], q[1] - p[1]) * 0.4);
        const c1 = [p[0] + OUT[sa][0] * k, p[1] + OUT[sa][1] * k], c2 = [q[0] + OUT[sb][0] * k, q[1] + OUT[sb][1] * k];
        g[id] = { d: `M${p[0]},${p[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${q[0]},${q[1]}`, x: (p[0] + 3 * c1[0] + 3 * c2[0] + q[0]) / 8, y: (p[1] + 3 * c1[1] + 3 * c2[1] + q[1]) / 8 };
      }
      setGeo(g);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    document.fonts?.ready.then(draw).catch(() => {});
    return () => ro.disconnect();
  }, []);

  // One phase: its wires light in order, dots run along them while it lasts, the parts they reach light up; then the
  // next phase. Paused (or with reduced motion) the whole phase shows at once, still.
  useEffect(() => {
    const P = PHASES[phase], start = performance.now(), moving = playing && !still;
    let raf = 0;
    const frame = (now: number) => {
      const e = moving ? now - start : Infinity, lit = new Set<string>();
      for (const [id, order] of P.wires) {
        const local = e - order * STEP, [from, , , to] = WIRES[id];
        wires.current[id]?.toggleAttribute("data-live", local >= 0);
        tags.current[id]?.toggleAttribute("data-live", local >= 0);
        if (local >= 0) lit.add(from);
        if (local >= TRAVEL) lit.add(to);
        const dot = dots.current[id], path = wires.current[id];
        if (!dot || !path) continue;
        const f = moving && local >= 0 ? (local % EVERY) / TRAVEL : 1;
        if (f < 1 && path.getTotalLength() > 0) {
          const pt = path.getPointAtLength(ease(f) * path.getTotalLength());
          dot.setAttribute("cx", String(pt.x));
          dot.setAttribute("cy", String(pt.y));
          dot.style.opacity = "1";
        } else dot.style.opacity = "0";
      }
      for (const [id, el] of Object.entries(parts.current)) el?.toggleAttribute("data-live", lit.has(id));
      bar.current?.style.setProperty("--p", moving ? String(Math.min(1, e / length(P))) : "0");
      if (!moving) return;
      if (e >= length(P)) return setPhase((phase + 1) % PHASES.length);
      raf = requestAnimationFrame(frame);
    };
    for (const el of [...Object.values(wires.current), ...Object.values(tags.current)]) el?.removeAttribute("data-live");
    for (const dot of Object.values(dots.current)) if (dot) dot.style.opacity = "0"; // the last phase's dots stop where they were
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [phase, playing]);

  const P = PHASES[phase];
  const mark = (k: Kind) => (k === "sealed" ? icons.lock : <i className="hx-kind" data-kind={k} />);
  return (
    <div className="hx-arch">
      <div className="hx-archscroll">
        <div className="hx-stage" ref={stage}>
          <svg className="hx-wires" aria-hidden="true">
            <defs>
              {[["hx-tip", "var(--line-strong)"], ["hx-tip-on", "var(--accent)"]].map(([id, c]) => (
                <marker key={id} id={id} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill={c} /></marker>
              ))}
            </defs>
            {Object.keys(WIRES).map((id) => <path key={id} ref={(el) => { wires.current[id] = el; }} className="hx-wire" d={geo[id]?.d} />)}
            {Object.keys(WIRES).map((id) => <circle key={id} ref={(el) => { dots.current[id] = el; }} className="hx-packet" r="4.5" style={{ opacity: 0 }} />)}
          </svg>
          <ul className="hx-legend" aria-label={t("What the marks mean")}>
            <li>{mark("claude")}{t("Calls Claude")}</li>
            <li>{mark("code")}{t("Plain code on your Mac")}</li>
            <li>{mark("file")}{t("Files in the job's git repo")}</li>
            <li>{mark("sealed")}{t("Sealed")}</li>
          </ul>
          {NODES.map((n) => (
            <div key={n.id} ref={(el) => { parts.current[n.id] = el; }} className="hx-node" data-kind={n.kind} style={{ gridArea: n.id }}>
              <span className="hx-nodehead">{mark(n.kind)}<b>{n.title}</b></span>
              {n.code && <code>{n.code}</code>}
              <span className="hx-nodenote">{n.id === "tr" && P.tries ? P.tries : n.note}</span>
            </div>
          ))}
          {Object.entries(WIRES).map(([id, w]) => geo[id] && (
            <span key={id} ref={(el) => { tags.current[id] = el; }} className="hx-wiretag" style={{ left: geo[id].x, top: geo[id].y }}>{w[6]}</span>
          ))}
        </div>
      </div>
      <div className="hx-phases" role="tablist" aria-label={t("Steps")}>
        {PHASES.map((p, i) => (
          <button key={i} role="tab" aria-selected={i === phase} aria-controls="hx-phase" ref={i === phase ? bar : undefined} onClick={() => setPhase(i)}>
            <span className="hx-pn">{i + 1}</span><span>{p.title}</span>
          </button>
        ))}
        <span className="hx-repeat" aria-hidden="true">{t("Steps 2 to 6: once per practice, 1, 3 or 5 times")}</span>
      </div>
      <div className="hx-caption" id="hx-phase" role="tabpanel">
        <div className="hx-captext"><b>{P.title}</b><span className="small">{P.text}</span>{P.code && <code className="hx-code">{P.code}</code>}</div>
        {!still && <button className="btn btn--secondary btn--sm" onClick={() => setPlaying(!playing)}>{playing ? t("Pause") : t("Play")}</button>}
      </div>
    </div>
  );
}

