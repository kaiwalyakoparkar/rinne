//! "Keep the last N finished runs": which sessions of a schedule or flow step may be discarded. Each run is a whole copy of
//! the repo, so they pile up; but a copy with work, or one you touched, is never removed. Anything unclear is kept.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// <session dir>/made-by.json: which schedule or flow step made the session, and the prompt it was started with. Sessions
/// without it (yours, older Rinne's) are never looked at.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MadeBy {
    /// "schedule:<id>" or "flow:<id>:<step name>"
    pub by: String,
    pub prompt: String,
}

/// A run is over: its program ended, or it waits at its prompt after its turn. "idle" (you looked at it) only after an
/// hour without a word, so nothing goes while you may be about to answer.
pub fn finished(state: Option<&str>, activity: Option<&str>, quiet_ms: Option<i64>) -> bool {
    match (state, activity) {
        (Some("live"), Some("done")) => true,
        (Some("live"), Some("idle")) => quiet_ms.is_some_and(|q| q >= 3_600_000),
        (Some("live"), _) => false,
        (None | Some("finished" | "lost"), _) => true,
        _ => false,
    }
}

/// Finished runs older than the newest `keep` of them: (name, created). 0 keeps all.
pub fn older(mut finished: Vec<(String, u128)>, keep: u32) -> Vec<String> {
    if keep == 0 {
        return vec![];
    }
    finished.sort_by(|a, b| b.1.cmp(&a.1).then(b.0.cmp(&a.0)));
    finished.into_iter().skip(keep as usize).map(|(n, _)| n).collect()
}

/// What is known about one older run.
#[derive(Debug, Clone)]
pub struct Past {
    pub status: String,
    pub star: bool,
    pub archived: bool,
    pub renamed: bool,
    pub mark: String,
    /// On screen in a window now.
    pub open: bool,
    /// None = git did not say.
    pub changes: Option<usize>,
    pub ahead: Option<usize>,
    /// Files made in the copy that git ignores (build output, reports, .env…): discarding would lose them.
    pub ignored: Option<usize>,
    /// Everything sent to it by a person, from all its transcripts; None = one could not be read.
    pub said: Option<Vec<String>>,
    pub prompt: String,
    pub last_reply: Option<String>,
}

/// Why an older run stays. None = it may go.
pub fn why_keep(p: &Past) -> Option<&'static str> {
    let said = p.said.as_deref();
    let unread = !p.mark.is_empty();
    if p.status != "active" {
        Some("It is merged or already discarded.")
    } else if p.star {
        Some("You pinned it.")
    } else if p.archived || p.renamed {
        Some("You archived or renamed it.")
    } else if p.open {
        Some("It is open now.")
    } else if p.mark != "unread" && unread {
        Some("It asked you something.")
    } else if unread && p.last_reply.as_deref().is_none_or(|r| r.contains('?')) {
        Some("It may ask you something and you have not read it.")
    } else if p.changes != Some(0) {
        Some(if p.changes.is_none() { "Rinne could not check its files." } else { "It has changes." })
    } else if p.ahead != Some(0) {
        Some(if p.ahead.is_none() { "Rinne could not check its commits." } else { "It has commits that are not merged." })
    } else if p.ignored != Some(0) {
        Some(if p.ignored.is_none() { "Rinne could not check its files." } else { "It has files that git ignores." })
    } else if said.is_none_or(|s| s.is_empty()) {
        Some("Rinne could not check its conversation.")
    } else if said.is_some_and(|s| s.iter().any(|m| m.trim() != p.prompt.trim())) {
        Some("You wrote in it.")
    } else {
        None
    }
}

/// What a person sent in a transcript: messages, slash commands, shell lines, and messages queued while Claude worked.
/// Not tool results, not what Claude Code adds by itself.
pub fn said(jsonl: &str) -> Vec<String> {
    let text = |v: &Value| match v {
        Value::String(s) => s.trim().to_owned(),
        Value::Array(a) => a.iter().filter(|b| b["type"] != "tool_result").map(|b| b["text"].as_str().map(str::to_owned).unwrap_or_else(|| format!("[{}]", b["type"].as_str().unwrap_or("?")))).collect::<Vec<_>>().join("\n").trim().to_owned(),
        _ => String::new(),
    };
    jsonl
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["isSidechain"] != true && v["isMeta"] != true && v["isCompactSummary"] != true)
        .filter_map(|v| match v["type"].as_str()? {
            "user" => Some(text(&v["message"]["content"])),
            "queue-operation" if v["operation"] == "enqueue" => Some(text(&v["content"])),
            "attachment" if v["attachment"]["type"] == "queued_command" => Some(text(&v["attachment"]["prompt"])),
            _ => None,
        })
        .filter(|t| !t.is_empty() && !t.starts_with("<task-notification"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A run that may go: every test changes one thing.
    fn gone() -> Past {
        Past { status: "active".into(), star: false, archived: false, renamed: false, mark: String::new(), open: false, changes: Some(0), ahead: Some(0), ignored: Some(0), said: Some(vec!["Check CI.\n".into()]), prompt: "Check CI.".into(), last_reply: Some("All green.".into()) }
    }

    #[test]
    fn only_a_run_nobody_touched_and_with_no_work_may_go() {
        assert_eq!(why_keep(&gone()), None);
        let kept: Vec<(&str, Past)> = vec![
            ("merged", Past { status: "merged".into(), ..gone() }),
            ("discarded", Past { status: "discarded".into(), ..gone() }),
            ("unknown status", Past { status: String::new(), ..gone() }),
            ("pinned", Past { star: true, ..gone() }),
            ("archived", Past { archived: true, ..gone() }),
            ("renamed", Past { renamed: true, ..gone() }),
            ("open", Past { open: true, ..gone() }),
            ("asked", Past { mark: "needs".into(), ..gone() }),
            ("a mark from a newer Rinne", Past { mark: "later".into(), ..gone() }),
            ("unread question", Past { mark: "unread".into(), last_reply: Some("Found two. Which one first?".into()), ..gone() }),
            ("unread, reply unknown", Past { mark: "unread".into(), last_reply: None, ..gone() }),
            ("uncommitted", Past { changes: Some(1), ..gone() }),
            ("git failed", Past { changes: None, ..gone() }),
            ("ahead", Past { ahead: Some(1), ..gone() }),
            ("ahead unknown", Past { ahead: None, ..gone() }),
            ("ignored files", Past { ignored: Some(1), ..gone() }),
            ("ignored unknown", Past { ignored: None, ..gone() }),
            ("no conversation", Past { said: Some(vec![]), ..gone() }),
            ("unreadable conversation", Past { said: None, ..gone() }),
            ("typed in", Past { said: Some(vec!["Check CI.".into(), "thanks".into()]), ..gone() }),
            ("only typed in", Past { said: Some(vec!["/clear".into()]), ..gone() }),
            ("no prompt known", Past { prompt: String::new(), ..gone() }),
        ];
        for (what, p) in kept {
            assert!(why_keep(&p).is_some(), "{what}");
        }
        assert_eq!(why_keep(&Past { mark: "unread".into(), ..gone() }), None, "unread, but nothing is asked");
        assert!(why_keep(&Past { star: true, changes: Some(0), mark: "unread".into(), ..gone() }).is_some());
    }

    #[test]
    fn the_newest_finished_runs_stay_and_zero_keeps_all() {
        let v = |n: &[(&str, u128)]| n.iter().map(|(a, b)| (a.to_string(), *b)).collect::<Vec<_>>();
        let runs = v(&[("r-2", 20), ("r-4", 40), ("r-1", 10), ("r-3", 30)]);
        assert_eq!(older(runs.clone(), 2), ["r-2", "r-1"]);
        assert_eq!(older(runs.clone(), 3), ["r-1"]);
        assert!(older(runs.clone(), 0).is_empty() && older(runs.clone(), 4).is_empty() && older(runs, 99).is_empty());
        assert!(older(vec![], 1).is_empty());
    }

    #[test]
    fn running_waiting_and_just_seen_runs_are_not_finished() {
        let hour = Some(3_600_000);
        assert!(finished(Some("live"), Some("done"), None));
        assert!(finished(Some("live"), Some("idle"), hour));
        assert!(!finished(Some("live"), Some("idle"), Some(3_599_999)) && !finished(Some("live"), Some("idle"), None));
        for a in [Some("working"), Some("blocked"), Some("trust"), Some("new word"), None] {
            assert!(!finished(Some("live"), a, hour), "{a:?}");
        }
        assert!(finished(None, None, None) && finished(Some("finished"), None, None) && finished(Some("lost"), None, None));
        assert!(!finished(Some("starting"), None, hour));
    }

    #[test]
    fn everything_a_person_sends_counts_and_nothing_else() {
        let u = |c: Value| json!({"type": "user", "message": {"content": c}});
        let lines = [
            u(json!("Check CI.")),
            u(json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}])),
            json!({"type": "user", "isMeta": true, "message": {"content": "added"}}),
            json!({"type": "user", "isCompactSummary": true, "message": {"content": "summary"}}),
            json!({"type": "user", "isSidechain": true, "message": {"content": "helper prompt"}}),
            u(json!("<task-notification>done</task-notification>")),
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "All green."}]}}),
            json!({"type": "queue-operation", "operation": "dequeue"}),
        ];
        let text = lines.map(|l| l.to_string()).join("\n") + "\nnot json\n";
        assert_eq!(said(&text), ["Check CI."]);
        for (what, more, want) in [
            ("typed", u(json!([{"type": "text", "text": "and the docs"}])), "and the docs"),
            ("slash command", u(json!("<command-name>/clear</command-name>")), "<command-name>/clear</command-name>"),
            ("shell line", u(json!("<bash-input>ls</bash-input>")), "<bash-input>ls</bash-input>"),
            ("interrupted", u(json!([{"type": "text", "text": "[Request interrupted by user]"}])), "[Request interrupted by user]"),
            ("picture only", u(json!([{"type": "image", "source": {}}])), "[image]"),
            ("queued", json!({"type": "queue-operation", "operation": "enqueue", "content": "wait"}), "wait"),
            ("queued, delivered mid-turn", json!({"type": "attachment", "attachment": {"type": "queued_command", "prompt": "also this"}}), "also this"),
            ("from another session", u(json!("You have a new message from another session (Rinne).")), "You have a new message from another session (Rinne)."),
        ] {
            let s = said(&format!("{text}{more}\n"));
            assert_eq!(s, ["Check CI.", want], "{what}");
            assert!(why_keep(&Past { said: Some(s), ..gone() }).is_some(), "{what}");
        }
    }
}
