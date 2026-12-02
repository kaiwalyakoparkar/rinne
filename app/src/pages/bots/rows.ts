import { t } from "../../i18n";
export type Step = { tool: string; input: string; output: string; ms: number | null; failed: boolean };
export type Item = { id: string; kind: "user" | "bot" | "step"; text: string; at: string; step: Step | null; files?: string[] };

/** Chat rows: one message each, and all steps of a turn in one row where its first step was. */
export function rowsOf(items: Item[]): Item[][] {
  const out: Item[][] = [];
  let steps: Item[] | null = null;
  for (const it of items) {
    if (it.kind === "user") steps = null;
    if (it.kind === "step" && steps) steps.push(it);
    else {
      const row = [it];
      if (it.kind === "step") steps = row;
      out.push(row);
    }
  }
  return out;
}

export function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 1) return t("<1 s");
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ""}`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

export const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
