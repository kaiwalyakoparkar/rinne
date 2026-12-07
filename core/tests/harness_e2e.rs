//! A Harness job end to end against the fake `claude` (tests/fixtures/fake_claude.py): made from a Draft, practised
//! by the unchanged loop with a generated check or the Claude judge, then its page, story, undo and "Use it".
use rinne_core::harness::{self as hx, Check, CheckKind, Draft, Example, Practice, Story};
use rinne_core::looprun::{run_loop, run_once, LoopConfig};
use rinne_core::vault::new_key;
use rinne_core::workflow::Workflow;
use serde_json::json;
use std::path::Path;
use std::sync::Mutex;

fn draft(check: Check) -> Draft {
    Draft {
        name: "Shout".into(),
        job: "Say the last word, loudly.".into(),
        template: "blank".into(),
        instructions: "Repeat the last word of the input. (F0)\n".into(),
        answer_kind: "text".into(),
        choices: None,
        examples: (0..10).map(|i| Example { id: format!("c{i:02}"), input: format!("Say word{i:02}"), answer: json!(format!("WORD{i:02}")), aside: false }).collect(),
        check,
        practice: Practice { preset: "quick".into(), ask_each: false, model: None, coach_model: None },
        from_session: None,
        from_chat: None,
        step: None,
    }
}

fn cfg(judge: &str) -> LoopConfig {
    LoopConfig {
        claude: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_claude.py"),
        rounds: 1,
        repeats: 2,
        tuner_env: vec![("FAKE_TUNER".into(), "good".into()), ("FAKE_JUDGE".into(), judge.into())],
        ..LoopConfig::default()
    }
}

async fn practise(wf: &Workflow, key: &rinne_core::vault::VaultKey, c: &LoopConfig) -> rinne_core::looprun::LoopSummary {
    let story = Mutex::new(Story::new(wf, wf.labels(key).unwrap().len(), wf.holdout(key).unwrap().len()));
    let sw = Workflow::open(&wf.dir.parent().unwrap().parent().unwrap().to_path_buf(), &wf.name).unwrap();
    run_loop(wf, key, c, move |ev| {
        let (lines, log) = story.lock().unwrap().on(&ev, 1);
        hx::record(&sw, &ev, &lines, log).unwrap();
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn generated_check_practice_page_story_and_undo() {
    let t = tempfile::tempdir().unwrap();
    let key = new_key();
    let wf = Workflow::open(t.path(), &hx::create(t.path(), &key, &draft(Check { ignore_case: Some(false), ..Check::new(CheckKind::Exact) })).unwrap()).unwrap();
    let s = practise(&wf, &key, &cfg("")).await;
    assert_eq!((s.baseline, s.rounds[0].verdict.as_str()), (0.0, "kept"));

    let o = hx::overview(&wf, &key, false).unwrap();
    assert_eq!((o.now.right, o.now.of, o.before.as_ref().unwrap().right), (8, 8, 0));
    assert_eq!(o.final_.as_ref().map(|f| (f.right, f.of, f.before_right)), Some((2, 2, 0)));
    assert!(o.misses.is_empty() && o.binary);
    assert_eq!(o.learned[0].verdict, "kept");
    let keys: Vec<String> = hx::story(&wf).iter().map(|l| l.text_key.clone()).collect();
    assert_eq!((keys.first().map(String::as_str), keys.last().map(String::as_str)), (Some("harness.story.trying"), Some("harness.story.final")), "oldest first");
    for k in ["trying", "result", "thinking", "idea", "testing", "kept", "final_check", "done"] {
        assert!(keys.contains(&format!("harness.story.{k}")), "{k} missing in {keys:?}");
    }

    // Use it: one run of the current (tuned) instructions.
    assert_eq!(run_once(&wf, &cfg(""), "u1", "Say hello").await.unwrap().as_deref(), Some("HELLO"));

    // Undo the kept change: the instructions go back; the next practice numbers on from round 2.
    hx::undo(&wf, 1).unwrap();
    assert!(!std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap().contains("UPPERCASE"));
    let s = practise(&wf, &key, &LoopConfig { rounds: 0, ..cfg("") }).await;
    assert_eq!(s.baseline, 0.0);
    let o = hx::overview(&wf, &key, false).unwrap();
    assert_eq!(o.now.right, 0, "the re-check is the new score");
    assert_eq!(o.learned[0].verdict, "undone");
    assert_eq!(o.misses.len(), 8);
}

#[tokio::test]
async fn claude_judge_grades_and_a_bad_reply_is_unscored() {
    let t = tempfile::tempdir().unwrap();
    let key = new_key();
    let wf = Workflow::open(t.path(), &hx::create(t.path(), &key, &draft(Check { rubric: Some("Upper case.".into()), ..Check::new(CheckKind::Claude) })).unwrap()).unwrap();
    let s = practise(&wf, &key, &cfg("")).await;
    assert_eq!((s.baseline, s.rounds[0].verdict.as_str(), s.final_score), (0.0, "kept", 1.0));
    // The tuner's report never carries the rubric.
    let report = std::fs::read_to_string(wf.dir.join("runs/1/report.md")).unwrap();
    assert!(!report.contains("Upper case.") && report.contains("below the rubric"));

    let t2 = tempfile::tempdir().unwrap();
    let wf2 = Workflow::open(t2.path(), &hx::create(t2.path(), &key, &draft(Check { rubric: Some("Upper case.".into()), ..Check::new(CheckKind::Claude) })).unwrap()).unwrap();
    let r = run_loop(&wf2, &key, &cfg("bad"), |_| {}).await;
    assert!(r.unwrap_err().to_string().contains("No baseline run was scored"), "malformed grades are unscored, never 0");

    let c = Check { rubric: Some("Upper case.".into()), ..Check::new(CheckKind::Claude) };
    let tr = hx::try_check(&c, &cfg(""), "Say hi", &json!("HI"), "HI", t.path()).await.unwrap();
    assert!(tr.right && tr.reason == "upper case", "{tr:?}");
}
