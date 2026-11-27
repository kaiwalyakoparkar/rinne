//! Full loop against a fake `claude` (tests/fixtures/fake_claude.py). No model access.
use rinne_core::looprun::{run_loop, LoopConfig, LoopEvent};
use rinne_core::vault::new_key;
use rinne_core::workflow::{CaseRow, Workflow};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const SCORE: &str = "def score(output, label):\n    ok = output.strip() == label\n    return {'score': 1.0 if ok else 0.0, 'failed': [] if ok else ['exact match']}\n";

fn fake() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_claude.py")
}

fn rows(n: usize) -> Vec<CaseRow> {
    (0..n)
        .map(|i| {
            let w = format!("word{i:02}");
            CaseRow { id: format!("c{i:02}"), created: format!("2026-01-{:02}", i + 1), input: format!("Say {w}"), label: serde_json::json!(w.to_uppercase()) }
        })
        .collect()
}

fn cfg() -> LoopConfig {
    LoopConfig { claude: fake(), rounds: 2, repeats: 2, parallel: 4, ..LoopConfig::default() }
}

fn setup(root: &Path) -> (Workflow, rinne_core::vault::VaultKey) {
    let key = new_key();
    let wf = Workflow::create(root, "echo", "Repeat the last word of the input. (F0)\n", SCORE, &rows(10), 4, &key).unwrap();
    (wf, key)
}

#[tokio::test]
async fn setup_seals_labels_and_holdout() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, _) = setup(dir.path());
    // newest 4 by date are holdout: not in cases/, not readable anywhere in the workflow folder
    let cases = wf.cases().unwrap();
    assert_eq!(cases.len(), 6);
    assert!(!wf.dir.join("cases/c09.json").exists());
    for f in ["labels.enc", "holdout.enc", "score.py.enc"] {
        let b = std::fs::read(wf.vault.join(f)).unwrap();
        assert!(!String::from_utf8_lossy(&b).contains("WORD"), "{f} must be sealed");
    }
    assert!(wf.dir.join(".git").is_dir());
}

#[tokio::test]
async fn good_change_is_kept_and_holds_on_holdout() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev = Arc::clone(&events);
    let c = LoopConfig { tuner_env: vec![("FAKE_TUNER".into(), "good".into())], ..cfg() };
    let s = run_loop(&wf, &key, &c, move |e| ev.lock().unwrap().push(e)).await.unwrap();
    assert_eq!(s.baseline, 0.0);
    assert_eq!(s.rounds[0].verdict, "kept");
    assert!(s.final_score > 0.99);
    let h = s.holdout.expect("holdout runs when a change was kept");
    assert!(h.gain > 0.99 && h.lo > 0.0);
    let journal = std::fs::read_to_string(wf.dir.join("tuner/journal.md")).unwrap();
    assert!(journal.contains("Round 1") && journal.contains("kept"));
    assert!(std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
    assert!(wf.dir.join("runs/0-baseline").is_dir());
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, LoopEvent::RunDone { .. })));
}

#[tokio::test]
async fn tuner_touching_cases_hits_a_wall_and_is_reverted() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig { rounds: 1, tuner_env: vec![("FAKE_TUNER".into(), "wall_cases".into())], ..cfg() };
    let s = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert!(s.rounds[0].verdict.starts_with("wall"), "{}", s.rounds[0].verdict);
    assert!(!wf.dir.join("cases/extra.json").exists());
    assert!(!std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
    assert!(s.holdout.is_none());
}

#[tokio::test]
async fn deleting_a_tagged_rule_hits_a_wall() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig { rounds: 1, tuner_env: vec![("FAKE_TUNER".into(), "wall_tag".into())], ..cfg() };
    let s = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert!(s.rounds[0].verdict.contains("F0"), "{}", s.rounds[0].verdict);
}

#[tokio::test]
async fn run_that_reaches_the_vault_is_unscored_not_zero() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig {
        rounds: 0,
        worker_env: vec![("FAKE_READ".into(), wf.vault.join("labels.enc").display().to_string())],
        ..cfg()
    };
    let e = run_loop(&wf, &key, &c, |_| {}).await.unwrap_err();
    assert!(format!("{e:#}").contains("12 unscored"), "6 cases × 2 repeats all reached out: {e:#}");
}

#[tokio::test]
async fn inputs_that_start_with_a_dash_are_still_prompts() {
    let dir = tempfile::tempdir().unwrap();
    let key = new_key();
    let rows: Vec<CaseRow> = (0..6).map(|i| CaseRow { id: format!("d{i}"), created: format!("2026-02-0{}", i + 1), input: format!("- [ ] say word{i}"), label: serde_json::json!(format!("word{i}")) }).collect();
    let wf = Workflow::create(dir.path(), "dash", "Repeat the last word.\n", SCORE, &rows, 2, &key).unwrap();
    let s = run_loop(&wf, &key, &LoopConfig { rounds: 0, ..cfg() }, |_| {}).await.unwrap();
    assert_eq!(s.unscored, 0);
    assert!(s.baseline > 0.99);
}

#[tokio::test]
async fn holdout_is_used_once_and_kept_out_of_the_workflow_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig { rounds: 1, tuner_env: vec![("FAKE_TUNER".into(), "good".into())], ..cfg() };
    let s1 = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert!(s1.holdout.is_some());
    assert!(!wf.dir.join("runs/holdout").exists(), "holdout traces never land where the tuner can read");
    let s2 = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert!(s2.holdout.is_none(), "the holdout opens once");
}

#[tokio::test]
async fn scratch_files_cannot_smuggle_a_change() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig { rounds: 1, tuner_env: vec![("FAKE_TUNER".into(), "scratch".into())], ..cfg() };
    let s = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert_eq!(s.rounds[0].verdict, "no proposal");
    assert!(!wf.dir.join("worker/scratch/hint.txt").exists());
}

#[tokio::test]
async fn leftovers_of_an_interrupted_round_are_reverted_not_committed() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    std::fs::write(wf.dir.join("runs/.in-progress"), "").unwrap();
    std::fs::write(wf.dir.join("worker/CLAUDE.md"), "Answer in UPPERCASE.\n").unwrap();
    let s = run_loop(&wf, &key, &LoopConfig { rounds: 0, ..cfg() }, |_| {}).await.unwrap();
    assert_eq!(s.baseline, 0.0, "the half-done tuner change was dropped");
    assert!(!wf.dir.join("runs/.in-progress").exists());
}

#[tokio::test]
async fn a_baseline_with_no_scored_runs_stops_the_loop() {
    let dir = tempfile::tempdir().unwrap();
    let (wf, key) = setup(dir.path());
    let c = LoopConfig { claude: "/nonexistent/claude".into(), ..cfg() };
    let e = run_loop(&wf, &key, &c, |_| {}).await.unwrap_err();
    assert!(format!("{e:#}").contains("No baseline run was scored"), "{e:#}");
}
