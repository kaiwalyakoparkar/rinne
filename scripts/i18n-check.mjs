#!/usr/bin/env node
// Lists, per language, the strings in t("…") / tr("…") calls (and count(n, "word"): "1 word", "{n} words") that
// app/src/locales/<code>.json does not translate yet, and translations no call uses any more. Untranslated strings show
// in English in the app, so this is a to-do list. A translation must keep every {name} of its English.
// node scripts/i18n-check.mjs [--strict] [--keys]   --strict: exit 1 when anything is missing or broken;
// --keys: print every English string as JSON and stop.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../app/src/", import.meta.url).pathname;
const skip = /(preview\.tsx?|selftest\.ts|\.check\.ts)$/;
const files = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) && !skip.test(p) ? [p] : []; });
const str = (q, body) => (q === "'" ? body.replace(/\\'/g, "'") : JSON.parse(`"${body}"`));
const used = new Set();
for (const f of files(root)) {
  const src = readFileSync(f, "utf8");
  // A plain literal first argument; strings built at run time cannot be checked.
  for (const m of src.matchAll(/\b(?:t|tr)\(\s*(["'])((?:\\.|(?!\1).)*)\1/g)) used.add(str(m[1], m[2]));
  for (const m of src.matchAll(/\bcount\([^,()]+(?:\([^()]*\))?[^,()]*,\s*(["'])((?:\\.|(?!\1).)*)\1\s*\)/g)) { const w = str(m[1], m[2]); used.add(`1 ${w}`); used.add(`{n} ${w}s`); }
}
if (process.argv.includes("--keys")) { console.log(JSON.stringify([...used].sort(), null, 1)); process.exit(0); }
const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
let bad = 0;
for (const f of readdirSync(join(root, "locales")).filter((f) => f.endsWith(".json")).sort()) {
  const have = JSON.parse(readFileSync(join(root, "locales", f), "utf8"));
  const gone = [...used].filter((s) => !have[s]);
  const broken = [...used].filter((s) => have[s] && vars(have[s]) !== vars(s));
  const extra = Object.keys(have).filter((s) => !used.has(s));
  bad += gone.length + broken.length;
  console.log(`${f.replace(".json", "")}: ${used.size - gone.length} of ${used.size} translated, ${broken.length} with wrong {names}, ${extra.length} unused`);
  for (const s of gone) console.log(`  missing: ${JSON.stringify(s)}`);
  for (const s of broken) console.log(`  {names} differ: ${JSON.stringify(s)}`);
  for (const s of extra) console.log(`  unused:  ${JSON.stringify(s)}`);
}
if (process.argv.includes("--strict") && bad) process.exit(1);
