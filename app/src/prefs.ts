// Settings as the UI uses them: read from settings.json at start, kept in this window, applied as they change. The last
// look is also kept in localStorage, only so the first paint has the right colours.
import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Terminal } from "@xterm/xterm";
import type { StartOpts } from "./pages/sessions/NewSession";
import { liveTerms } from "./pages/SessionView";
import { t } from "./i18n";

/** The parts of StartOpts (pages/sessions/NewSession.tsx) that have defaults. */
export type SessionDefaults = Partial<Pick<StartOpts, "model" | "effort" | "mode" | "chrome" | "add_dirs" | "pre">>;
export type Prefs = {
  theme?: "system" | "light" | "dark"; accent?: string; text_size?: number; term_theme?: "dark" | "light" | "match" | "contrast"; term_font?: number;
  notify?: boolean | "all" | "needs" | "none"; sound?: boolean; keys?: Record<string, string>; keep_awake?: boolean;
  session_defaults?: SessionDefaults; list_limits?: { count: number; days: number }; shell?: string;
  menu_bar?: boolean; dock_panel?: boolean; dock_place?: string; dock_hide_idle?: boolean; links_in?: "browser" | "rinne"; language?: string; name?: string;
};

/** Changeable shortcuts; the same list as SHORTCUTS in core/src/settings.rs. Pages are in rail order. */
export const ACTIONS: [string, string, string][] = [
  ["palette", t("Open the command palette"), "Cmd+K"], ["keys", t("Show the shortcuts"), "Cmd+/"], ["new-session", t("New session"), "Cmd+N"], ["new-bot", t("New bot"), ""], ["new-workflow", t("New Harness job"), ""], ["theme", t("Light or dark"), ""],
  ...[t("Home"), t("Inbox"), t("Bots"), t("Sessions"), t("Harness"), t("Schedules"), t("Library"), t("Usage"), t("Search")].map((p, i) => [`go-${i + 1}`, t("Go to {p}", { p: p }), `Cmd+${i + 1}`] as [string, string, string]),
];

/** Not changeable: a page's own key handler owns these. */
export const FIXED: [string, string][] = [["Cmd+\\", t("Show or hide the sessions list")], ["Shift+Cmd+G", t("See every live session")], ["Cmd+F", t("Find in the terminal (when it has focus)")]];

const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} } };
const cached = (): Prefs => { try { return JSON.parse(store.get("rinne-prefs") ?? "{}"); } catch { return {}; } };
let prefs: Prefs = cached();
const subs = new Set<() => void>();
const dark = matchMedia("(prefers-color-scheme: dark)");

export const themeNow = (p = prefs): "light" | "dark" => {
  const t = p.theme ?? (store.get("theme") === "dark" ? "dark" : "light"); // where an older Rinne kept it
  return t === "system" ? (dark.matches ? "dark" : "light") : t;
};

/** "Shift+Cmd+K" as ⇧⌘K. */
export const keyLabel = (k: string) => k.split("+").map((x) => ({ Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Cmd: "⌘" })[x] ?? x).join("");
/** Every shortcut as it is now. */
export function shortcuts(p = prefs): Record<string, string> {
  const mine = p.keys ?? {}, used = new Set(Object.values(mine).filter(Boolean));
  return Object.fromEntries(ACTIONS.map(([id, , d]) => [id, mine[id] ?? (used.has(d) ? "" : d)]));
}
/** A key press in settings.json's spelling, or null while only modifiers are down. Uses the key's place, so ⌥ does not change it. */
export function pressed(e: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  const named: Record<string, string> = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Minus: "-", Equal: "=", Backquote: "`" };
  const k = /^Key[A-Z]$/.test(e.code) ? e.code[3] : /^Digit\d$/.test(e.code) ? e.code[5] : named[e.code];
  if (!k) return null;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Cmd", k].filter(Boolean).join("+"); // i18n: English (a shortcut as settings.json spells it)
}

// The terminal in Rinne's own colours (tokens.css), so it reads as part of the window, not a black slab in it: the
// app's canvas and ink, the 16 program colours from its status colours and accents (red = --danger, green = --ok,
// yellow = --warn, blue/magenta/cyan = the blue/violet/teal accents), a slider like the Mac's own scrollbars, and the
// accent for the cursor and selection (dressTerminals). High contrast stays pure black and white on purpose.
const slider = (rgb: string) => ({ scrollbarSliderBackground: `rgba(${rgb}, 0.14)`, scrollbarSliderHoverBackground: `rgba(${rgb}, 0.24)`, scrollbarSliderActiveBackground: `rgba(${rgb}, 0.32)` });
const TERM: Record<string, { bg: string; theme: Record<string, string>; contrast: number }> = {
  dark: { bg: "#0E0F13", contrast: 1, theme: { background: "#0E0F13", foreground: "#F1F2F5", ...slider("241, 242, 245"),
    black: "#2A2E38", red: "#E8968A", green: "#7CC796", yellow: "#D9A93F", blue: "#7FA6EC", magenta: "#A993EA", cyan: "#55B7AB", white: "#C9CED6",
    brightBlack: "#7D8392", brightRed: "#F2B4AA", brightGreen: "#A3DCB6", brightYellow: "#E8C77A", brightBlue: "#A3B7E0", brightMagenta: "#C6B8F2", brightCyan: "#86D0C6", brightWhite: "#F1F2F5" } },
  contrast: { bg: "#000000", contrast: 7, theme: { background: "#000000", foreground: "#ffffff", ...slider("255, 255, 255") } },
  // Cursor in ink: the gold accent is too faint on the light canvas. Program colours darkened to 4.5:1 and more.
  light: { bg: "#F6F5F2", contrast: 4.5, theme: { background: "#F6F5F2", foreground: "#0E0F13", cursor: "#0E0F13", ...slider("14, 15, 19"),
    black: "#2D3039", red: "#A23828", green: "#1E6A3A", yellow: "#7E5A0A", blue: "#3D5FA8", magenta: "#7051C4", cyan: "#1F7A70", white: "#8A8F99",
    brightBlack: "#8A8F99", brightRed: "#A23828", brightGreen: "#1E6A3A", brightYellow: "#7E5A0A", brightBlue: "#3D5FA8", brightMagenta: "#7051C4", brightCyan: "#1F7A70", brightWhite: "#2D3039" } },
};
const given = new WeakMap<Terminal, string>();
let told = "";
function dressTerminals() {
  const which = prefs.term_theme ?? "match", look = TERM[which === "match" ? themeNow() : which] ?? TERM.dark, size = prefs.term_font ?? 13;
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#D9A93F"; // a #RRGGBB token
  const sig = `${which}${look.bg}${size}${accent}`;
  // hc answers the programs' colour questions with these, so Claude Code (theme "auto") is light in a light terminal.
  // Open views attach again on a change: that hands the new colours to programs already running, and they switch.
  const display = { fg: look.theme.foreground, bg: look.bg, cursor: look.theme.cursor ?? accent };
  if (isTauri() && JSON.stringify(display) !== told) {
    const first = !told;
    told = JSON.stringify(display);
    invoke("term_display", display).then(() => { if (!first) window.dispatchEvent(new Event("rinne-term-look")); }, () => {});
  }
  for (const t of liveTerms) {
    if (given.get(t) === sig) continue;
    given.set(t, sig);
    t.options.theme = { overviewRulerBorder: "#00000000", cursor: accent, cursorAccent: look.bg, selectionBackground: `${accent}59`, selectionInactiveBackground: `${accent}33`, ...look.theme };
    t.options.minimumContrastRatio = look.contrast;
    const host = t.element?.parentElement;
    if (host) host.style.background = look.bg;
    if (t.options.fontSize !== size) {
      t.options.fontSize = size;
      // The terminal fits itself to its box whenever the box changes: nudge it once.
      if (host) { host.style.right = "1px"; setTimeout(() => { host.style.right = "0"; }, 60); }
    }
  }
}

let zoomed = 100;
function apply() {
  const root = document.documentElement;
  root.dataset.theme = themeNow();
  if (prefs.accent && prefs.accent !== "gold") root.dataset.accent = prefs.accent; else delete root.dataset.accent;
  const size = prefs.text_size ?? 100;
  if (size !== zoomed) { zoomed = size; if (isTauri()) invoke("app_zoom", { percent: size }).catch(() => {}); }
  dressTerminals();
  subs.forEach((f) => f());
}

export async function loadPrefs() {
  const s = await invoke<Prefs>("settings_get").catch(() => null);
  if (!s) return;
  prefs = s;
  store.set("rinne-prefs", JSON.stringify(prefs));
  apply();
}

/** Save one setting. Throws with the reason when it is refused; nothing changes then. null = back to the default. */
export async function setPref<K extends keyof Prefs>(key: K, value: Prefs[K] | null) {
  await invoke("settings_set", { key, value });
  await loadPrefs();
}

export const usePrefs = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => prefs);

apply();
dark.addEventListener("change", () => { prefs = { ...prefs }; apply(); });
// New terminals appear anywhere in the app.
new MutationObserver((l) => { if (l.some((m) => m.addedNodes.length)) dressTerminals(); }).observe(document.documentElement, { childList: true, subtree: true });
