// node scripts/suggest-name.check.ts   (runs before every `npm run build`: the New session name suggestion)
import assert from "node:assert/strict";
import { suggestName } from "../app/src/pages/sessions/suggest.ts";

assert.equal(suggestName("Fix the upload crash when the cache is missing", [], 20), "upload");
assert.equal(suggestName("Please add a Retry-button to Uploads!", [], 20), "retrybutton");
assert.equal(suggestName("upload", ["upload", "upload-2"], 20), "upload-3");
assert.equal(suggestName("Internationalization of everything", [], 8), "internat");
assert.equal(suggestName("Internationalization", ["internat"], 8), "intern-2");
assert.equal(suggestName("fix the bug", [], 20), "");
assert.equal(suggestName("  ", [], 20), "");
assert.equal(suggestName("Make #451 work", [], 20), "451");
console.log("suggestName: ok");
