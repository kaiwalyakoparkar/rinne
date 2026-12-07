#!/bin/sh
# Pull, rebuild, sign, install to /Applications and reopen that copy. Never opens the copy in target/: two copies of the
# app made macOS ask for folder access again and again. Sessions keep running across the restart (they live in hc).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
git pull -q --ff-only || echo "git pull skipped (local changes or no upstream)"
git log --oneline -5
# This Mac's home folder stays out of the binaries (cargo puts source paths in panic messages); release.sh checks.
export RUSTFLAGS="--remap-path-prefix=$HOME=~ ${RUSTFLAGS:-}"
(cd app && npm run -s tauri build -- --bundles app)
built="$root/target/release/bundle/macos/Rinne.app"
app=/Applications/Rinne.app
scripts/sign.sh "$built"
osascript -e 'quit app "Rinne"' 2>/dev/null || true
i=0
while pgrep -xq rinne; do
  i=$((i + 1))
  [ $i -lt 300 ] || { echo "Rinne is still open, so nothing was installed. Quit it, then run this again." >&2; exit 1; }
  sleep 0.2
done
old="$HOME/.Trash/Rinne $(date +%Y-%m-%d\ %H.%M.%S).app"
if [ -e "$app" ]; then mv "$app" "$old"; fi # the previous app: put it back from the Trash if the new one is bad
ditto "$built" "$app"
open "$app"
echo "Rinne reopened with $(git log --oneline -1)"
