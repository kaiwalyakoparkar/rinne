#!/usr/bin/env python3
# Raw herdr-core client over `hc connect`: hello(framed) -> attach -> type -> resize -> read stream.
import json, os, struct, subprocess, sys, time, select
p = subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=dict(os.environ, HC_SESSION="ghspike"))
def line(obj):
    p.stdin.write((json.dumps(obj) + "\n").encode()); p.stdin.flush()
def readline():
    return json.loads(p.stdout.readline())
line({"jsonrpc": "2.0", "id": 1, "method": "hello", "params": {"framed": True}})
h = readline()
print("hello:", json.dumps(h)[:600])
def frame(ch, kind, payload=b""):
    p.stdin.write(struct.pack("<IBI", ch, kind, len(payload)) + payload); p.stdin.flush()
buf = b""
def frames(timeout):
    global buf
    end = time.time() + timeout; out = []
    while time.time() < end:
        r, _, _ = select.select([p.stdout], [], [], 0.2)
        if r:
            buf += os.read(p.stdout.fileno(), 65536)
        while len(buf) >= 9:
            ch, kind, n = struct.unpack("<IBI", buf[:9])
            if len(buf) < 9 + n: break
            out.append((ch, kind, buf[9:9 + n])); buf = buf[9 + n:]
    return out
frame(0, 0, json.dumps({"jsonrpc": "2.0", "id": 2, "method": "terminal.attach", "params": {"terminal": "t1", "cols": 100, "rows": 30}}).encode())
got = frames(3)
kinds = {}
for ch, k, pl in got:
    kinds[(ch, k)] = kinds.get((ch, k), 0) + len(pl)
    if ch == 0: print("rpc:", pl[:300])
print("after attach, bytes by (channel,kind):", kinds)
chans = sorted({ch for ch, k, pl in got if ch != 0})
ch = chans[0] if chans else 1
frame(ch, 0, b"Reply with exactly RAWOK and nothing else.\r")
got = frames(15)
data = b"".join(pl for c, k, pl in got if c == ch and k == 0)
print("stream bytes after typing:", len(data), "| RAWOK seen:", b"RAWOK" in data, "| other kinds:", sorted({(c, k) for c, k, pl in got if not (c == ch and k == 0)}))
frame(ch, 3, struct.pack("<HH", 80, 24))
got = frames(3)
print("after RESIZE 80x24, redraw bytes:", sum(len(pl) for c, k, pl in got if c == ch and k == 0))
frame(ch, 2)
p.stdin.close(); p.terminate()
