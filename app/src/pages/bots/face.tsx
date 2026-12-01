import { ReactNode } from "react";

export const COLOURS: Record<string, [string, string]> = {
  gold: ["var(--amber-2)", "var(--amber-6)"], blue: ["var(--blue-2)", "var(--blue)"], green: ["var(--green-2)", "var(--green-7)"],
  violet: ["var(--purple-2)", "var(--purple-5)"], grey: ["var(--surface-3)", "var(--ink-2)"], red: ["var(--red-1)", "var(--red-4)"],
};
const initials = (s: string) => s.split(/\s+/).map((w) => w[0]?.toUpperCase()).join("").slice(0, 2);

// Twelve faces: three pairs of eyes by four mouths, on a 24-grid, in the bot's colour.
const EYES: ReactNode[] = [
  <><circle cx="8.5" cy="10" r="1.4" fill="currentColor" stroke="none" /><circle cx="15.5" cy="10" r="1.4" fill="currentColor" stroke="none" /></>,
  <path d="M6.8 10.6q1.7-2 3.4 0M13.8 10.6q1.7-2 3.4 0" />,
  <><rect x="6.2" y="8" width="4.4" height="4" rx="1.4" /><rect x="13.4" y="8" width="4.4" height="4" rx="1.4" /><path d="M10.6 9.6h2.8" /></>,
];
const MOUTHS: ReactNode[] = [<path d="M8.5 15q3.5 3 7 0" />, <path d="M9 15.8h6" />, <ellipse cx="12" cy="15.8" rx="1.8" ry="1.5" />, <path d="M8.5 15.2q1.2 1.4 2.4 0t2.3 0 2.3 0" />];
export const FACES = 12;

export function Avatar({ b, size = 32 }: { b: { name: string; colour: string; face?: string }; size?: number }) {
  const [bg, fg] = COLOURS[b.colour] ?? COLOURS.grey;
  const f = b.face ? Number(b.face) : NaN;
  return (
    <span aria-hidden="true" style={{ flex: "none", width: size, height: size, borderRadius: "50%", background: bg, color: fg, fontWeight: 700, fontSize: size / 2.6, display: "flex", alignItems: "center", justifyContent: "center" }}>
      {f >= 0 && f < FACES
        ? <svg viewBox="0 0 24 24" width={size * 0.92} height={size * 0.92} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">{EYES[f % 3]}{MOUTHS[Math.floor(f / 3)]}</svg>
        : initials(b.name)}
    </span>
  );
}
