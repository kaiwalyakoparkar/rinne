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
    let raw = |p: &str| cwd.join(tilde(home, p));
    let mut raws: Vec<PathBuf> = ["file_path", "path", "notebook_path"].iter().filter_map(|k| input[*k].as_str()).map(raw).collect();
    // Glob's pattern and Grep's glob name a place too, up to their first wildcard.
    let search = match tool { "Glob" => input["pattern"].as_str(), "Grep" => input["glob"].as_str(), _ => None };
    if let Some(g) = search {
        let base = input["path"].as_str().map(raw).unwrap_or_else(|| cwd.to_path_buf());
        raws.push(base.join(literal(&tilde(home, g))));
    }
    // Checked as written and with links followed: a repo can carry a link like docs/k -> ~/.ssh/id_ed25519.
    let (real_home, real_rinne) = (canon(home), canon(rinne_home));
    if let Some(p) = raws.iter().find(|r| is_secret(&fold(r), home, rinne_home) || real(r).is_some_and(|r| is_secret(&r, &real_home, &real_rinne))) {
        return Verdict::Deny(format!("{} is a secret path; Rinne never lets an agent touch it.", fold(p).display()));
    }
    // A broken link: where it leads can't be checked, and a write through it would land there.
    if raws.iter().any(|r| real(r).is_none()) {
        return Verdict::Wait;
    }
    // Grep reads every file under where it starts: asked when that holds a secret (a search of the whole home).
    if tool == "Grep" {
        let root = raws.last().cloned().unwrap_or_else(|| cwd.to_path_buf());
        let holds = |root: &Path, home: &Path, rinne: &Path| {
            let r = lower(root) + "/";
            secret_places(home, rinne).iter().any(|s| lower(s).starts_with(&r))
        };
        if holds(&fold(&root), home, rinne_home) || real(&root).is_some_and(|r| holds(&r, &real_home, &real_rinne)) {
            return Verdict::Wait;
        }
    }
    // Rinne's own tools pass, except a change to a table: a write like any other (rinne-hook lets a table's opt-in through).
    if READS.contains(&tool) || INTERNAL.contains(&tool) || (tool.starts_with("mcp__sessions__") && tool != TABLE_WRITE) {
        return Verdict::Pass;
    }
    if WRITES.contains(&tool) {
        // Fail closed: no own copy known (empty or relative) means nothing counts as inside it.
        let real_copy = canon(copy);
        let ok = copy.is_absolute() && !raws.is_empty() && raws.iter().all(|r| {
            let (lex, Some(re)) = (fold(r), real(r)) else { return false };
            (re.starts_with(&real_copy) || (!copy.exists() && lex.starts_with(copy))) && !is_agent_config(&lex, copy) && !is_agent_config(&re, &real_copy)
        });
        return if ok { Verdict::Pass } else { Verdict::Wait };
    }
    if tool == "Bash" && input["command"].as_str().is_some_and(|c| SHELL_ALLOW.contains(&c.trim())) {
        return Verdict::Pass;
    }
    Verdict::Wait
}

/// Absolute, with `.` and `..` folded (no filesystem access, so a missing file still resolves).
pub fn resolve(cwd: &Path, p: &str) -> PathBuf {
    fold(&cwd.join(p))
}

fn fold(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => { out.pop(); }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

/// `~` and `~/x` as the shell means them; Claude Code expands them too.
fn tilde(home: &Path, p: &str) -> PathBuf {
    match p.strip_prefix('~') {
        Some("") => home.to_path_buf(),
        Some(rest) if rest.starts_with('/') => home.join(&rest[1..]),
        _ => PathBuf::from(p),
    }
}

/// A glob's folders before its first wildcard: `/Users/me/.ss*/x` → `/Users/me`, `**/*.rs` → ``.
fn literal(g: &Path) -> PathBuf {
    g.components().take_while(|c| !c.as_os_str().to_string_lossy().contains(['*', '?', '[', '{'])).collect()
}

fn canon(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

/// `p` with links followed: the deepest part that exists, canonicalized, then the rest. None when a broken link is on
/// the way, since where it leads can't be known.
fn real(p: &Path) -> Option<PathBuf> {
    let mut base = p.to_path_buf();
    let mut rest = Vec::new();
    while !base.exists() {
        if base.symlink_metadata().is_ok() {
            return None;
        }
        match (base.file_name().map(|f| f.to_owned()), base.parent().map(Path::to_path_buf)) {
            (Some(f), Some(parent)) => { rest.push(f); base = parent; }
            _ => break,
        }
    }
    let mut out = canon(&base);
    for f in rest.iter().rev() {
        out.push(f);
    }
    Some(fold(&out))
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

/// Keys, tokens and sign-ins an agent never needs: the user's, and Rinne's own (vault, its key, the saved login
/// environment in cache/, webhook tokens in schedules/).
fn secret_places(home: &Path, rinne_home: &Path) -> Vec<PathBuf> {
    let mine = [".ssh", ".aws", ".gnupg", ".config/gh", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".docker/config.json", ".kube",
        ".cargo/credentials", ".cargo/credentials.toml", ".claude.json", ".claude/.credentials.json", ".claude/ide", ".zsh_history", ".bash_history", "Library/Keychains"];
    mine.iter().map(|d| home.join(d)).chain(["vault", ".vault-key", "cache", "schedules"].iter().map(|d| rinne_home.join(d))).collect()
}

/// Case-insensitive (default APFS ignores case).
fn is_secret(p: &Path, home: &Path, rinne_home: &Path) -> bool {
    let lp = lower(p);
    let under = |d: &Path| { let d = lower(d); lp == d || lp.starts_with(&(d + "/")) };
    if secret_places(home, rinne_home).iter().any(|d| under(d)) {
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
    fn links_are_followed_before_any_check() {
        let t = tempfile::tempdir().unwrap();
        let (home, copy) = (t.path().join("home"), t.path().join("home/Rinne/workspaces/w/sessions/s/copy"));
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        std::fs::create_dir_all(copy.join(".claude")).unwrap();
        std::fs::write(home.join(".ssh/id_ed25519"), "k").unwrap();
        std::fs::write(home.join("Rinne/.vault-key"), "k").unwrap();
        let link = |name: &str, to: &Path| std::os::unix::fs::symlink(to, copy.join(name)).unwrap();
        link("k", &home.join(".ssh/id_ed25519"));
        link("vk", Path::new("../../../../../.vault-key"));
        link("dangling", &home.join("Library/LaunchAgents/evil.plist"));
        link("s", Path::new(".claude/settings.local.json"));
        let v = |tool: &str, input: Value| classify(tool, &input, &copy, &copy, &home, &home.join("Rinne"));
        assert!(matches!(v("Read", json!({"file_path": "k"})), Verdict::Deny(_)), "a committed link to a key");
        assert!(matches!(v("Read", json!({"file_path": "vk"})), Verdict::Deny(_)), "a relative link to the vault key");
        assert_eq!(v("Write", json!({"file_path": "dangling"})), Verdict::Wait, "a broken link may lead anywhere");
        assert_eq!(v("Write", json!({"file_path": "s"})), Verdict::Wait, "a link to the agent's own config");
        assert_eq!(v("Write", json!({"file_path": "src/new.rs"})), Verdict::Pass);
    }

    #[test]
    fn tilde_globs_and_searches_cannot_reach_secrets() {
        assert!(matches!(c("Read", json!({"file_path": "~/.ssh/id_ed25519"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "~/.config/gh/hosts.yml"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/Rinne/cache/login-env.sh"})), Verdict::Deny(_)));
        assert!(matches!(c("Read", json!({"file_path": "/Users/me/Rinne/schedules/schedules.json"})), Verdict::Deny(_)));
        assert!(matches!(c("Grep", json!({"pattern": "x", "path": "~/Rinne", "glob": ".vault-key"})), Verdict::Deny(_)));
        assert!(matches!(c("Glob", json!({"pattern": "/Users/me/.ssh/*"})), Verdict::Deny(_)));
        assert!(matches!(c("Glob", json!({"path": "/Users/me", "pattern": ".aws/*"})), Verdict::Deny(_)));
        assert_eq!(c("Grep", json!({"pattern": "BEGIN", "path": "/Users/me"})), Verdict::Wait, "a search of the whole home");
        assert_eq!(c("Grep", json!({"pattern": "x", "glob": "**/*.rs"})), Verdict::Pass);
        assert_eq!(c("Write", json!({"file_path": "~/x"})), Verdict::Wait);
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
