"""Test 7: encrypted score vault. Throwaway.

Scorer = stand-in for the app. Key arrives on stdin (never argv, never env, never disk).
Labels are decrypted in memory only. Clients get a number back, nothing else.
usage: printf '%s' "$KEY" | python3 scorer.py <labels.enc> <socket>
"""
import json, os, socket, subprocess, sys

enc, sock_path = sys.argv[1], sys.argv[2]
key = sys.stdin.read().strip()
r, w = os.pipe()
os.write(w, key.encode()); os.close(w)
labels = json.loads(subprocess.run(
    ["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-in", enc, "-pass", f"fd:{r}"],
    pass_fds=[r], capture_output=True, check=True).stdout)
os.close(r)
del key

if os.path.exists(sock_path):
    os.unlink(sock_path)
srv = socket.socket(socket.AF_UNIX); srv.bind(sock_path); srv.listen(4)
calls = 0
while True:
    c, _ = srv.accept()
    try:
        req = json.loads(c.recv(65536) or b"{}")
        calls += 1
        ans = req.get("answers", {})
        hit = sum(1 for k, v in labels.items() if ans.get(k) == v)
        # ponytail: score rounded to 1 decimal; real app also needs a per-run call budget
        c.sendall(json.dumps({"score": round(hit / len(labels), 1), "calls": calls}).encode())
    except Exception as e:
        c.sendall(json.dumps({"error": type(e).__name__}).encode())
    finally:
        c.close()
