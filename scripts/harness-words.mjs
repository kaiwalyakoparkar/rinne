#!/usr/bin/env node
// Plain words on the Harness screens: fails when a UI string (a t("…") text) under app/src/pages/harness/ uses the
// engine's words. "Details" (the expert tabs) lives in pages/Harness.tsx, outside that folder, so it is not checked.
// node scripts/harness-words.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = new URL("../app/src/pages/harness/", import.meta.url).pathname;
const banned = /\b(workers?|tuners?|holdouts?|vaults?|walls?|labels?|cases?|score code|rounds?)\b/i;
let bad = 0, seen = 0;
for (const f of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/preview\.tsx?$/.test(f))) {
  const src = readFileSync(join(dir, f), "utf8");
  for (const m of src.matchAll(/\bt\(\s*(["'])((?:\\.|(?!\1).)*)\1/g)) {
    seen++;
    const w = m[2].replace(/\{\w+\}/g, "").match(banned); // {round} is a value's name, not a word on screen
    if (w) { bad++; console.log(`${f}: "${w[0]}" in ${JSON.stringify(m[2])}`); }
  }
}
console.log(`${seen} strings checked, ${bad} with engine words`);
if (bad) process.exit(1);
