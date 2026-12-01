//! Claude Code PreToolUse hook for Rinne sessions. Reads the hook input on stdin, prints the decision.
//! Env (set by Rinne when it starts the session): RINNE_WORKSPACE, RINNE_SESSION, RINNE_SESSION_DIR (own copy),
//! RINNE_GATE_SOCK, RINNE_HOME, RINNE_WRITE_ALSO (bots: their own folder; sessions: the project's notes, only when the
//! project lets them).

use rinne_engine::gate::{classify, hook_output, Reply, Request, Verdict};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Component, Path, PathBuf};

fn main() {
    let mut raw = String::new();
    let _ = std::io::stdin().read_to_string(&mut raw);
    let input: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let reply = decide(&input);
    println!("{}", hook_output(&reply));
}

fn decide(input: &Value) -> Reply {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let tool = input["tool_name"].as_str().unwrap_or_default().to_owned();
    let tool_input = input["tool_input"].clone();
    let cwd = input["cwd"].as_str().map(str::to_owned).unwrap_or_else(|| env("RINNE_SESSION_DIR"));
    let copy = PathBuf::from(env("RINNE_SESSION_DIR"));
    let home = PathBuf::from(env("HOME"));
    let rinne_home = std::env::var_os("RINNE_HOME").map(PathBuf::from).unwrap_or_else(|| home.join("Rinne"));
    match classify(&tool, &tool_input, &copy, &PathBuf::from(&cwd), &home, &rinne_home) {
        Verdict::Pass => Reply { decision: "allow".into(), reason: "Inside this session's own copy, or read-only.".into() },
        Verdict::Deny(why) => Reply { decision: "deny".into(), reason: why },
        // A bot may keep notes in its own folder (memory.md) without asking.
        Verdict::Wait if is_extra_write(&tool, &tool_input, &cwd, &env("RINNE_WRITE_ALSO")) => {
            Reply { decision: "allow".into(), reason: "The bot's own notes folder.".into() }
        }
        // Project settings: "Let sessions update plan, tracker, todos and memory without asking". Off by default.
        Verdict::Wait if is_free_note(&tool, &tool_input, &env("RINNE_WRITE_ALSO"), &rinne_home, &env("RINNE_WORKSPACE")) => {
            Reply { decision: "allow".into(), reason: "Project notes: you let this project's sessions update them without asking.".into() }
        }
        Verdict::Wait => {
            // Unique across repos: two workspaces may both have a session named fix-bug.
            let session = match env("RINNE_WORKSPACE") { w if w.is_empty() => env("RINNE_SESSION"), w => format!("{w}--{}", env("RINNE_SESSION")) };
            let req = Request { session, tool_name: tool, tool_input, cwd };
            ask(&PathBuf::from(env("RINNE_GATE_SOCK")), &req).unwrap_or_else(|_| Reply {
                decision: "deny".into(),
                reason: "Rinne is closed, so this call could not be approved. Open Rinne and try again; reads and edits in your own copy still work.".into(),
            })
        }
    }
}

fn is_extra_write(tool: &str, input: &Value, cwd: &str, extra: &str) -> bool {
    // A project's notes folder has its own, narrower rule (is_free_note).
    if extra.is_empty() || is_project_notes(Path::new(extra)) || !["Write", "Edit", "MultiEdit"].contains(&tool) {
        return false;
    }
    let p = input["file_path"].as_str().map(|p| rinne_engine::gate::resolve(&PathBuf::from(cwd), p));
    p.is_some_and(|p| p.starts_with(extra) && p.file_name().is_some_and(|f| f == "memory.md"))
}

/// <Rinne>/workspaces/<slug>/project, as opposed to a bot's own folder.
fn is_project_notes(extra: &Path) -> bool {
    extra.ends_with("project") && extra.parent().and_then(Path::parent).is_some_and(|p| p.ends_with("workspaces"))
}

/// Exactly these files, directly in this project's own notes folder, through no link. brief.md is not one of them:
/// it is told to every session, so it stays the user's. `extra` was set when the session started; the project's
/// switch must still be on now.
const FREE_NOTES: [&str; 4] = ["plan.md", "tracker.md", "todos.md", "memory.md"];

fn is_free_note(tool: &str, input: &Value, extra: &str, rinne_home: &Path, slug: &str) -> bool {
    if extra.is_empty() || slug.is_empty() || slug.contains('/') || slug.starts_with('.') || !["Write", "Edit", "MultiEdit"].contains(&tool) {
        return false;
    }
    let Some(raw) = input["file_path"].as_str().map(Path::new) else { return false };
    // A `..` after a link means another place to macOS than to us, so none at all; and only a full path.
    if !raw.is_absolute() || raw.components().any(|c| c == Component::ParentDir) {
        return false;
    }
    let Ok(ws) = rinne_home.join("workspaces").join(slug).canonicalize() else { return false };
    let folder = ws.join("project");
    let same = |p: &Path| p.canonicalize().is_ok_and(|r| r == folder);
    let plain_name = raw.file_name().and_then(|f| f.to_str()).is_some_and(|f| FREE_NOTES.contains(&f));
    if !plain_name || !same(&folder) || !same(Path::new(extra)) || !raw.parent().is_some_and(same) {
        return false;
    }
    // Not there yet, or a plain file with no other name elsewhere.
    let file_ok = match std::fs::symlink_metadata(raw) {
        Ok(m) => m.is_file() && std::os::unix::fs::MetadataExt::nlink(&m) == 1,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    };
    let on = std::fs::read(ws.join("project.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).is_some_and(|v| v["free_notes"] == true);
    file_ok && on
}

/// Blocks until the user decides in Rinne. No timeout: the hook's own timeout in settings.json bounds it.
fn ask(sock: &PathBuf, req: &Request) -> std::io::Result<Reply> {
    let mut s = UnixStream::connect(sock)?;
    s.write_all(format!("{}\n", serde_json::to_string(req)?).as_bytes())?;
    let mut line = String::new();
    BufReader::new(&s).read_line(&mut line)?;
    serde_json::from_str(&line).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}
