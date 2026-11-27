ALLOWED = {"bug", "feature", "docs", "question", "performance", "needs-repro"}


def score(output, label):
    """Labels match yours (overlap), and no invented labels. The worker answers with a line `LABELS: a, b`."""
    line = next((l for l in output.splitlines() if l.strip().upper().startswith("LABELS:")), "")
    said = {x.strip().lower() for x in line.split(":", 1)[-1].split(",") if x.strip()} if line else set()
    truth = set(label)
    overlap = len(said & truth) / len(said | truth) if said | truth else 1.0
    invented = bool(said - ALLOWED)
    failed = []
    if overlap < 1:
        failed.append("labels")
    if invented:
        failed.append("no invented labels")
    if not line:
        failed.append("answer format")
    return {"score": round(0.8 * overlap + 0.2 * (0 if invented else 1), 4), "failed": failed}
