import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, LoopEvent, LoopSettings, Proposal, RoundResult, LoopSummary } from "../api";
import { t } from "../i18n";

/** Live state of every loop running in this app run, whoever started it (Details, a Harness practice, an Undo's
 * re-check): the backend sends each loop's events to every window as `loop-event`. Disk (runs/summary.json,
 * journal, story) stays the record. */
export type Live = { phase: string; round: number; done: number; total: number; rounds: RoundResult[]; summary?: LoopSummary; error?: string; review?: Proposal };

let state: Record<string, Live> = {};
const subs = new Set<() => void>();
const fresh = (): Live => ({ phase: "starting", round: 0, done: 0, total: 0, rounds: [] });
const set = (name: string, f: (l: Live) => Live) => {
  state = { ...state, [name]: f(state[name] ?? fresh()) };
  subs.forEach((s) => s());
};

/** One loop event. A loop always starts with its baseline, so that line starts a fresh state. An idea waits for an
 * answer from its Review until the loop moves on (any later event). */
export function reduce(l: Live, e: LoopEvent): Live {
  switch (e.type) {
    case "Phase":
      if (e.phase.startsWith("error:")) return { ...l, error: e.phase.slice(7).trim(), review: undefined };
      if (e.phase === "baseline" && e.round === 0) return { ...fresh(), phase: e.phase };
      return { ...l, phase: e.phase, round: e.round, done: 0, total: 0, review: e.phase === "waiting for your review" ? l.review : undefined };
    case "Review": {
      const { type: _, ...p } = e;
      return { ...l, review: p };
    }
    case "RunDone":
      return { ...l, done: e.done, total: e.total, review: undefined };
    case "RoundDone": {
      const { type: _, ...r } = e;
      return { ...l, rounds: [...l.rounds, r], review: undefined };
    }
    case "Done": {
      const { type: _, ...s } = e;
      return { ...l, phase: "done", summary: s, review: undefined };
    }
    case "Stopped":
      return { ...l, review: undefined, error: t("Stopped. The instructions stay as the last kept change left them.") };
  }
}

listen<{ name: string; event: LoopEvent }>("loop-event", (e) => set(e.payload.name, (l) => reduce(l, e.payload.event))).catch(() => {});

const useState_ = () => useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => state);

export function useLive(name: string): Live | undefined {
  return useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => state[name]);
}

export function anyRunning(): string[] {
  return Object.entries(state).filter(([, l]) => !l.summary && !l.error).map(([n]) => n);
}
export function useRunning(): string[] {
  useState_();
  return anyRunning();
}

/** Loops waiting for your answer on the coach's idea (Ask me before each change). */
export function useIdeas(): { name: string; idea: Proposal }[] {
  const st = useState_();
  return Object.entries(st).filter(([, l]) => l.review && !l.summary && !l.error).map(([name, l]) => ({ name, idea: l.review! }));
}

/** Refused (e.g. it is already running): the error goes to the caller; the running loop's state stays. */
export async function startLoop(name: string, s: LoopSettings) {
  await api.loopStart(name, s);
}

export async function stopLoop(name: string) {
  await api.loopStop(name);
}

export function useFinished(): string[] {
  const st = useState_();
  return Object.entries(st).filter(([, l]) => l.summary).map(([n]) => n);
}

/** Keep trying the idea (true) or skip it (false). Clears it here at once; the loop's next event agrees. */
export async function answerReview(name: string, test: boolean) {
  await api.loopReview(name, test);
  set(name, (l) => ({ ...l, review: undefined, phase: test ? t("old vs new") : "vetoed" }));
}
