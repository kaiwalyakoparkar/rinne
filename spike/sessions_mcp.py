#!/usr/bin/env python3
# Minimal stdio MCP server: list_sessions, message_session. No dependencies.
import json, os, sys, time
ROOT, ME = sys.argv[1], sys.argv[2]
TOOLS = [
 {"name": "list_sessions", "description": "List the other sessions working in this project and what each is doing.",
  "inputSchema": {"type": "object", "properties": {}}},
 {"name": "message_session", "description": "Send a short message to another session by name.",
  "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}}, "required": ["to", "text"]}},
]
def reply(i, result): sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": i, "result": result}) + "\n"); sys.stdout.flush()
for raw in sys.stdin:
    m = json.loads(raw)
    if "id" not in m: continue
    if m["method"] == "initialize":
        reply(m["id"], {"protocolVersion": m["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "sessions", "version": "0"}})
    elif m["method"] == "tools/list":
        reply(m["id"], {"tools": TOOLS})
    elif m["method"] == "tools/call":
        a = m["params"].get("arguments", {})
        if m["params"]["name"] == "list_sessions":
            text = open(os.path.join(ROOT, "registry.json")).read()
        else:
            with open(os.path.join(ROOT, "inbox-%s.jsonl" % a["to"]), "a") as f:
                f.write(json.dumps({"from": ME, "text": a["text"], "at": time.time()}) + "\n")
            text = "delivered; %s reads it on its next turn" % a["to"]
        reply(m["id"], {"content": [{"type": "text", "text": text}]})
    else:
        reply(m["id"], {})
