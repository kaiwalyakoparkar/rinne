import { useSyncExternalStore } from "react";
import { api, LoopEvent, LoopSettings, Proposal, RoundResult, LoopSummary } from "../api";
import { t } from "../i18n";

/** Live state of loops started in this app run. Disk (runs/summary.json, journal) stays the record. */
export type Live = { phase: string; round: number; done: number; total: number; rounds: RoundResult[]; summary?: LoopSummary; error?: string; review?: Proposal };

let state: Record<string, Live> = {};
const subs = new Set<() => void>();
const set = (name: string, f: (l: Live) => Live) => {
  state = { ...state, [name]: f(state[name] ?? { phase: "starting", round: 0, done: 0, total: 0, rounds: [] }) };
  subs.forEach((s) => s());
};

export function useLive(name: string): Live | undefined {
  return useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => state[name]);
}

export function anyRunning(): string[] {
  return Object.entries(state).filter(([, l]) => !l.summary && !l.error).map(([n]) => n);
}
export function useRunning(): string[] {
  useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => state);
  return anyRunning();
}

export async function startLoop(name: string, s: LoopSettings) {
  set(name, () => ({ phase: "starting", round: 0, done: 0, total: 0, rounds: [] }));
  try {
    await api.loopStart(name, s, (e: LoopEvent) =>
      set(name, (l) => {
        switch (e.type) {
          case "Phase":
            return e.phase.startsWith("error:") ? { ...l, error: e.phase.slice(7) } : { ...l, phase: e.phase, round: e.round, done: 0, total: 0, review: e.phase === "waiting for your review" ? l.review : undefined };
          case "Review": {
            const { type: _, ...p } = e;
            return { ...l, review: p };
          }
          case "RunDone":
            return { ...l, done: e.done, total: e.total };
          case "RoundDone": {
            const { type: _, ...r } = e;
            return { ...l, rounds: [...l.rounds, r] };
          }
          case "Done": {
            const { type: _, ...s } = e;
            return { ...l, phase: "done", summary: s };
          }
        }
      }),
    );
  } catch (err) {
    set(name, (l) => ({ ...l, error: String(err) }));
  }
}

export async function stopLoop(name: string) {
  await api.loopStop(name);
  set(name, (l) => ({ ...l, error: t("Stopped. The workflow folder is as the last finished round left it.") }));
}

export function useFinished(): string[] {
  const st = useSyncExternalStore((cb) => (subs.add(cb), () => subs.delete(cb)), () => state);
  return Object.entries(st).filter(([, l]) => l.summary).map(([n]) => n);
}

export async function answerReview(name: string, test: boolean) {
  await api.loopReview(name, test);
  set(name, (l) => ({ ...l, review: undefined, phase: test ? t("old vs new") : "vetoed" }));
}
