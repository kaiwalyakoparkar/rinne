#!/bin/sh
# Real keystrokes against the built app (the in-app self-test can't press real keys): the menu bar's shortcuts,
# then ⌘W keeps the app running and reopening brings the window back, then ⌘Q quits (no live session: no question).
# Needs Accessibility permission for the terminal running it. Uses a fresh /tmp home; never ~/Rinne.
# Usage: sh scripts/real-keys.sh   (after: cd app && npm run tauri build -- --bundles app)
set -e
APP="$(cd "$(dirname "$0")/.." && pwd)/target/release/bundle/macos/Rinne.app"
H=/tmp/rst-k$(date +%H%M%S)
mkdir -p "$H" && echo '{"onboarded":true}' > "$H/settings.json"
if pgrep -x rinne >/dev/null; then echo "quit the running Rinne first (this drives the process named rinne)"; exit 1; fi
open -n --env RINNE_HOME="$H" "$APP"
for _ in $(seq 1 30); do osascript -e 'tell application "System Events" to return count of windows of (first process whose name is "rinne")' 2>/dev/null | grep -q 1 && break; sleep 0.5; done
sleep 3 # the page loads after the window shows
text() { osascript -e '
on walk(e, d)
  set o to ""
  if d > 14 then return o
  tell application "System Events"
    try
      if role of e is "AXStaticText" then set o to o & (value of e) & " | "
      repeat with c in (UI elements of e)
        set o to o & my walk(c, d + 1)
      end repeat
    end try
  end tell
  return o
end walk
tell application "System Events" to return my walk(window 1 of (first process whose name is "rinne"), 0)'; }
# Waits until Rinne is really in front before typing: a key sent while another app is in front goes to that app
# (run 1 of 3 lost ⌘4 and ⌘W that way).
cmd() { osascript -e "tell application \"System Events\"
  set p to first process whose name is \"rinne\"
  repeat 20 times
    set frontmost of p to true
    delay 0.25
    if frontmost of p then exit repeat
  end repeat
  if not frontmost of p then error \"Rinne did not come to the front\"
  keystroke \"$1\" using command down
end tell" >/dev/null || { echo "FAIL could not bring Rinne to the front for ⌘$1"; fail=1; }; sleep 1; }
esc() { osascript -e 'tell application "System Events" to key code 53'; sleep 0.5; }
fail=0
# Polls up to 5 s: the page renders a moment after the key (the first check after launch hit that).
check() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do if text | grep -qF "$2"; then echo "ok   $1"; return; fi; sleep 0.5; done
  echo "FAIL $1 (no \"$2\" on screen: $(text | cut -c1-160))"; fail=1
}
cmd 4; check "⌘4 opens Sessions" "Add a project to start"
cmd 3; check "⌘3 opens Bots" "No bots yet"
cmd 6; check "⌘6 opens Connections" "Agent CLIs"
cmd 1; check "⌘1 opens Home" "What do you need?"
cmd ,; check "⌘, opens Connections" "Notifications"
cmd /; check "⌘/ shows the shortcuts" "Keyboard shortcuts"; esc
cmd k; osascript -e 'tell application "System Events" to keystroke "zzqq"'; sleep 0.5; check "⌘K shows the palette and takes typing" "Nothing matches"; esc
cmd w
n=$(osascript -e 'tell application "System Events" to return count of windows of (first process whose name is "rinne")')
if pgrep -x rinne >/dev/null && [ "$n" = 0 ]; then echo "ok   ⌘W hides the window, Rinne keeps running"; else echo "FAIL ⌘W (windows: $n)"; fail=1; fi
open "$APP"; sleep 1.5
check "reopening brings the same page back" "Notifications"
cmd q; sleep 2
if pgrep -x rinne >/dev/null; then echo "FAIL ⌘Q did not quit"; fail=1; else echo "ok   ⌘Q quits"; fi
echo "home: $H"
exit $fail
