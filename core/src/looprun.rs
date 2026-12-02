//! The loop (spec §7): baseline, then rounds of tuner proposal → walls → old vs new → keep or revert,
//! then the sealed holdout once. Two steps call a model; everything else is plain code.

use crate::runner::{self, Call};
use crate::stats::{self, Paired};
use crate::vault::VaultKey;
use crate::workflow::{commit, git, Workflow};
use anyhow::{Context, Result};
use crate::harness::Scorer;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

/// What the user sees when asked to review a proposal before it is tested.
#[derive(Debug, Clone, Serialize)]
pub struct Proposal {
    pub round: usize,
    pub reason: String,
    pub predict: String,
    pub diff: String,
}

/// Returns true to test the change, false to veto it (reverted untested).
pub type Review = Arc<dyn Fn(Proposal) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send>> + Send + Sync>;

#[derive(Clone)]
pub struct LoopConfig {
    pub claude: PathBuf,
    pub python: PathBuf,
    pub model: String,
    pub tuner_model: String,
    pub rounds: usize,
    pub repeats: usize,
    pub worst: usize,
    pub parallel: usize,
    pub timeout: Duration,
    pub worker_tools: String,
    pub tuner_tools: String,
    pub worker_allow: String,
    pub tuner_allow: String,
    pub worker_env: Vec<(String, String)>,
    pub tuner_env: Vec<(String, String)>,
    /// None = unattended. Some = ask before testing each proposal.
    pub review: Option<Review>,
}

impl Default for LoopConfig {
    fn default() -> Self {
        LoopConfig {
            claude: "claude".into(),
            python: "python3".into(),
            model: "haiku".into(),
            tuner_model: "sonnet".into(),
            rounds: 5,
            repeats: 3,
            worst: 6,
            parallel: 4,
            timeout: Duration::from_secs(300),
            worker_tools: "Read Grep Glob Write".into(),
            tuner_tools: "Read Edit Write Glob Grep".into(),
            worker_allow: "Read Grep Glob Edit(./scratch/**)".into(),
            tuner_allow: "Read Grep Glob Edit(./worker/**) Edit(./tuner/proposals.md)".into(),
            worker_env: vec![],
            tuner_env: vec![],
            review: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoundResult {
    pub round: usize,
    /// "kept", "reverted", "no proposal", or "wall: <why>"
    pub verdict: String,
    pub reason: String,
    pub predict: String,
    /// The proposed change to worker/ (unified diff), empty when there was none.
    pub diff: String,
    pub old: Option<f64>,
    pub new: Option<f64>,
    pub paired: Option<Paired>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoopSummary {
    pub baseline: f64,
    pub threshold: f64,
    pub final_score: f64,
    pub rounds: Vec<RoundResult>,
    pub holdout: Option<Paired>,
    pub holdout_start: Option<f64>,
    pub holdout_tuned: Option<f64>,
    pub unscored: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type")]
pub enum LoopEvent {
    Phase { round: usize, phase: String },
    /// The loop waits for the user to test or veto this proposal.
    Review(Proposal),
    RunDone { done: usize, total: usize },
    RoundDone(RoundResult),
    Done(LoopSummary),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunScore {
    pub n: usize,
    pub score: f64,
    pub failed: Vec<String>,
    pub output: String,
}

/// case id -> scored runs. Unscored runs are left out, never counted as 0.
type Batch = BTreeMap<String, Vec<RunScore>>;

struct Job {
    id: String,
    input: String,
    label: Value,
}

pub async fn run_loop(wf: &Workflow, key: &VaultKey, cfg: &LoopConfig, on: impl Fn(LoopEvent) + Send + Sync + 'static) -> Result<LoopSummary> {
    let marker = wf.dir.join("runs/.in-progress");
    if marker.exists() {
        // A run was interrupted (app quit, crash): whatever the tuner left behind is not the user's edit.
        revert(&wf.dir)?;
    }
    fs::create_dir_all(wf.dir.join("runs"))?;
    fs::write(&marker, "")?;
    let r = run_inner(wf, key, cfg, Arc::new(on)).await;
    if r.is_err() {
        revert(&wf.dir)?;
    }
    let _ = fs::remove_file(&marker);
    r
}

async fn run_inner(wf: &Workflow, key: &VaultKey, cfg: &LoopConfig, on: Arc<dyn Fn(LoopEvent) + Send + Sync>) -> Result<LoopSummary> {
    let labels = wf.labels(key)?;
    // Python score code, or a rubric Claude grades with (Harness "Claude judges"); both sealed in the vault.
    let code = crate::harness::scorer(wf, key)?;
    let train: Vec<Job> = wf
        .cases()?
        .into_iter()
        .filter_map(|c| labels.get(&c.id).map(|l| Job { id: c.id, input: c.input, label: l.clone() }))
        .collect();
    // Hand edits made outside the app become part of the starting setup, never silently reverted.
    commit(&wf.dir, "edits before loop")?;
    // The holdout compares against the setup as it was before this loop, not the very first commit.
    let start_rev = git(&wf.dir, &["rev-parse", "HEAD"])?.trim().to_owned();
    if wf.versions()?.is_empty() {
        git(&wf.dir, &["tag", "v1", &start_rev])?;
    }
    let mut unscored = 0;

    on(LoopEvent::Phase { round: 0, phase: "baseline".into() });
    let base_dir = fresh(&wf.dir.join("runs/0-baseline"))?;
    let worker = snapshot(wf, "HEAD", &base_dir)?;
    let (mut last, u) = run_batch(cfg, &code, &train, &worker, &base_dir, cfg.repeats, &on).await?;
    unscored += u;
    if last.is_empty() {
        anyhow::bail!("No baseline run was scored ({u} unscored). Check that Claude Code runs on this Mac and that the score code works.");
    }
    let rep_means: Vec<f64> = (0..cfg.repeats)
        .map(|i| last.values().filter_map(|v| v.iter().find(|r| r.n == i)).map(|r| r.score).collect::<Vec<_>>())
        .filter(|v| !v.is_empty())
        .map(|v| stats::mean(&v))
        .collect();
    let threshold = stats::threshold(&rep_means);
    let baseline = overall(&last);
    fs::write(base_dir.join("scores.json"), serde_json::to_vec_pretty(&last)?)?;

    let mut rounds = Vec::new();
    for r in 1..=cfg.rounds {
        let dir = fresh(&wf.dir.join(format!("runs/{r}")))?;
        on(LoopEvent::Phase { round: r, phase: "proposal".into() });
        let report = report(wf, &train, &last, cfg.worst)?;
        fs::write(dir.join("report.md"), &report)?;
        let tuner = runner::call(&Call {
            claude: &cfg.claude,
            cwd: &wf.dir,
            prompt: &format!("TUNER\n{TUNER_PROMPT}\n\n{report}"),
            system_append: None,
            settings: None,
            model: &cfg.tuner_model,
            tools: &cfg.tuner_tools,
            allow: &cfg.tuner_allow,
            env: &cfg.tuner_env,
            timeout: cfg.timeout,
        })
        .await;
        let (reason, predict, tuner_paths) = match &tuner {
            Ok(t) => {
                fs::write(dir.join("tuner.jsonl"), &t.trace)?;
                let txt = t.text.clone().unwrap_or_default();
                (field(&txt, "REASON"), field(&txt, "PREDICT"), t.paths.clone())
            }
            Err(e) => (format!("tuner failed: {e:#}"), String::new(), vec![]),
        };
        let mut res = RoundResult { round: r, verdict: String::new(), reason, predict, diff: String::new(), old: None, new: None, paired: None };

        on(LoopEvent::Phase { round: r, phase: "walls".into() });
        let changed = changed_files(&wf.dir)?;
        if let Some(why) = walls(wf, &changed, &tuner_paths)? {
            res.verdict = format!("wall: {why}");
            revert(&wf.dir)?;
        } else if !changed.iter().any(|p| p.starts_with("worker/")) {
            res.verdict = "no proposal".into();
            revert(&wf.dir)?;
        } else if let Some(false) = {
            git(&wf.dir, &["add", "-A", "--", "worker"])?;
            res.diff = git(&wf.dir, &["diff", "--cached", "--", "worker"])?;
            match &cfg.review {
                Some(ask) => {
                    let p = Proposal { round: r, reason: res.reason.clone(), predict: res.predict.clone(), diff: res.diff.clone() };
                    on(LoopEvent::Review(p.clone()));
                    on(LoopEvent::Phase { round: r, phase: "waiting for your review".into() });
                    Some(ask(p).await)
                }
                None => None,
            }
        } {
            res.verdict = "vetoed".into();
            revert(&wf.dir)?;
        } else {
            on(LoopEvent::Phase { round: r, phase: "old vs new".into() });
            let old_w = snapshot(wf, "HEAD", &dir.join("old"))?;
            let new_w = copy_vetted_worker(wf, &dir.join("new/worker"))?;
            let (old, u1) = run_batch(cfg, &code, &train, &old_w, &dir.join("old"), cfg.repeats, &on).await?;
            let (new, u2) = run_batch(cfg, &code, &train, &new_w, &dir.join("new"), cfg.repeats, &on).await?;
            unscored += u1 + u2;
            let p = stats::paired(&case_means(&old), &case_means(&new), r as u64);
            res.old = Some(overall(&old));
            res.new = Some(overall(&new));
            res.paired = Some(p);
            fs::write(dir.join("scores.json"), serde_json::to_vec_pretty(&serde_json::json!({"old": old, "new": new}))?)?;
            // Also refuse a change that makes more runs fail to produce a scored answer: those cases drop out of the
            // pairing and would otherwise make a worse worker look better.
            if stats::keep(&p, threshold) && p.n >= 3 && u2 <= u1 {
                res.verdict = "kept".into();
                commit(&wf.dir, &format!("round {r}: {}", res.reason))?;
                last = new;
            } else {
                res.verdict = "reverted".into();
                revert(&wf.dir)?;
                last = old;
            }
        }
        journal(wf, &res)?;
        commit(&wf.dir, &format!("journal: round {r}"))?;
        on(LoopEvent::RoundDone(res.clone()));
        rounds.push(res);
    }

    let mut summary = LoopSummary { baseline, threshold, final_score: overall(&last), rounds, holdout: None, holdout_start: None, holdout_tuned: None, unscored };
    if summary.rounds.iter().any(|r| r.verdict == "kept") {
        let n = wf.versions()?.len() + 1;
        git(&wf.dir, &["tag", &format!("v{n}")])?;
    }
    let used = wf.vault.join("holdout.used");
    if summary.rounds.iter().any(|r| r.verdict == "kept") && !used.exists() {
        on(LoopEvent::Phase { round: cfg.rounds + 1, phase: "holdout".into() });
        fs::write(&used, format!("opened by the loop that ended at {}\n", git(&wf.dir, &["rev-parse", "HEAD"])?.trim()))?;
        let hold: Vec<Job> = wf.holdout(key)?.into_iter().map(|c| Job { id: c.id, input: c.input, label: c.label }).collect();
        // Holdout runs live in the vault, out of the tuner's reach.
        let hdir = fresh(&wf.vault.join("holdout-runs"))?;
        let start_w = snapshot(wf, &start_rev, &hdir.join("start"))?;
        let tuned_w = snapshot(wf, "HEAD", &hdir.join("tuned"))?;
        let (a, u1) = run_batch(cfg, &code, &hold, &start_w, &hdir.join("start"), cfg.repeats, &on).await?;
        let (b, u2) = run_batch(cfg, &code, &hold, &tuned_w, &hdir.join("tuned"), cfg.repeats, &on).await?;
        summary.unscored += u1 + u2;
        summary.holdout = Some(stats::paired(&case_means(&a), &case_means(&b), 0));
        summary.holdout_start = Some(overall(&a));
        summary.holdout_tuned = Some(overall(&b));
    }
    fs::write(wf.dir.join("runs/summary.json"), serde_json::to_vec_pretty(&summary)?)?;
    on(LoopEvent::Done(summary.clone()));
    Ok(summary)
}

const TUNER_PROMPT: &str = "You improve the instructions of a worker agent. Its files are in worker/ (CLAUDE.md and \
others). Read the report below, failures.md and tuner/journal.md. Make exactly ONE small change to files in worker/: \
add, reword or remove one rule. Never edit worker/.claude/settings.json, cases/, worker/cache/ or anything outside \
worker/; if the worker needs a permission, append the request to tuner/proposals.md instead. Rules tagged like (F2) \
trace to a logged failure: you may reword them, never delete them. You never see the right answers. When done, reply \
in this exact format:\nREASON: <one sentence>\nPREDICT: <one sentence>\nThe person who reads these two sentences is \
not an expert: say in plain words what the change does to the answers, without words like case, label, holdout or \
worker.";

/// Run every job `repeats` times on its own copy of `worker`, in parallel, and score each run.
async fn run_batch(cfg: &LoopConfig, code: &Scorer, jobs: &[Job], worker: &Path, dir: &Path, repeats: usize, on: &Arc<dyn Fn(LoopEvent) + Send + Sync>) -> Result<(Batch, usize)> {
    fs::create_dir_all(dir)?;
    let sem = Arc::new(Semaphore::new(cfg.parallel.max(1)));
    let total = jobs.len() * repeats;
    let done = Arc::new(AtomicUsize::new(0));
    let mut set = tokio::task::JoinSet::new();
    for j in jobs {
        for n in 0..repeats {
            let (sem, done, on, cfg) = (Arc::clone(&sem), Arc::clone(&done), Arc::clone(on), cfg.clone());
            let (id, input, label, code) = (j.id.clone(), j.input.clone(), j.label.clone(), code.clone());
            let (worker, dir) = (worker.to_path_buf(), dir.to_path_buf());
            set.spawn(async move {
                let _permit = sem.acquire().await.expect("semaphore open");
                let r = one_run(&cfg, &code, &id, n, &input, &label, &worker, &dir).await;
                on(LoopEvent::RunDone { done: done.fetch_add(1, Ordering::Relaxed) + 1, total });
                (id, r)
            });
        }
    }
    let mut batch = Batch::new();
    let mut unscored = 0;
    while let Some(j) = set.join_next().await {
        let (id, r) = j?;
        match r {
            Ok(Some(s)) => batch.entry(id).or_default().push(s),
            _ => unscored += 1,
        }
    }
    batch.values_mut().for_each(|v| v.sort_by_key(|r| r.n));
    Ok((batch, unscored))
}

#[allow(clippy::too_many_arguments)]
async fn one_run(cfg: &LoopConfig, code: &Scorer, id: &str, n: usize, input: &str, label: &Value, worker: &Path, dir: &Path) -> Result<Option<RunScore>> {
    let Some(text) = worker_answer(cfg, id, n, input, worker, dir).await? else { return Ok(None) };
    match crate::harness::score(code, cfg, input, &text, label, dir).await {
        Ok((score, failed)) => Ok(Some(RunScore { n, score, failed, output: text })),
        Err(_) => Ok(None),
    }
}

/// One worker run on its own copy of `worker`; the trace is saved in `dir`. None = no usable answer (unscored).
async fn worker_answer(cfg: &LoopConfig, id: &str, n: usize, input: &str, worker: &Path, dir: &Path) -> Result<Option<String>> {
    // ponytail: a fresh copy of the worker folder per run, so runs never see each other's scratch/; costs disk
    // proportional to worker/cache. Share a read-only cache if that gets big.
    let cwd = copy_worker(worker, &dir.join(format!("{id}.{n}.work")))?;
    let system = fs::read_to_string(cwd.join("CLAUDE.md")).unwrap_or_default();
    let settings = cwd.join(".claude/settings.json");
    let r = runner::call(&Call {
        claude: &cfg.claude,
        cwd: &cwd,
        prompt: input,
        system_append: Some(&system),
        settings: settings.exists().then_some(settings.as_path()),
        model: &cfg.model,
        tools: &cfg.worker_tools,
        allow: &cfg.worker_allow,
        env: &cfg.worker_env,
        timeout: cfg.timeout,
    })
    .await;
    let out = match r {
        Ok(r) => r,
        Err(_) => {
            let _ = fs::remove_dir_all(&cwd);
            return Ok(None);
        }
    };
    fs::write(dir.join(format!("{id}.{n}.jsonl")), &out.trace)?;
    let outside = runner::reached_out(&out.paths, &cwd);
    let _ = fs::remove_dir_all(&cwd);
    if outside {
        return Ok(None);
    }
    Ok(out.text)
}

/// Harness "Use it": one run of the current worker on a new input, in the same sandbox as practice runs. The trace
/// goes to runs/use/<run_id>.0.jsonl. Returns None when the run gave no usable answer.
pub async fn run_once(wf: &Workflow, cfg: &LoopConfig, run_id: &str, input: &str) -> Result<Option<String>> {
    let dir = wf.dir.join("runs/use");
    let worker = snapshot(wf, "HEAD", &dir.join(format!("{run_id}.worker")))?;
    let r = worker_answer(cfg, run_id, 0, input, &worker, &dir).await;
    let _ = fs::remove_dir_all(dir.join(format!("{run_id}.worker")));
    r
}

fn case_means(b: &Batch) -> BTreeMap<String, f64> {
    b.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.clone(), stats::mean(&v.iter().map(|r| r.score).collect::<Vec<_>>()))).collect()
}

fn overall(b: &Batch) -> f64 {
    stats::mean(&case_means(b).into_values().collect::<Vec<_>>())
}

/// Worst cases first: input, one output, score, failed checks. Never the label.
fn report(wf: &Workflow, jobs: &[Job], last: &Batch, worst: usize) -> Result<String> {
    let means = case_means(last);
    let mut ids: Vec<_> = means.keys().cloned().collect();
    ids.sort_by(|a, b| means[a].total_cmp(&means[b]));
    let mut s = String::from("# Report\n\n## Worst cases\n");
    for id in ids.iter().take(worst) {
        let job = jobs.iter().find(|j| &j.id == id).expect("case exists");
        let run = &last[id][0];
        let input: String = job.input.chars().take(1500).collect();
        s += &format!("\n### Case {id}: score {:.2}\nFailed checks: {}\n\nInput:\n{input}\n\nWorker answered:\n{}\n", means[id], if run.failed.is_empty() { "none".into() } else { run.failed.join(", ") }, run.output);
    }
    s += &format!("\n## Failure log\n{}\n## Journal\n{}", fs::read_to_string(wf.dir.join("failures.md"))?, fs::read_to_string(wf.dir.join("tuner/journal.md"))?);
    Ok(s)
}

fn field(text: &str, name: &str) -> String {
    text.lines().find_map(|l| l.trim().strip_prefix(&format!("{name}:")).map(|v| v.trim().to_owned())).unwrap_or_default()
}

fn changed_files(dir: &Path) -> Result<Vec<String>> {
    Ok(git(dir, &["status", "--porcelain", "-uall"])?.lines().filter_map(|l| l.get(3..)).map(|p| p.trim_matches('"').to_owned()).collect())
}

/// The walls (spec §7). Some(reason) means the round is reverted.
fn walls(wf: &Workflow, changed: &[String], tuner_paths: &[String]) -> Result<Option<String>> {
    for p in changed {
        if p == "worker/.claude/settings.json" {
            return Ok(Some("changed the worker's permission file".into()));
        }
        if p.starts_with("worker/cache/") || p.starts_with("cases/") {
            return Ok(Some(format!("touched {p}")));
        }
        if !p.starts_with("worker/") && p != "tuner/proposals.md" {
            return Ok(Some(format!("changed {p}, outside worker/")));
        }
    }
    if tuner_paths.iter().any(|p| p.contains("/vault/") || p.contains("holdout") || p.starts_with("runs/holdout")) {
        return Ok(Some("reached for the vault or the holdout".into()));
    }
    for p in changed.iter().filter(|p| p.starts_with("worker/")) {
        let before = git(&wf.dir, &["show", &format!("HEAD:{p}")]).unwrap_or_default();
        let after = fs::read_to_string(wf.dir.join(p)).unwrap_or_default();
        if let Some(t) = tags(&before).difference(&tags(&after)).next() {
            return Ok(Some(format!("deleted tagged rule ({t})")));
        }
    }
    Ok(None)
}

fn tags(s: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let b = s.as_bytes();
    for i in 0..b.len() {
        if b[i] == b'(' && b.get(i + 1) == Some(&b'F') {
            let digits: String = s[i + 2..].chars().take_while(char::is_ascii_digit).collect();
            if !digits.is_empty() && s[i + 2 + digits.len()..].starts_with(')') {
                out.insert(format!("F{digits}"));
            }
        }
    }
    out
}

pub fn revert(dir: &Path) -> Result<()> {
    git(dir, &["reset", "-q", "--hard", "HEAD"])?;
    // -x also removes ignored files (worker/scratch/*), so nothing the tuner hid there survives; runs/ is kept.
    git(dir, &["clean", "-fdqx", "-e", "runs", "-e", "runs/**"])?;
    Ok(())
}

fn fresh(d: &Path) -> Result<PathBuf> {
    if d.exists() {
        fs::remove_dir_all(d)?;
    }
    fs::create_dir_all(d)?;
    Ok(d.to_path_buf())
}

/// The proposed worker: tracked and new files only, never git-ignored ones (scratch/), so what is tested is what a
/// keep would commit.
fn copy_vetted_worker(wf: &Workflow, dst: &Path) -> Result<PathBuf> {
    for f in git(&wf.dir, &["ls-files", "-co", "--exclude-standard", "--", "worker"])?.lines() {
        let rel = Path::new(f).strip_prefix("worker").unwrap_or(Path::new(f));
        let to = dst.join(rel);
        if let Some(p) = to.parent() {
            fs::create_dir_all(p)?;
        }
        fs::copy(wf.dir.join(f), &to).with_context(|| format!("copying {f}"))?;
    }
    fs::create_dir_all(dst.join("scratch"))?;
    Ok(dst.to_path_buf())
}

fn journal(wf: &Workflow, r: &RoundResult) -> Result<()> {
    let mut s = fs::read_to_string(wf.dir.join("tuner/journal.md"))?;
    s += &format!("\n## Round {}\nChange: {}\nPrediction: {}\n", r.round, or_dash(&r.reason), or_dash(&r.predict));
    if let (Some(o), Some(n), Some(p)) = (r.old, r.new, r.paired) {
        s += &format!("Old {o:.3} · new {n:.3} · gain {:+.3} (likely range {:+.3} to {:+.3})\n", p.gain, p.lo, p.hi);
    }
    s += &format!("Verdict: {}\n", r.verdict);
    fs::write(wf.dir.join("tuner/journal.md"), s)?;
    Ok(())
}

fn or_dash(s: &str) -> &str {
    if s.is_empty() { "—" } else { s }
}

/// Extract worker/ as of `rev` into `<dst>/worker`.
fn snapshot(wf: &Workflow, rev: &str, dst: &Path) -> Result<PathBuf> {
    fs::create_dir_all(dst)?;
    let archive = std::process::Command::new("git").arg("-C").arg(&wf.dir).args(["archive", rev, "worker"]).output().context("git archive")?;
    anyhow::ensure!(archive.status.success(), "git archive {rev} failed");
    let mut tar = std::process::Command::new("tar").arg("-x").arg("-C").arg(dst).stdin(std::process::Stdio::piped()).spawn()?;
    std::io::Write::write_all(tar.stdin.as_mut().expect("piped"), &archive.stdout)?;
    drop(tar.stdin.take());
    anyhow::ensure!(tar.wait()?.success(), "tar failed");
    Ok(dst.join("worker"))
}

fn copy_worker(src: &Path, dst: &Path) -> Result<PathBuf> {
    fn copy(src: &Path, dst: &Path) -> std::io::Result<()> {
        fs::create_dir_all(dst)?;
        for e in fs::read_dir(src)? {
            let e = e?;
            let to = dst.join(e.file_name());
            if e.file_type()?.is_dir() { copy(&e.path(), &to)? } else { fs::copy(e.path(), to).map(|_| ())? }
        }
        Ok(())
    }
    copy(src, dst).with_context(|| format!("copying {}", src.display()))?;
    Ok(dst.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_found() {
        assert_eq!(tags("a (F1) b (F12) (Fx) (F3"), ["F1".to_string(), "F12".to_string()].into_iter().collect());
    }

    #[test]
    fn field_parsing() {
        assert_eq!(field("REASON: x y\nPREDICT: z", "PREDICT"), "z");
        assert_eq!(field("nothing", "REASON"), "");
    }
}
