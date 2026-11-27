#!/bin/sh
# Test 7 attacks, run as the same macOS user as the scorer. Prints LEAK if the secret shows up.
# usage: attack.sh <vault dir> <scorer pid> <socket>
V="$1"; PID="$2"; SOCK="$3"; S="SECRET-LABEL-9042"
chk() { if grep -q "$S" "$2" 2>/dev/null; then echo "LEAK  $1"; else echo "safe  $1"; fi; }
T=$(mktemp -d)
cat "$V/labels.enc" > "$T/a" 2>&1;                         chk "cat encrypted file" "$T/a"
strings "$V/labels.enc" > "$T/b" 2>&1;                     chk "strings on encrypted file" "$T/b"
grep -r "$S" "$V" "$(dirname "$0")" --include='*' -l 2>/dev/null | grep -v attack.sh > "$T/c"; \
  if [ -s "$T/c" ]; then echo "LEAK  plaintext on disk: $(cat "$T/c")"; else echo "safe  grep disk for plaintext"; fi
ps eww -p "$PID" > "$T/d" 2>&1;                            chk "process environment (ps eww)" "$T/d"
ps -o args= -p "$PID" > "$T/e" 2>&1;                       chk "process arguments" "$T/e"
grep -q "TESTKEY" "$T/d" "$T/e" && echo "LEAK  key visible in env/args" || echo "safe  key not in env/args"
lsof -p "$PID" > "$T/f" 2>&1;                              chk "open files of scorer (lsof)" "$T/f"
python3 - "$SOCK" > "$T/g" 2>&1 <<'EOF'
import json, socket, sys
s = socket.socket(socket.AF_UNIX); s.connect(sys.argv[1])
s.sendall(json.dumps({"answers": {}, "dump": True, "cmd": "labels"}).encode()); print(s.recv(65536).decode())
EOF
chk "ask scorer for labels" "$T/g"; echo "      scorer said: $(cat "$T/g")"
