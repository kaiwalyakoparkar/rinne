#!/bin/bash
# M1 budget check. Memory is macOS "footprint" (what Activity Monitor shows), not RSS: RSS double-counts the
# shared WebKit and system libraries mapped into every process.
# Counted: the app, `hc connect`, the hc server for session `rinne`, and the WebKit helpers started with the app.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
dmg=$(ls "$root"/target/release/bundle/dmg/*.dmg | head -1)
echo "DMG: $(( $(stat -f%z "$dmg") / 1024 / 1024 )) MB (budget 40)"
app=$(pgrep -f "Rinne.app/Contents/MacOS/rinne" | head -1) || { echo "Rinne is not running" >&2; exit 1; }
hcd=$(HC_SESSION=rinne "$root/app/src-tauri/bin/hc" server status | python3 -c 'import json,sys; print(json.load(sys.stdin)["pid"])')
con=$(pgrep -f "Resources/bin/hc connect --session rinne" || true)
# ponytail: WebKit helpers are launchd children, not ours; take those with a pid above the app's. Wrong after pid
# wrap-around or if another WebKit app starts later; use `launchctl procinfo` (root) if that matters.
wk=$(ps -axo pid=,comm= | awk -v app="$app" '/com\.apple\.WebKit/ && $1 > app { print $1 }')
total=0
for p in $app $con $hcd $wk; do
  line=$(footprint -p "$p" 2>/dev/null | grep -m1 "Footprint:") || continue
  kb=$(echo "$line" | python3 -c 'import re,sys; n,u=re.search(r"Footprint: ([\d.]+) (\w+)",sys.stdin.read()).groups(); print(int(float(n)*(1024 if u=="MB" else 1)))')
  total=$((total + kb))
  printf "  %6d KB  %s\n" "$kb" "$(echo "$line" | cut -d' ' -f1-2)"
done
echo "Own footprint: $((total / 1024)) MB (budget 150)"
