#!/usr/bin/env node
// Lists, per language, the strings in t("…") calls that app/src/locales/<code>.json does not translate yet, and the
// translations no t() uses any more. Untranslated strings show in English in the app, so this is a to-do list.
// node scripts/i18n-check.mjs [--strict]   (--strict: exit 1 when anything is missing)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../app/src/", import.meta.url).pathname;
const files = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : []; });
const used = new Set();
// t("…") and t('…') with a plain literal; strings built at run time cannot be checked.
for (const f of files(root)) for (const m of readFileSync(f, "utf8").matchAll(/\bt\(\s*(["'])((?:\\.|(?!\1).)*)\1/g)) used.add(JSON.parse(`"${m[2].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));
let missing = 0;
for (const f of readdirSync(join(root, "locales")).filter((f) => f.endsWith(".json")).sort()) {
  const have = JSON.parse(readFileSync(join(root, "locales", f), "utf8"));
  const gone = [...used].filter((s) => !(s in have) || !have[s]);
  const extra = Object.keys(have).filter((s) => !used.has(s));
  missing += gone.length;
  console.log(`${f.replace(".json", "")}: ${used.size - gone.length} of ${used.size} translated`);
  for (const s of gone) console.log(`  missing: ${JSON.stringify(s)}`);
  for (const s of extra) console.log(`  unused:  ${JSON.stringify(s)}`);
}
if (process.argv.includes("--strict") && missing) process.exit(1);
