// Connections' small rules, kept apart from the page so connections.check.ts can run them with plain node.

type ToolLike = { status: string; source: string };

/** Claude Code's tools that need the user, most urgent first: not working, then needs sign-in (claude.ai ones
 *  together, since they all sign in the same way, then the rest). */
export const urgent = <T extends ToolLike>(tools: T[]): T[] => [
  ...tools.filter((x) => x.status === "failed"),
  ...tools.filter((x) => x.status === "sign_in").sort((a, b) => Number(a.source !== "claude.ai") - Number(b.source !== "claude.ai")),
];

/** Whole minutes since `at` (ms), never below 0 (a clock that moved back). */
export const minutesAgo = (at: number, now: number) => Math.max(0, Math.floor((now - at) / 60000));

/** How many rows a long list shows before "Show all": all of them up to 10, else 8 (so the footer always has at least
 *  three more to count and two to name). */
export const firstRows = (n: number) => (n <= 10 ? n : 8);
