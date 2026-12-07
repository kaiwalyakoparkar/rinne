#!/bin/sh
# Sign a built Rinne.app.
# With the release key (~/.config/rinne/release-signing.p12) it is signed with Rinne's own certificate, and its
# designated requirement pins that certificate. The updater and install.sh accept only an app that meets it, so a zip
# swapped on GitHub or on the way is refused; and macOS keeps the folder permissions you gave Rinne between builds.
# Without the key (you build from source) it is signed ad-hoc: it runs, but the updater won't take it as an update.
# Helpers keep their own signatures: no --deep, so hc stays Developer ID signed.
# Usage: scripts/sign.sh [path/to/Rinne.app]    scripts/sign.sh --new-key (once, then pin what it prints)
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
id=com.kaiwalyakoparkar.rinne
p12=${RINNE_SIGNING_P12:-$HOME/.config/rinne/release-signing.p12}
# `security import` refuses a file with no password. This one is no secret: the file's own permissions (0600) are what
# protect the key, as with the vault key.
p12pw=rinne-release
pin=$(sed -n 's/^const RELEASE_CERT: &str = "\([0-9A-F]*\)";$/\1/p' "$root/app/src-tauri/src/update.rs")

if [ "${1:-}" = --new-key ]; then
  [ ! -e "$p12" ] || { echo "$p12 already exists. Installed copies trust only its certificate: keep it." >&2; exit 1; }
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$(dirname "$p12")"
  (
    umask 077
    openssl req -x509 -newkey rsa:3072 -nodes -days 10950 -subj "/CN=Rinne Release" -keyout "$tmp/key.pem" -out "$tmp/cert.pem" \
      -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" -addext "basicConstraints=critical,CA:false" 2>/dev/null
    # Old-style encryption: the only kind `security import` reads.
    openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -out "$p12" -passout "pass:$p12pw" -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1
  )
  h=$(openssl x509 -in "$tmp/cert.pem" -outform der | shasum -a 1 | cut -c1-40 | tr a-f A-F)
  echo "Made $p12. Back it up somewhere safe: without it, installed copies refuse every update."
  echo "Pin it: RELEASE_CERT in app/src-tauri/src/update.rs and cert= in install.sh become $h"
  exit 0
fi

app=${1:-"$root/target/release/bundle/macos/Rinne.app"}
[ -f "$app/Contents/Info.plist" ] || { echo "No app at $app. Build it first." >&2; exit 1; }
sig() { codesign -dvvv "$1" 2>&1 | grep -E '^(CDHash|Authority|TeamIdentifier)=' || true; }
hc="$app/Contents/Resources/bin/hc"
before=$(sig "$hc")

if [ -f "$p12" ]; then
  [ -n "$pin" ] || { echo "No RELEASE_CERT in app/src-tauri/src/update.rs." >&2; exit 1; }
  # A keychain of its own, gone when this script ends: the login keychain is never touched and nothing asks.
  dir=$(mktemp -d)
  kc="$dir/sign.keychain-db"
  pw=$(openssl rand -hex 16)
  trap 'security delete-keychain "$kc" 2>/dev/null || true; rm -rf "$dir"' EXIT
  security create-keychain -p "$pw" "$kc"
  security unlock-keychain -p "$pw" "$kc"
  security import "$p12" -k "$kc" -P "$p12pw" -T /usr/bin/codesign >/dev/null
  security set-key-partition-list -S apple-tool:,apple: -s -k "$pw" "$kc" >/dev/null
  have=$(security find-certificate -a -Z "$kc" | awk '/SHA-1 hash:/ { print $3; exit }')
  [ "$have" = "$pin" ] || { echo "$p12 holds certificate $have, but the app trusts $pin." >&2; exit 1; }
  req="identifier \"$id\" and certificate leaf = H\"$pin\""
  codesign --force --keychain "$kc" --sign "$pin" --identifier "$id" --preserve-metadata=entitlements,flags -r="designated => $req" "$app"
else
  echo "No release key at $p12: signing ad-hoc. Fine for your own build; Rinne's updater won't accept it." >&2
  req="identifier \"$id\""
  codesign --force --sign - --identifier "$id" --preserve-metadata=entitlements,flags -r="designated => $req" "$app"
fi

codesign --verify --deep --strict -R="$req" "$app"
codesign -d -r- "$app" 2>/dev/null | grep -qixF "designated => $req" || { echo "The signature does not have the expected requirement." >&2; exit 1; }
[ "$(sig "$hc")" = "$before" ] || { echo "Signing changed hc's own signature." >&2; exit 1; }
echo "Signed $app"
