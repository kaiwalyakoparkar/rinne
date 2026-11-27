//! Real `claude -p` against the example data. Costs model calls: run on purpose with
//! `cargo test -p rinne-core --test real_claude -- --ignored --nocapture`.
use rinne_core::looprun::{run_loop, LoopConfig};
use rinne_core::workflow::{CaseRow, Workflow};
use std::path::Path;

#[tokio::test]
#[ignore]
async fn one_real_round_on_the_example() {
    let d = Path::new(env!("CARGO_MANIFEST_DIR")).join("../defaults/issue-triage");
    let rows: Vec<CaseRow> = std::fs::read_to_string(d.join("cases.jsonl")).unwrap().lines().take(12).map(|l| serde_json::from_str(l).unwrap()).collect();
    let t = tempfile::tempdir().unwrap();
    let key = rinne_core::vault::new_key();
    let wf = Workflow::create(t.path(), "issue-triage", &std::fs::read_to_string(d.join("instructions.md")).unwrap(), &std::fs::read_to_string(d.join("score.py")).unwrap(), &rows, 4, &key).unwrap();
    let cfg = LoopConfig { rounds: 1, repeats: 1, parallel: 4, model: "haiku".into(), tuner_model: "haiku".into(), ..LoopConfig::default() };
    let s = run_loop(&wf, &key, &cfg, |e| eprintln!("{}", serde_json::to_string(&e).unwrap())).await.unwrap();
    eprintln!("SUMMARY {}", serde_json::to_string_pretty(&s).unwrap());
    eprintln!("JOURNAL\n{}", std::fs::read_to_string(wf.dir.join("tuner/journal.md")).unwrap());
    let total = 8 + if s.rounds[0].paired.is_some() { 16 } else { 0 } + if s.holdout.is_some() { 8 } else { 0 };
    assert!(s.unscored < total, "most real runs must be scored ({} unscored of {total})", s.unscored);
    assert!(s.baseline > 0.0, "a real worker should get some labels right");
}
