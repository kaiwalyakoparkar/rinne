#!/usr/bin/env python3
# PreToolUse hook: record the request, block until <dir>/decision exists, answer.
import json, os, sys, time
d = sys.argv[1]
req = json.load(sys.stdin)
t0 = time.time()
json.dump(req, open(os.path.join(d, "request.json"), "w"), indent=1)
p = os.path.join(d, "decision")
while not os.path.exists(p):
    time.sleep(0.5)
dec = json.load(open(p))
out = {"hookSpecificOutput": {"hookEventName": "PreToolUse",
       "permissionDecision": dec["decision"],
       "permissionDecisionReason": dec.get("reason", "decided in Harness inbox")}}
if "updatedInput" in dec:
    out["hookSpecificOutput"]["updatedInput"] = dec["updatedInput"]
open(os.path.join(d, "hook.log"), "a").write("held %.1fs -> %s\n" % (time.time() - t0, dec["decision"]))
print(json.dumps(out))
