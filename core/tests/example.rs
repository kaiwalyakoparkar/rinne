//! The bundled example (defaults/issue-triage) seals and scores.
use rinne_core::workflow::{CaseRow, Workflow};
use std::path::Path;

#[tokio::test]
async fn example_seals_and_its_score_code_runs() {
    let d = Path::new(env!("CARGO_MANIFEST_DIR")).join("../defaults/issue-triage");
    let rows: Vec<CaseRow> = std::fs::read_to_string(d.join("cases.jsonl")).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(rows.len(), 60);
    let t = tempfile::tempdir().unwrap();
    let key = rinne_core::vault::new_key();
    let wf = Workflow::scaffold(t.path(), "issue-triage", &std::fs::read_to_string(d.join("instructions.md")).unwrap(), "# Issue triage\n").unwrap();
    assert!(!wf.has_cases());
    let score = std::fs::read_to_string(d.join("score.py")).unwrap();
    wf.add_cases(&score, &rows, 20, &key).unwrap();
    assert_eq!(wf.cases().unwrap().len(), 40);
    assert!(wf.add_cases(&score, &rows, 20, &key).is_err(), "sealed once");
    let (s, failed) = rinne_core::runner::score(Path::new("python3"), &wf.score_code(&key).unwrap(), "LABELS: bug", &serde_json::json!(["bug", "needs-repro"])).await.unwrap();
    assert!(s > 0.0 && s < 1.0);
    assert_eq!(failed, ["labels"]);
}
