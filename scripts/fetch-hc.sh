#!/bin/sh
# Copy the pinned herdr-core binary into the app bundle resources.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
src=$(command -v hc) || { echo "hc not on PATH" >&2; exit 1; }
ver=$("$src" --version)
[ "$ver" = "hc 0.1.22" ] || { echo "need hc 0.1.22, found: $ver" >&2; exit 1; }
pin="$root/scripts/hc.sha256"
sum=$(shasum -a 256 "$src" | cut -d' ' -f1)
[ -f "$pin" ] || echo "$sum" > "$pin"
[ "$sum" = "$(cat "$pin")" ] || { echo "hc sha256 $sum does not match $pin" >&2; exit 1; }
mkdir -p "$root/app/src-tauri/bin"
cp "$src" "$root/app/src-tauri/bin/hc"
chmod +x "$root/app/src-tauri/bin/hc"
echo "hc 0.1.22 -> app/src-tauri/bin/hc ($sum)"
