//! Labels editing, more training cases, score code edits, versions + roll back, veto, proposal diff.
use rinne_core::looprun::{run_loop, LoopConfig};
use rinne_core::vault::new_key;
use rinne_core::workflow::{CaseRow, Workflow};
use std::path::Path;
use std::sync::Arc;

const SCORE: &str = "def score(output, label):\n    ok = output.strip() == label\n    return {'score': 1.0 if ok else 0.0, 'failed': [] if ok else ['exact match']}\n";

fn rows(n: usize, from: usize) -> Vec<CaseRow> {
    (from..from + n).map(|i| CaseRow { id: format!("c{i:02}"), created: format!("2026-01-{:02}", i + 1), input: format!("Say word{i:02}"), label: serde_json::json!(format!("WORD{i:02}")) }).collect()
}

fn cfg() -> LoopConfig {
    LoopConfig { claude: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_claude.py"), rounds: 1, repeats: 2, parallel: 4, tuner_env: vec![("FAKE_TUNER".into(), "good".into())], ..LoopConfig::default() }
}

#[tokio::test]
async fn labels_can_be_read_edited_and_extended_but_the_holdout_stays_sealed() {
    let t = tempfile::tempdir().unwrap();
    let key = new_key();
    let wf = Workflow::create(t.path(), "echo", "Repeat. (F0)\n", SCORE, &rows(10, 0), 4, &key).unwrap();
    assert_eq!(wf.labels(&key).unwrap().len(), 6);
    wf.set_label(&key, "c00", serde_json::json!("NEW")).unwrap();
    assert_eq!(wf.labels(&key).unwrap()["c00"], "NEW");
    assert!(wf.set_label(&key, "c09", serde_json::json!("x")).is_err(), "holdout cases are not editable");
    wf.add_training(&key, &rows(2, 20)).unwrap();
    assert_eq!(wf.cases().unwrap().len(), 8);
    assert!(wf.add_training(&key, &rows(1, 0)).is_err(), "ids are unique");
    wf.set_score_code(&key, "def score(o, l):\n    return {'score': 1.0, 'failed': []}\n").unwrap();
    assert!(wf.score_code(&key).unwrap().contains("1.0, 'failed'"));
}

#[tokio::test]
async fn kept_loops_become_versions_and_can_be_rolled_back() {
    let t = tempfile::tempdir().unwrap();
    let key = new_key();
    let wf = Workflow::create(t.path(), "echo", "Repeat the last word. (F0)\n", SCORE, &rows(10, 0), 4, &key).unwrap();
    let s = run_loop(&wf, &key, &cfg(), |_| {}).await.unwrap();
    assert_eq!(s.rounds[0].verdict, "kept");
    assert!(s.rounds[0].diff.contains("+Answer in UPPERCASE"), "proposal diff: {}", s.rounds[0].diff);
    let v = wf.versions().unwrap();
    assert_eq!(v.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["v1", "v2"]);
    wf.use_version("v1").unwrap();
    assert!(!std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
    wf.use_version("v2").unwrap();
    assert!(std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
}

#[tokio::test]
async fn a_vetoed_proposal_is_reverted_without_testing() {
    let t = tempfile::tempdir().unwrap();
    let key = new_key();
    let wf = Workflow::create(t.path(), "echo", "Repeat the last word. (F0)\n", SCORE, &rows(10, 0), 4, &key).unwrap();
    let c = LoopConfig { review: Some(Arc::new(|_p| Box::pin(async { false }))), ..cfg() };
    let s = run_loop(&wf, &key, &c, |_| {}).await.unwrap();
    assert_eq!(s.rounds[0].verdict, "vetoed");
    assert!(s.rounds[0].paired.is_none(), "not tested");
    assert!(!std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
}
