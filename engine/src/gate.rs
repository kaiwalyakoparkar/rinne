//! Approval gate policy and wire format (spec §5, canvas A5/A6/A17/A21/A24).
//! The hook runs `classify` locally so reads keep working when the app is closed; only `Wait` calls go to the
//! app's gate server, and if it is unreachable the hook denies.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    Pass,
    Deny(String),
    Wait,
}

/// Sent by the hook to the gate server, one JSON line.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Request {
    pub session: String,
    pub tool_name: String,
    pub tool_input: Value,
    pub cwd: String,
}

/// Gate server answer, one JSON line. decision: "allow" | "deny".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reply {
    pub decision: String,
    pub reason: String,
}

/// Exact read-only commands (A21): matched whole, after trimming. No shell parsing, so `ls; rm x` never matches.
pub const SHELL_ALLOW: &[&str] = &[
    "git status", "git status --short", "git diff", "git diff --stat", "git diff --cached", "git log", "git log --oneline",
    "git log --oneline -20", "git branch", "git branch -a", "git show", "git remote -v", "ls", "ls -la", "ls -l", "pwd",
];

const READS: &[&str] = &["Read", "Grep", "Glob", "LS", "NotebookRead"];
const WRITES: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];
const INTERNAL: &[&str] = &["TodoWrite", "Task", "Agent", "ExitPlanMode", "EnterPlanMode", "BashOutput", "KillShell", "Skill", "ToolSearch", "AskUserQuestion"];

/// `copy` = the session's own copy; writes inside it pass. `cwd` resolves relative paths.
pub fn classify(tool: &str, input: &Value, copy: &Path, cwd: &Path, home: &Path) -> Verdict {
    let paths: Vec<PathBuf> = ["file_path", "path", "notebook_path"].iter().filter_map(|k| input[*k].as_str()).map(|p| resolve(cwd, p)).collect();
    if let Some(p) = paths.iter().find(|p| is_secret(p, home)) {
        return Verdict::Deny(format!("{} is a secret path; Rinne never lets an agent touch it.", p.display()));
    }
    if READS.contains(&tool) || INTERNAL.contains(&tool) || tool.starts_with("mcp__sessions__") {
        return Verdict::Pass;
    }
    if WRITES.contains(&tool) {
        return if !paths.is_empty() && paths.iter().all(|p| p.starts_with(copy)) { Verdict::Pass } else { Verdict::Wait };
    }
    if tool == "Bash" && input["command"].as_str().is_some_and(|c| SHELL_ALLOW.contains(&c.trim())) {
        return Verdict::Pass;
    }
    Verdict::Wait
}

/// Absolute, with `.` and `..` folded (no filesystem access, so a missing file still resolves).
pub fn resolve(cwd: &Path, p: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for c in cwd.join(p).components() {
        match c {
            Component::ParentDir => { out.pop(); }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

fn is_secret(p: &Path, home: &Path) -> bool {
    [".ssh", ".aws", "Rinne/vault"].iter().any(|s| p.starts_with(home.join(s)))
        || p.components().any(|c| c.as_os_str().to_string_lossy().starts_with(".env"))
}

/// Claude Code PreToolUse hook output.
pub fn hook_output(r: &Reply) -> Value {
    json!({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": r.decision, "permissionDecisionReason": r.reason}})
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    fn c(tool: &str, input: serde_json::Value) -> Verdict {
        classify(tool, &input, Path::new("/w/copy"), Path::new("/w/copy"), Path::new("/Users/me"))
    }

    #[test]
    fn reads_pass_except_secret_paths() {
        assert_eq!(c("Read", json!({"file_path": "/w/copy/src/a.rs"})), Verdict::Pass);
        assert_eq!(c("Read", json!({"file_path": "/etc/hosts"})), Verdict::Pass);
        assert_eq!(c("Grep", json!({"pattern": "x"})), Verdict::Pass);
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/.ssh/id_ed25519"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/w/copy/.env.local"})), Verdict::Deny(_)));
        assert!(matches!(c("Glob", json!({"path": "/Users/me/Rinne/vault/x"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/.aws/credentials"})), Verdict::Deny(_)));
    }

    #[test]
    fn writes_inside_own_copy_pass_outside_wait() {
        assert_eq!(c("Edit", json!({"file_path": "/w/copy/src/a.rs"})), Verdict::Pass);
        assert_eq!(c("Write", json!({"file_path": "notes.md"})), Verdict::Pass);
        assert_eq!(c("Write", json!({"file_path": "/w/other/a.rs"})), Verdict::Wait);
        assert_eq!(c("Write", json!({"file_path": "/w/copy/../other/a.rs"})), Verdict::Wait);
        assert!(matches!(c("Write", json!({"file_path": "/w/copy/.env"})), Verdict::Deny(_)));
    }

    #[test]
    fn shell_passes_only_on_exact_allowlist() {
        assert_eq!(c("Bash", json!({"command": "git status"})), Verdict::Pass);
        assert_eq!(c("Bash", json!({"command": "  git diff  "})), Verdict::Pass);
        assert_eq!(c("Bash", json!({"command": "git status; rm -rf ~"})), Verdict::Wait);
        assert_eq!(c("Bash", json!({"command": "git push"})), Verdict::Wait);
        assert_eq!(c("Bash", json!({"command": "ls && curl x"})), Verdict::Wait);
    }

    #[test]
    fn outside_world_waits_internal_tools_pass() {
        assert_eq!(c("WebFetch", json!({"url": "https://x"})), Verdict::Wait);
        assert_eq!(c("mcp__github__create_issue", json!({})), Verdict::Wait);
        assert_eq!(c("mcp__sessions__message_session", json!({})), Verdict::Pass);
        assert_eq!(c("TodoWrite", json!({})), Verdict::Pass);
        assert_eq!(c("SomethingNew", json!({})), Verdict::Wait);
    }

    #[test]
    fn hook_output_shape() {
        let v = hook_output(&Reply { decision: "deny".into(), reason: "no".into() });
        assert_eq!(v["hookSpecificOutput"]["hookEventName"], "PreToolUse");
        assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
        assert_eq!(v["hookSpecificOutput"]["permissionDecisionReason"], "no");
    }
}
