#!/bin/sh
# Publish the built app as GitHub release v<version> and mark it Latest, so install.sh hands it out.
# Build from main and run scripts/sign.sh first. Usage: scripts/release.sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
v=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' app/src-tauri/tauri.conf.json)
app=target/release/bundle/macos/Rinne.app
git fetch -q origin main
[ "$(git branch --show-current)" = main ] && [ -z "$(git status --porcelain --untracked-files=no)" ] &&
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Release from a clean main that matches GitHub." >&2; exit 1; }
built=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")
[ "$built" = "$v" ] || { echo "The built app is $built but the code says $v. Build again." >&2; exit 1; }
pin=$(sed -n 's/^const RELEASE_CERT: &str = "\([0-9A-F]*\)";$/\1/p' app/src-tauri/src/update.rs)
codesign --verify --deep --strict -R="identifier \"com.kaiwalyakoparkar.rinne\" and certificate leaf = H\"$pin\"" "$app" 2>/dev/null ||
  { echo "Not signed with Rinne's release key: installed copies would refuse it. Run scripts/sign.sh (needs the key)." >&2; exit 1; }
# A build without reload.sh's --remap-path-prefix carries this Mac's home folder path in its panic messages.
if grep -rlaF "$HOME/" "$app/Contents/MacOS" "$app/Contents/Resources/bin/rinne-hook" "$app/Contents/Resources/bin/rinne-sessions" >/dev/null; then
  echo "The build contains $HOME paths. Build with scripts/reload.sh." >&2; exit 1
fi
notes=docs/releases/v$v.md
[ -f "$notes" ] || { echo "Write the release notes in $notes first." >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ditto -c -k --sequesterRsrc --keepParent "$app" "$tmp/Rinne-macos-arm64.zip"
gh release create "v$v" "$tmp/Rinne-macos-arm64.zip" --target main --latest --title "Rinne $v" --notes-file "$notes"
latest=$(gh api 'repos/{owner}/{repo}/releases/latest' --jq .tag_name)
[ "$latest" = "v$v" ] || { echo "v$v was published, but Latest is $latest. Fix it: gh release edit v$v --latest" >&2; exit 1; }
echo "v$v is out and marked Latest."
