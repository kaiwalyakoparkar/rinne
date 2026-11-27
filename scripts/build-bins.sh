#!/bin/sh
# Build Rinne's helper binaries and place them, with the pinned hc, in app/src-tauri/bin/ (bundled as resources).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
"$root/scripts/fetch-hc.sh" >/dev/null
cargo build --release -q --manifest-path "$root/Cargo.toml" -p rinne-engine -p rinne-core --bins
mkdir -p "$root/app/src-tauri/bin"
for b in rinne-hook rinne-sessions; do cp "$root/target/release/$b" "$root/app/src-tauri/bin/$b"; done
echo "bins -> app/src-tauri/bin"
