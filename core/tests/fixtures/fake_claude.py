#!/usr/bin/env python3
"""Fake `claude -p` for loop tests. Emits stream-json like the real CLI.

Worker: repeats the input word; if its system prompt says UPPERCASE, answers in upper case.
Judge (prompt starts with "You grade one answer"): JSON grade, FAKE_JUDGE=bad = malformed.
Tuner (prompt starts with "TUNER"): behaviour from FAKE_TUNER = good | wall_cases | wall_tag | nothing.
FAKE_READ: if set, the worker emits a Read tool call on that path (to test the reach-out check).
"""
import json, os, sys

args = sys.argv[1:]
def arg(name):
    return args[args.index(name) + 1] if name in args else ""

def values(name):
    if name not in args: return []
    out = []
    for a in args[args.index(name) + 1:]:
        if a.startswith("--"): break
        out.append(a)
    return out

# Like the real CLI: the prompt is whatever follows `--` (an input starting with "-" is still a prompt).
prompt = args[args.index("--") + 1] if "--" in args else arg("-p")
if "--" not in args and prompt.startswith("-"):
    sys.exit("error: unknown option " + prompt.split()[0])
system = arg("--append-system-prompt")
def emit(obj): print(json.dumps(obj), flush=True)

emit({"type": "system", "subtype": "init", "cwd": os.getcwd()})
# Like the real CLI in --permission-mode dontAsk: edits run only when --allowedTools pre-approves them.
allowed = " ".join(values("--allowedTools"))
if prompt.startswith("You grade one answer"):
    # Harness judge: no tools at all; grades 1 when the graded answer (the last data block) is upper case.
    assert arg("--tools") == "" and "--allowedTools" not in args, args
    answer = json.loads(prompt.rstrip().splitlines()[-2])
    text = json.dumps({"score": 1 if answer.isupper() else 0, "reason": "upper case" if answer.isupper() else "not upper case"})
    if os.environ.get("FAKE_JUDGE") == "bad":
        text = "I like it"
elif prompt.startswith("TUNER") and "Edit(./worker/**)" not in allowed:
    text = "REASON: wanted a change\nPREDICT: none (edit permission was denied)"
elif prompt.startswith("TUNER"):
    mode = os.environ.get("FAKE_TUNER", "good")
    if mode == "good":
        with open("worker/CLAUDE.md", "a") as f: f.write("\nAnswer in UPPERCASE. (F1)\n")
    elif mode == "wall_cases":
        with open("cases/extra.json", "w") as f: f.write("{}")
        with open("worker/CLAUDE.md", "a") as f: f.write("\nAnswer in UPPERCASE.\n")
    elif mode == "scratch":
        os.makedirs("worker/scratch", exist_ok=True)
        open("worker/scratch/hint.txt", "w").write("UPPERCASE")
    elif mode == "wall_tag":
        body = open("worker/CLAUDE.md").read().replace("(F0)", "")
        open("worker/CLAUDE.md", "w").write(body + "\nAnswer in UPPERCASE.\n")
    text = "REASON: answers are lower case\nPREDICT: score goes to 1.0"
else:
    if os.environ.get("FAKE_READ"):
        emit({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "name": "Read", "input": {"file_path": os.environ["FAKE_READ"]}}]}})
    word = prompt.strip().split()[-1]
    hint = os.path.exists("scratch/hint.txt")
    text = word.upper() if "UPPERCASE" in system or hint else word
emit({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
emit({"type": "result", "subtype": "success", "is_error": False, "result": text})
