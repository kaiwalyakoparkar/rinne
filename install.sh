#!/bin/sh
# Install or update Rinne: put the latest release in /Applications and open it. Sessions keep running (they live in hc).
#   curl -fsSL https://raw.githubusercontent.com/kaiwalyakoparkar/rinne/main/install.sh | sh
set -eu
# Everything runs from main(), called on the last line: a download cut short runs nothing.
main() {
repo=kaiwalyakoparkar/rinne
asset=Rinne-macos-arm64.zip
app=/Applications/Rinne.app
# SHA-1 of Rinne's release certificate (update.rs RELEASE_CERT): only an app it signed is installed.
cert=5C1BB0AC22FAB585D75D2558C447F47D17A8B3CF

[ "$(uname -s)/$(uname -m)" = Darwin/arm64 ] || { echo "Rinne needs a Mac with Apple silicon." >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Downloading Rinne..."
# ponytail: curl for a public repo, gh while it is private
curl -fsSL --proto '=https' --proto-redir '=https' -o "$tmp/$asset" "https://github.com/$repo/releases/latest/download/$asset" 2>/dev/null ||
  gh release download -R "$repo" -p "$asset" -D "$tmp" 2>/dev/null ||
  { echo "Could not download $asset. If you have access to the private repo, run: gh auth login" >&2; exit 1; }
ditto -x -k "$tmp/$asset" "$tmp"
codesign --verify --deep --strict -R="identifier \"com.kaiwalyakoparkar.rinne\" and certificate leaf = H\"$cert\"" "$tmp/Rinne.app" 2>/dev/null ||
  { echo "The download is not signed by Rinne's release certificate, so nothing was installed." >&2; exit 1; }

if pgrep -xq rinne; then
  osascript -e 'quit app "Rinne"' >/dev/null 2>&1 || true
  i=0
  while pgrep -xq rinne; do
    i=$((i + 1))
    [ $i -lt 300 ] || { echo "Rinne is still open, so nothing was installed. Quit it, then run this again." >&2; exit 1; }
    sleep 0.2
  done
fi
# the previous app goes to the Trash: put it back from there if the new one is bad
[ -e "$app" ] && mv "$app" "$HOME/.Trash/Rinne $(date +%Y-%m-%d\ %H.%M.%S).app"
ditto "$tmp/Rinne.app" "$app"
xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
open "$app"
echo "Rinne is installed in $app and open."
}

main "$@"
