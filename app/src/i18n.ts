// Languages. English is the source: t(english) looks the English text up in the chosen language's file
// (src/locales/<code>.json) and falls back to the English when there is no translation yet. {name} in a string is
// filled from `vars`. scripts/i18n-check.mjs lists the strings each language still misses.
// The language is read once, when the page loads (labels made at load time use it too): Settings reloads the page
// when you pick another. It comes from the settings cache prefs.ts keeps in localStorage; ?lang=de overrides it in the
// browser preview. Messages from the Rust backend stay in English.
import { createElement, Fragment, ReactNode } from "react";
import de from "./locales/de.json";
import fr from "./locales/fr.json";
import es from "./locales/es.json";
import hi from "./locales/hi.json";
import ja from "./locales/ja.json";

const LOCALES: Record<string, Record<string, string>> = { de, fr, es, hi, ja };

/** Settings' choices, each in its own language. */
export const LANGUAGES: [string, string][] = [["system", "System"], ["en", "English"], ["de", "Deutsch"], ["fr", "Français"], ["es", "Español"], ["hi", "हिन्दी"], ["ja", "日本語"]];

/** The language for a choice: the chosen one, or the Mac's when Rinne has it, else English. */
export function language(choice: string): string {
  if (choice !== "system") return LOCALES[choice] ? choice : "en";
  const mac = (typeof navigator === "undefined" ? "en" : navigator.language).slice(0, 2).toLowerCase();
  return LOCALES[mac] ? mac : "en";
}

function chosen(): string {
  try {
    const url = new URLSearchParams(location.search).get("lang");
    if (url) return url;
    return JSON.parse(localStorage.getItem("rinne-prefs") ?? "{}").language ?? "system";
  } catch {
    return "system";
  }
}

/** The language in use on this page. */
export const current = language(chosen());
const dict = LOCALES[current];

/** With only text and numbers to fill in, a string; with an icon or a link among them, nodes to render. */
export function t(s: string, vars?: Record<string, string | number>): string;
export function t(s: string, vars: Record<string, ReactNode>): ReactNode;
export function t(s: string, vars?: Record<string, ReactNode>): ReactNode {
  const out = dict?.[s] || s;
  if (!vars) return out;
  if (Object.values(vars).every((v) => typeof v === "string" || typeof v === "number")) return out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return createElement(Fragment, null, ...out.split(/(\{\w+\})/).map((part) => {
    const k = part.slice(1, -1);
    return /^\{\w+\}$/.test(part) && k in vars ? vars[k] : part;
  }));
}
