//! Activity: who did what. Approvals and trust clicks are noted in <home>/activity.jsonl as they happen; everything
//! else is read from what Rinne already keeps (schedule history, flow runs, session registries, the repos' reflogs).

use crate::loops::home;
use rinne_core::schedule::{now, Store};
use rinne_core::workspace::Workspace;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    at_ms: i64,
    /// approval | trust | schedule | flow | session | merge
    kind: String,
    /// Who did it: "You", "Schedule", or a session.
    who: String,
    what: String,
    /// allowed | denied | edited | trusted | started | skipped | failed | done | stopped | merged | …
    result: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    terminal: Option<String>,
    #[serde(default)]
    bot: Option<String>,
    #[serde(default)]
    flow: Option<String>,
    /// An edited call: the one you made it instead (logged since 0.1.2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    edited: Option<String>,
}

impl Event {
    fn new(at_ms: i64, kind: &str, who: &str, what: String, result: &str) -> Event {
        Event { at_ms, kind: kind.into(), who: who.into(), what, result: result.into(), detail: String::new(), terminal: None, bot: None, flow: None, edited: None }
    }
}

fn add(ev: &Event) {
    let go = || -> std::io::Result<()> {
        std::fs::create_dir_all(home())?;
        let p = home().join("activity.jsonl");
        if std::fs::metadata(&p).is_ok_and(|m| m.len() > 2 << 20) {
            let all = std::fs::read_to_string(&p)?;
            let lines: Vec<&str> = all.lines().collect();
            Store::at(home()).write("activity.jsonl", (lines[lines.len().saturating_sub(3000)..].join("\n") + "\n").as_bytes()).map_err(std::io::Error::other)?;
        }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(p)?;
        f.write_all((serde_json::to_string(ev)? + "\n").as_bytes())
    };
    if let Err(x) = go() {
        eprintln!("rinne: activity log: {x}");
    }
}

/// One line of what a call would do. The file's own content is left out.
fn call(tool: &str, input: &Value) -> String {
    let s = ["command", "file_path", "notebook_path", "url", "query"].iter().find_map(|k| input[*k].as_str()).unwrap_or("");
    let line = format!("{tool} {s}").split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 300 { line.chars().take(299).collect::<String>() + "…" } else { line }
}

pub fn approval(session: &str, tool: &str, input: &Value, result: &str, reason: &str, edited: Option<&Value>) {
    let mut ev = Event::new(now() * 1000, "approval", "You", call(tool, input), result);
    (ev.terminal, ev.detail, ev.edited) = (Some(session.into()), reason.chars().take(300).collect(), edited.map(|v| call(tool, v)));
    add(&ev);
}

/// Your Inbox decisions on one session's calls, oldest first: a Harness job made from the session reads them.
pub(crate) fn decisions(terminal: &str) -> Vec<rinne_core::harness_chat::Decision> {
    std::fs::read_to_string(home().join("activity.jsonl"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str::<Event>(l).ok())
        .filter(|e| e.kind == "approval" && e.terminal.as_deref() == Some(terminal))
        .map(|e| rinne_core::harness_chat::Decision { at_ms: e.at_ms, line: e.what, result: e.result, note: e.detail, edited: e.edited })
        .collect()
}

/// "Trust and continue" was answered. `same`: the same question of another session of that repo, with the same click.
pub fn trust(terminal: &str, same: bool) {
    let mut ev = Event::new(now() * 1000, "trust", "You", "Trusted the folder of a new copy".into(), "trusted");
    if same {
        ev.detail = "Same repo, with the click on another session".into();
    }
    ev.terminal = Some(terminal.into());
    add(&ev);
}

/// Something done to a session: discarded, forked, archived, unarchived, pull request.
pub fn session(slug: &str, name: &str, who: &str, result: &str, detail: &str) {
    let mut ev = Event::new(now() * 1000, if result == "pull request" { "merge" } else { "session" }, who, format!("Session {name} in {slug}"), result);
    (ev.detail, ev.terminal) = (detail.chars().take(300).collect(), Some(crate::sessions::terminal_name(slug, name)));
    add(&ev);
}

/// Its page is gone, so the line links nowhere.
pub fn bot_deleted(name: &str) {
    let mut ev = Event::new(now() * 1000, "session", "You", format!("Bot {name}"), "deleted");
    ev.detail = "Its notes and files went to the Trash".into();
    add(&ev);
}

/// `main@{1764612345}<tab>merge fix/upload: Fast-forward` -> (time, branch).
fn merge_line(l: &str) -> Option<(i64, &str)> {
    let (at, what) = l.split_once('\t')?;
    let secs = at.rsplit_once("@{")?.1.strip_suffix('}')?.split(' ').next()?.parse().ok()?;
    Some((secs, what.strip_prefix("merge ")?.split(':').next()?))
}

/// The session a merged branch belongs to: its own branch (chosen, or rinne/<name>); an older session no longer in the
/// registry still counts by rinne/<name>. Other branches are not sessions'.
fn merged_session<'a>(branch: &'a str, sessions: &'a [rinne_core::workspace::SessionRec]) -> Option<&'a str> {
    sessions.iter().find(|s| s.branch() == branch).map(|s| s.name.as_str()).or_else(|| branch.strip_prefix("rinne/"))
}

/// Newest first, at most 1000.
#[tauri::command(async)]
pub fn activity_list() -> Vec<Event> {
    let mut out: Vec<Event> = std::fs::read_to_string(home().join("activity.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    for r in Store::new(&home()).history() {
        let who = match r.trigger.as_str() {
            "manual" => "You",
            "webhook" => "Webhook",
            _ => "Schedule",
        };
        let mut ev = Event::new(r.at_ms, "schedule", who, r.name, &r.result);
        (ev.detail, ev.terminal, ev.bot, ev.flow) = (r.reason, r.terminal, r.bot, r.flow);
        out.push(ev);
    }
    for r in rinne_core::flow::Flows::new(&home()).runs() {
        let who = match r.trigger.as_str() {
            "manual" | "step" => "You",
            "webhook" => "Webhook",
            _ => "Schedule",
        };
        let mut ev = Event::new(r.at_ms, "flow", who, r.name, &r.state);
        ev.detail = r.steps.iter().find(|s| s.state == "failed").map(|s| format!("{}: {}", s.name, s.reason)).unwrap_or_default();
        ev.flow = Some(r.flow);
        out.push(ev);
    }
    for ws in Workspace::list(&home()) {
        let term = |n: &str| Some(crate::sessions::terminal_name(&ws.slug, n));
        let sessions = ws.registry().map(|r| r.sessions).unwrap_or_default();
        if let Ok(reg) = ws.registry() {
            for s in reg.sessions {
                let mut ev = Event::new(s.created_ms as i64, "session", "Rinne", format!("Session {} in {}", s.name, ws.slug), "started");
                (ev.detail, ev.terminal) = (s.task.lines().next().unwrap_or("").chars().take(200).collect(), term(&s.name));
                out.push(ev);
            }
        }
        let log = rinne_core::workflow::git(&ws.repo, &["reflog", "show", "-n", "300", "--date=raw", "--format=%gd%x09%gs", &format!("refs/heads/{}", ws.base), "--"]).unwrap_or_default();
        for (secs, name) in log.lines().filter_map(merge_line).filter_map(|(t, b)| Some((t, merged_session(b, &sessions)?))) {
            let mut ev = Event::new(secs * 1000, "merge", "You", format!("Merged {name} into {} of {}", ws.base, ws.slug), "merged");
            ev.terminal = term(name);
            out.push(ev);
        }
    }
    out.sort_by_key(|e| std::cmp::Reverse(e.at_ms));
    out.truncate(1000);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_are_read_from_a_real_reflog() {
        let d = std::env::temp_dir().join(format!("rinne-act-{}", rinne_core::schedule::random_hex(6)));
        std::fs::create_dir_all(&d).unwrap();
        let git = |a: &[&str]| rinne_core::workflow::git(&d, &[&["-c", "user.name=t", "-c", "user.email=t@t"], a].concat()).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["commit", "-q", "--allow-empty", "-m", "start"]);
        git(&["checkout", "-q", "-b", "rinne/upload-bug"]);
        git(&["commit", "-q", "--allow-empty", "-m", "work"]);
        git(&["checkout", "-q", "main"]);
        git(&["merge", "-q", "--ff-only", "rinne/upload-bug"]);
        let log = git(&["reflog", "show", "-n", "300", "--date=raw", "--format=%gd%x09%gs", "refs/heads/main", "--"]);
        let m: Vec<(i64, &str)> = log.lines().filter_map(merge_line).collect();
        assert_eq!(m.len(), 1, "{log}");
        assert!(m[0].1 == "rinne/upload-bug" && (now() - m[0].0).abs() < 60, "{log}");
        assert_eq!(merged_session(m[0].1, &[]), Some("upload-bug"));
        let rec: rinne_core::workspace::SessionRec = serde_json::from_value(serde_json::json!({"name": "fix", "task": "", "created_ms": 0, "status": "merged", "branch": "kai/fix-upload"})).unwrap();
        assert_eq!(merged_session("kai/fix-upload", std::slice::from_ref(&rec)), Some("fix"));
        assert_eq!(merged_session("feature/other", &[rec]), None, "not a session's branch");
        assert_eq!(merge_line("main@{1764612345 +0530}\tmerge kai/fix-upload: Fast-forward"), Some((1764612345, "kai/fix-upload")));
    }

    #[test]
    fn a_call_is_one_short_line_without_file_content() {
        let v = serde_json::json!({"command": "git push\n origin x"});
        assert_eq!(call("Bash", &v), "Bash git push origin x");
        assert_eq!(call("Write", &serde_json::json!({"file_path": "/a/b", "content": "secret"})), "Write /a/b");
        assert_eq!(call("Bash", &serde_json::json!({"command": "x".repeat(900)})).chars().count(), 300);
    }
}
