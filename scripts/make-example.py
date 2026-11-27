"""Generate the example workflow's sample data: 60 invented issues for the fictional example/lantern repo.
Deterministic (seeded). Run: python3 scripts/make-example.py > defaults/issue-triage/cases.jsonl"""
import json, random
random.seed(452)
AREAS = ["upload", "cache", "sync", "login", "search", "export", "settings", "thumbnails"]
BUG = ["{a} fails with error E{n} when the file is over 2 GB", "Crash on start when the {a} folder is missing", "{a} hangs after waking from sleep",
       "Wrong file count shown after {a}", "{a} loses data when the network drops"]
PERF = ["{a} takes {n} seconds on a large library", "{a} uses {n} MB of memory and keeps growing", "Typing in {a} lags on big folders"]
FEAT = ["Add a way to pause {a}", "Let me choose where {a} saves files", "Support dark mode in {a}", "Keyboard shortcut for {a}"]
DOCS = ["The {a} page in the docs is out of date", "Docs don't explain how {a} handles symlinks", "Typo in the {a} guide"]
QUES = ["How do I move my {a} data to a new Mac?", "Is {a} safe to run on a network drive?", "Can {a} run without an account?"]
VAGUE = ["{a} broken", "{a} doesn't work anymore", "Something wrong with {a}"]
rows = []
for i in range(60):
    a, n = random.choice(AREAS), random.randint(2, 900)
    kind = random.choices(["bug", "perf", "feat", "docs", "ques", "vague"], [5, 2, 3, 2, 2, 2])[0]
    if kind == "bug":
        t = random.choice(BUG); labels = ["bug"]; body = f"Steps: open Lantern, start {a}. Expected it to finish. Got an error. Version 3.{n % 9}. macOS 15, logs attached."
    elif kind == "perf":
        t = random.choice(PERF); labels = ["performance"]; body = f"With about {n}k files, {a} is very slow. It used to be fast in 3.1. No errors in the log."
    elif kind == "feat":
        t = random.choice(FEAT); labels = ["feature"]; body = f"It would help if {a} could do this. Today I work around it by hand."
    elif kind == "docs":
        t = random.choice(DOCS); labels = ["docs"]; body = f"The page for {a} says one thing, the app does another. Link: docs/{a}.md"
    elif kind == "ques":
        t = random.choice(QUES); labels = ["question"]; body = f"I couldn't find this in the docs. Thanks!"
    else:
        t = random.choice(VAGUE); labels = ["bug", "needs-repro"]; body = "Since the last update it just doesn't work. Please fix."
    if kind == "bug" and random.random() < 0.3:
        labels.append("performance") if "hangs" in t else None
    rows.append({"id": f"{100 + i * 7}", "created": f"2026-{1 + i // 6:02d}-{1 + (i * 5) % 27:02d}", "input": f"Issue #{100 + i * 7}: {t.format(a=a, n=n)}\n\n{body}", "label": sorted(set(labels))})
for r in rows:
    print(json.dumps(r))
