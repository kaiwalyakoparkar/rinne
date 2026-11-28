#!/bin/sh
# Pull, rebuild the release app and reopen it. Sessions keep running across the restart (they live in hc).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
git pull -q --ff-only || echo "git pull skipped (local changes or no upstream)"
git log --oneline -5
(cd app && npm run -s tauri build -- --bundles app)
osascript -e 'quit app "Rinne"' 2>/dev/null || true
while pgrep -xq rinne; do sleep 0.2; done
open "$root/target/release/bundle/macos/Rinne.app"
echo "Rinne reopened with $(git log --oneline -1)"
