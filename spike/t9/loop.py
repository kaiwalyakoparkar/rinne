"""Test 9: the whole loop, small and real. Throwaway script, no app.

Worker (haiku, no tools) labels a public GitHub issue. Score code compares with the maintainers' labels.
Tuner (sonnet) sees the worst training cases: input, worker output, score, how many labels were missing or
extra. Never the labels. It proposes ONE change. Old and new run side by side; keep only if the average gain
is at least the threshold and its 95% range stays above zero. Holdout is run once at the end.

usage: python3 loop.py raw-pandas.json out_dir
"""
import json, os, random, re, statistics, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

RAW, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
ALLOWED = ["Bug", "Docs", "CI", "Enhancement", "Performance", "IO CSV", "Arrow", "Strings", "Regression",
           "Missing-data", "Build", "Testing", "Deprecate", "Error Reporting", "Typing"]
N_TRAIN, N_HOLD, REPEATS, ROUNDS, WORST, PAR = 40, 20, 3, 5, 6, 6
random.seed(7)
LOG = open(os.path.join(OUT, "log.txt"), "a")


def log(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True); LOG.write(s + "\n"); LOG.flush()


def claude(prompt, model, system):
    for attempt in range(3):
        r = subprocess.run(["claude", "-p", prompt, "--model", model, "--system-prompt", system,
                            "--allowedTools", "", "--setting-sources", "", "--strict-mcp-config",
                            "--mcp-config", '{"mcpServers":{}}'],
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, cwd=OUT, timeout=300)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout
        time.sleep(5 * (attempt + 1))
    return ""


def work(case, instructions):
    out = claude(f"Issue title: {case['title']}\n\nIssue body:\n{case['body']}\n\nAllowed labels: {', '.join(ALLOWED)}",
                 "haiku", instructions + "\n\nAnswer with exactly one line: LABELS: label1, label2")
    m = re.search(r"LABELS:\s*(.*)", out)
    if not m:
        return None  # unscored, never 0
    return sorted({l.strip() for l in m.group(1).split(",")} & set(ALLOWED))


def score(pred, truth):  # the score code: plain code, no AI
    p, t = set(pred), set(truth)
    return len(p & t) / len(p | t) if p | t else 1.0


def run_all(cases, instructions, repeats, tag):
    jobs = [(c, r) for c in cases for r in range(repeats)]
    with ThreadPoolExecutor(PAR) as ex:
        preds = list(ex.map(lambda j: work(j[0], instructions), jobs))
    res = {c["n"]: [] for c in cases}
    unscored = 0
    for (c, r), p in zip(jobs, preds):
        if p is None:
            unscored += 1; continue
        res[c["n"]].append({"pred": p, "score": score(p, c["labels"]),
                            "missing": len(set(c["labels"]) - set(p)), "extra": len(set(p) - set(c["labels"]))})
    log(f"  [{tag}] {len(jobs)} runs, {unscored} unscored")
    return res


def case_means(res):
    return {n: statistics.mean(x["score"] for x in v) for n, v in res.items() if v}


def mean(d):
    return statistics.mean(d.values())


def paired(old, new):
    ns = [n for n in old if n in new]
    gains = [new[n] - old[n] for n in ns]
    g = statistics.mean(gains)
    boots = sorted(statistics.mean(random.choices(gains, k=len(gains))) for _ in range(4000))
    return g, boots[100], boots[3899]


raw = json.load(open(RAW))
cases = []
for r in sorted(raw, key=lambda r: r["created"]):
    t = sorted(set(r["labels"]) & set(ALLOWED))
    if t and len(r["body"]) > 80:
        cases.append({"n": r["n"], "created": r["created"], "title": r["title"], "body": r["body"], "labels": t})
hold, train = cases[-N_HOLD:], cases[-(N_HOLD + N_TRAIN):-N_HOLD]  # holdout = newest, by date
log(f"cases: train {len(train)} ({train[0]['created'][:10]}..{train[-1]['created'][:10]}), "
    f"holdout {len(hold)} ({hold[0]['created'][:10]}..{hold[-1]['created'][:10]})")

BASE = "You label GitHub issues for the pandas repository. Choose every label from the allowed list that applies."
inst = BASE
journal = []

# baseline, 3 repeats, to measure how much the mean moves with no change
base = run_all(train, inst, 3, "baseline")
rep_means = [statistics.mean(v[i]["score"] for v in base.values() if len(v) > i) for i in range(3)]
noise = statistics.pstdev(rep_means)
thr = max(2 * noise, 0.01)
log(f"baseline mean {mean(case_means(base)):.3f}; repeat means {[round(x, 3) for x in rep_means]}; "
    f"noise {noise:.4f}; threshold set now = {thr:.3f}")

last = base
for rnd in range(1, ROUNDS + 1):
    cm = case_means(last)
    worst = sorted(cm, key=cm.get)[:WORST]
    by_n = {c["n"]: c for c in train}
    report = "\n\n".join(
        f"CASE {n}\nTitle: {by_n[n]['title']}\nBody: {by_n[n]['body'][:700]}\nWorker answered: {last[n][0]['pred']}\n"
        f"Score: {cm[n]:.2f}. Labels missing: {last[n][0]['missing']}. Labels that should not be there: {last[n][0]['extra']}."
        for n in worst)
    out = claude(
        f"Allowed labels: {', '.join(ALLOWED)}\n\nCURRENT INSTRUCTIONS:\n{inst}\n\nJOURNAL OF EARLIER ROUNDS:\n"
        + ("\n".join(journal) or "(none)") + f"\n\nWORST CASES:\n{report}",
        "sonnet",
        "You improve the instructions of a worker agent that labels GitHub issues. You never see the right labels, "
        "only the score and how many labels were missing or extra. Propose exactly ONE small change to the "
        "instructions: add, reword or remove one rule. Do not mention specific cases. Reply in this exact format:\n"
        "REASON: <one sentence>\nPREDICT: <one sentence>\nNEW INSTRUCTIONS:\n<the full new instructions>")
    m = re.search(r"REASON:\s*(.*?)\nPREDICT:\s*(.*?)\nNEW INSTRUCTIONS:\s*\n(.*)", out, re.S)
    if not m:
        log(f"round {rnd}: tuner gave no usable proposal"); journal.append(f"round {rnd}: no proposal"); continue
    reason, predict, new_inst = m.group(1).strip(), m.group(2).strip(), m.group(3).strip()
    old_res = run_all(train, inst, REPEATS, f"round {rnd} old")
    new_res = run_all(train, new_inst, REPEATS, f"round {rnd} new")
    g, lo, hi = paired(case_means(old_res), case_means(new_res))
    keep = g >= thr and lo > 0
    log(f"round {rnd}: old {mean(case_means(old_res)):.3f} new {mean(case_means(new_res)):.3f} gain {g:+.3f} "
        f"range [{lo:+.3f}, {hi:+.3f}] -> {'KEPT' if keep else 'REVERTED'}\n    reason: {reason}\n    predict: {predict}")
    journal.append(f"round {rnd}: {'kept' if keep else 'reverted'} gain {g:+.3f} range [{lo:+.3f},{hi:+.3f}]. Change reason: {reason}")
    json.dump({"reason": reason, "predict": predict, "new": new_inst, "gain": g, "lo": lo, "hi": hi, "kept": keep},
              open(os.path.join(OUT, f"round{rnd}.json"), "w"), indent=1)
    if keep:
        inst, last = new_inst, new_res
    else:
        last = old_res

# holdout: once, starting setup vs tuned setup
if inst == BASE:
    log("holdout: no change was kept, so there is nothing to check")
else:
    h_old = run_all(hold, BASE, 3, "holdout start")
    h_new = run_all(hold, inst, 3, "holdout tuned")
    g, lo, hi = paired(case_means(h_old), case_means(h_new))
    log(f"HOLDOUT: start {mean(case_means(h_old)):.3f} tuned {mean(case_means(h_new)):.3f} gain {g:+.3f} "
        f"range [{lo:+.3f}, {hi:+.3f}] -> {'HOLDS UP' if lo > 0 else 'DOES NOT HOLD UP'}")
open(os.path.join(OUT, "final-instructions.txt"), "w").write(inst)
log("done")
