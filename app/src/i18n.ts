// Languages. English is the source: t(english) looks the English text up in the chosen language's file
// (src/locales/<code>.json) and falls back to the English when there is no translation yet. {name} in a string is
// filled from `vars`. scripts/i18n-check.mjs lists the strings each language still misses.
import { prefsNow } from "./prefs";
import de from "./locales/de.json";
import fr from "./locales/fr.json";
import es from "./locales/es.json";
import hi from "./locales/hi.json";
import ja from "./locales/ja.json";

const LOCALES: Record<string, Record<string, string>> = { de, fr, es, hi, ja };

/** Settings' choices, each in its own language. */
export const LANGUAGES: [string, string][] = [["system", "System"], ["en", "English"], ["de", "Deutsch"], ["fr", "Français"], ["es", "Español"], ["hi", "हिन्दी"], ["ja", "日本語"]];

/** The language in use: the chosen one, or the Mac's when it is one Rinne has, else English. */
export function language(choice = prefsNow().language ?? "system"): string {
  if (choice !== "system") return LOCALES[choice] ? choice : "en";
  const mac = (typeof navigator === "undefined" ? "en" : navigator.language).slice(0, 2).toLowerCase();
  return LOCALES[mac] ? mac : "en";
}

export function t(s: string, vars?: Record<string, string | number>): string {
  const out = LOCALES[language()]?.[s] || s;
  return vars ? out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : out;
}
