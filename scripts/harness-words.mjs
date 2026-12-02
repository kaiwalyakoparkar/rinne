#!/usr/bin/env node
// Plain words where a newcomer meets the Harness: fails when a UI string (a t("…") text) uses the engine's words.
// Checked: the Harness screens (app/src/pages/harness/) and the other places that show Harness jobs: first run and
// Home, the app shell, the Inbox, Search, shortcuts, sessions' "Make a Harness job from this". Not checked:
// pages/Harness.tsx, which is "Details" (the expert tabs), and Flows ("would make a loop" there means a cycle).
// node scripts/harness-words.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const src = new URL("../app/src/", import.meta.url).pathname;
const harness = readdirSync(join(src, "pages/harness")).filter((f) => /\.tsx?$/.test(f) && !/preview\.tsx?$/.test(f)).map((f) => `pages/harness/${f}`);
const files = [...harness, "App.tsx", "prefs.ts", "pages/Setup.tsx", "pages/Inbox.tsx", "pages/Search.tsx", "pages/loopStore.ts", "pages/Sessions.tsx", "pages/project/Git.tsx"];
const banned = /\b(workers?|tuners?|holdouts?|vaults?|walls?|labels?|cases?|score code|rounds?|workflows?|loops?)\b/i;
let bad = 0, seen = 0;
for (const f of files) {
  const text = readFileSync(join(src, f), "utf8");
  for (const m of text.matchAll(/\bt\(\s*(["'])((?:\\.|(?!\1).)*)\1/g)) {
    seen++;
    const w = m[2].replace(/\{\w+\}/g, "").match(banned); // {round} is a value's name, not a word on screen
    if (w) { bad++; console.log(`${f}: "${w[0]}" in ${JSON.stringify(m[2])}`); }
  }
}
console.log(`${seen} strings in ${files.length} files checked, ${bad} with engine words`);
if (bad) process.exit(1);
