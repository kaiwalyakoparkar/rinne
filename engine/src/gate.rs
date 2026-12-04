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
pub const TABLE_WRITE: &str = "mcp__sessions__table_write";
const INTERNAL:&[&str] = &["TodoWrite", "Task", "Agent", "ExitPlanMode", "EnterPlanMode", "BashOutput", "KillShell", "Skill", "ToolSearch", "AskUserQuestion"];

/// `copy` = the session's own copy; writes inside it pass. `cwd` resolves relative paths. `home` = the user's home;
/// `rinne_home` = Rinne's data folder (~/Rinne or RINNE_HOME).
pub fn classify(tool: &str, input: &Value, copy: &Path, cwd: &Path, home: &Path, rinne_home: &Path) -> Verdict {
    let mut paths: Vec<PathBuf> = ["file_path", "path", "notebook_path"].iter().filter_map(|k| input[*k].as_str()).map(|p| resolve(cwd, p)).collect();
    if tool == "Glob" {
        if let Some(p) = input["pattern"].as_str() {
            paths.push(resolve(cwd, p));
        }
    }
    if let Some(p) = paths.iter().find(|p| is_secret(p, home, rinne_home)) {
        return Verdict::Deny(format!("{} is a secret path; Rinne never lets an agent touch it.", p.display()));
    }
    // Rinne's own tools pass, except a change to a table: a write like any other (rinne-hook lets a table's opt-in through).
    if READS.contains(&tool) || INTERNAL.contains(&tool) || (tool.starts_with("mcp__sessions__") && tool != TABLE_WRITE)
        || (tool == "ReadMcpResourceTool" && input["server"] == "sessions") {
        return Verdict::Pass;
    }
    if WRITES.contains(&tool) {
        // Fail closed: no own copy known (empty or relative) means nothing counts as inside it.
        let ok = copy.is_absolute() && !paths.is_empty() && paths.iter().all(|p| inside(p, copy) && !is_agent_config(p, copy));
        return if ok { Verdict::Pass } else { Verdict::Wait };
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

/// Inside `copy` after following symlinks: canonicalize the deepest part that exists, keep the rest.
fn inside(p: &Path, copy: &Path) -> bool {
    let real_copy = copy.canonicalize().unwrap_or_else(|_| copy.to_path_buf());
    let mut base = p.to_path_buf();
    let mut rest = Vec::new();
    while !base.exists() {
        match (base.file_name().map(|f| f.to_owned()), base.parent().map(Path::to_path_buf)) {
            (Some(f), Some(parent)) => { rest.push(f); base = parent; }
            _ => break,
        }
    }
    let mut real = base.canonicalize().unwrap_or(base);
    for f in rest.iter().rev() {
        real.push(f);
    }
    real.starts_with(&real_copy) || (!copy.exists() && p.starts_with(copy))
}

fn lower(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// Files that make the agent or git run code: .git (a worktree's .git is a file), .claude/, .mcp.json.
fn is_agent_config(p: &Path, copy: &Path) -> bool {
    p.strip_prefix(copy).unwrap_or(p).components().any(|c| {
        let s = c.as_os_str().to_string_lossy().to_lowercase();
        s == ".git" || s == ".claude" || s == ".mcp.json"
    })
}

/// Case-insensitive (default APFS ignores case).
fn is_secret(p: &Path, home: &Path, rinne_home: &Path) -> bool {
    let lp = lower(p);
    let under = |d: &Path| { let d = lower(d); lp == d || lp.starts_with(&(d + "/")) };
    if [home.join(".ssh"), home.join(".aws"), rinne_home.join("vault"), rinne_home.join(".vault-key")].iter().any(|d| under(d)) {
        return true;
    }
    // Session folders hold the CLI settings and MCP config Rinne wrote for each session.
    if under(&rinne_home.join("workspaces")) && (lp.ends_with("/mcp.json") || lp.ends_with("/settings.json")) && !lp.contains("/copy/") {
        return true;
    }
    p.components().any(|c| c.as_os_str().to_string_lossy().to_lowercase().starts_with(".env"))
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
        classify(tool, &input, Path::new("/w/copy"), Path::new("/w/copy"), Path::new("/Users/me"), Path::new("/Users/me/Rinne"))
    }

    #[test]
    fn git_and_agent_config_inside_the_copy_wait() {
        assert_eq!(c("Write", json!({"file_path": "/w/copy/.git"})), Verdict::Wait);
        assert_eq!(c("Write", json!({"file_path": "/w/copy/gd/../.git/config"})), Verdict::Wait);
        assert_eq!(c("Edit", json!({"file_path": "/w/copy/.claude/settings.json"})), Verdict::Wait);
        assert_eq!(c("Write", json!({"file_path": "/w/copy/.mcp.json"})), Verdict::Wait);
        assert_eq!(c("Write", json!({"file_path": "/w/copy/.GIT/config"})), Verdict::Wait);
    }

    #[test]
    fn empty_or_relative_copy_fails_closed() {
        assert_eq!(classify("Write", &json!({"file_path": "/tmp/x"}), Path::new(""), Path::new("/w"), Path::new("/Users/me"), Path::new("/Users/me/Rinne")), Verdict::Wait);
        assert_eq!(classify("Write", &json!({"file_path": "x"}), Path::new("copy"), Path::new("/w"), Path::new("/Users/me"), Path::new("/Users/me/Rinne")), Verdict::Wait);
    }

    #[test]
    fn secrets_are_case_insensitive_and_follow_rinne_home() {
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/.SSH/id_ed25519"})), Verdict::Deny(_)));
        assert!(matches!(c("Glob", json!({"pattern": "/Users/me/.ssh/*"})), Verdict::Deny(_)));
        assert!(matches!(classify("Read", &json!({"file_path": "/data/rh/vault/x/labels.enc"}), Path::new("/w/copy"), Path::new("/w/copy"), Path::new("/Users/me"), Path::new("/data/rh")), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/Rinne/workspaces/l/sessions/a/mcp.json"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/Rinne/workspaces/l/sessions/a/settings.json"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/Rinne/.vault-key"})), Verdict::Deny(_)));
    }

    #[test]
    fn symlink_inside_copy_pointing_out_waits() {
        let t = tempfile::tempdir().unwrap();
        let copy = t.path().join("copy");
        std::fs::create_dir_all(&copy).unwrap();
        std::os::unix::fs::symlink(t.path(), copy.join("link")).unwrap();
        let v = classify("Write", &json!({"file_path": copy.join("link/out.txt").to_str().unwrap()}), &copy, &copy, Path::new("/Users/me"), Path::new("/Users/me/Rinne"));
        assert_eq!(v, Verdict::Wait);
        let v = classify("Write", &json!({"file_path": copy.join("new/dir/a.txt").to_str().unwrap()}), &copy, &copy, Path::new("/Users/me"), Path::new("/Users/me/Rinne"));
        assert_eq!(v, Verdict::Pass, "a not-yet-existing path inside the copy still passes");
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
        assert_eq!(c("mcp__sessions__table_read", json!({"table": "x"})), Verdict::Pass);
        assert_eq!(c("mcp__sessions__table_write", json!({"table": "x"})), Verdict::Wait);
        assert_eq!(c("ReadMcpResourceTool", json!({"server": "sessions", "uri": "dog"})), Verdict::Pass);
        assert_eq!(c("ReadMcpResourceTool", json!({"server": "claude.ai Figma", "uri": "x"})), Verdict::Wait);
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
