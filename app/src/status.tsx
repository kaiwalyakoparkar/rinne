/** One status vocabulary for sessions, bots and loops. Every chip, list and note reads its words from here. */
export type Status = "needs" | "finished" | "working" | "idle" | "new" | "stopped" | "merged";

export const STATUS: Record<Status, { label: string; chip: string; hint: string }> = {
  needs: { label: "Needs you", chip: "chip--warn", hint: "Waiting on your approval or answer" },
  finished: { label: "Finished", chip: "chip--ok", hint: "Done for now; have a look" },
  working: { label: "Working", chip: "chip--neutral", hint: "The agent is busy" },
  idle: { label: "Idle", chip: "chip--neutral", hint: "At its prompt, nothing to do" },
  new: { label: "Not started", chip: "chip--neutral", hint: "Has not run yet" },
  stopped: { label: "Stopped", chip: "chip--danger", hint: "Its process ended; its copy is kept" },
  merged: { label: "Merged", chip: "chip--ok", hint: "Its work is in the base branch" },
};

/** List order: what needs you first, then what finished, then what is busy. */
export const RANK: Record<Status, number> = { needs: 0, finished: 1, working: 2, idle: 3, new: 4, stopped: 5, merged: 6 };
export const byStatus = <T,>(f: (x: T) => Status) => (a: T, b: T) => RANK[f(a)] - RANK[f(b)];

/** "<1m", "5m", "2h", "3d" since a timestamp in ms. */
export const since = (ms: number) => {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

export function StatusChip({ s, live, title }: { s: Status; live?: boolean; title?: string }) {
  return (
    <span className={`chip ${STATUS[s].chip}`} title={title ?? STATUS[s].hint}>
      {live && s === "working" && <span className="dot live-dot" style={{ background: "var(--accent)" }} />}
      {STATUS[s].label}
    </span>
  );
}

/** Live agent state (from the terminal server) to a status. `waiting` = a gated call or a trust question is open. */
export function agentStatus(state: string | null, activity: string | null, waiting: boolean, everRan = true): Status {
  if (waiting || (state === "live" && activity === "trust")) return "needs";
  if (state === "live") return activity === "working" ? "working" : activity === "done" ? "finished" : "idle";
  if (state === "finished") return "finished";
  return everRan ? "stopped" : "new";
}
