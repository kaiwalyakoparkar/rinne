#!/bin/sh
# Re-sign a built Rinne.app ad-hoc with a designated requirement that stays the same between builds, so macOS keeps the
# folder permissions you gave it (a plain ad-hoc signature is tied to one exact build). Helpers keep their own
# signatures: no --deep, so hc stays Developer ID signed. Usage: scripts/sign.sh [path/to/Rinne.app]
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
app=${1:-"$root/target/release/bundle/macos/Rinne.app"}
id=com.kaiwalyakoparkar.rinne
[ -f "$app/Contents/Info.plist" ] || { echo "No app at $app. Build it first." >&2; exit 1; }

sig() { codesign -dvvv "$1" 2>&1 | grep -E '^(CDHash|Authority|TeamIdentifier)=' || true; }
hc="$app/Contents/Resources/bin/hc"
before=$(sig "$hc")
codesign --force --sign - --identifier "$id" --preserve-metadata=entitlements,flags -r="designated => identifier \"$id\"" "$app"

codesign --verify --deep --strict "$app"
codesign -d -r- "$app" 2>/dev/null | grep -qx "designated => identifier \"$id\"" || { echo "The signature does not have the expected requirement." >&2; exit 1; }
[ "$(sig "$hc")" = "$before" ] || { echo "Signing changed hc's own signature." >&2; exit 1; }
echo "Signed $app"
