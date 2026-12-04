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
  menu_bar?: boolean; dock_panel?: boolean; dock_place?: string; dock_hide_idle?: boolean; links_in?: "browser" | "rinne"; language?: string;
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

// Dark and light sit on the app's own canvas and ink (tokens.css: --canvas, --ink), so the terminal reads as part of
// the window, not a black slab in it. Contrast stays pure black and white on purpose.
const TERM: Record<string, { bg: string; theme: Record<string, string>; contrast: number }> = {
  dark: { bg: "#0E0F13", theme: { background: "#0E0F13", foreground: "#F1F2F5", cursor: "#F1F2F5", cursorAccent: "#0E0F13", selectionBackground: "#3A3F4B", selectionForeground: "#F1F2F5" }, contrast: 1 },
  contrast: { bg: "#000000", theme: { background: "#000000", foreground: "#ffffff" }, contrast: 7 },
  light: { bg: "#F6F5F2", theme: { background: "#F6F5F2", foreground: "#1b1d22", cursor: "#1b1d22", cursorAccent: "#F6F5F2", selectionBackground: "#b9c8e8", selectionForeground: "#1b1d22" }, contrast: 4.5 },
};
const given = new WeakMap<Terminal, string>();
function dressTerminals() {
  const which = prefs.term_theme ?? "dark", look = TERM[which === "match" ? themeNow() : which] ?? TERM.dark, size = prefs.term_font ?? 13;
  const sig = `${which}${look.bg}${size}`;
  for (const t of liveTerms) {
    if (given.get(t) === sig) continue;
    given.set(t, sig);
    t.options.theme = { overviewRulerBorder: "#00000000", ...look.theme };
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
