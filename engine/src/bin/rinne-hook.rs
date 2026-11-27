//! Claude Code PreToolUse hook for Rinne sessions. Reads the hook input on stdin, prints the decision.
//! Env (set by Rinne when it starts the session): RINNE_WORKSPACE, RINNE_SESSION, RINNE_SESSION_DIR (own copy),
//! RINNE_GATE_SOCK, RINNE_HOME, RINNE_WRITE_ALSO (bots).

use rinne_engine::gate::{classify, hook_output, Reply, Request, Verdict};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;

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
    if extra.is_empty() || !["Write", "Edit", "MultiEdit"].contains(&tool) {
        return false;
    }
    let p = input["file_path"].as_str().map(|p| rinne_engine::gate::resolve(&PathBuf::from(cwd), p));
    p.is_some_and(|p| p.starts_with(extra) && p.file_name().is_some_and(|f| f == "memory.md"))
}

/// Blocks until the user decides in Rinne. No timeout: the hook's own timeout in settings.json bounds it.
fn ask(sock: &PathBuf, req: &Request) -> std::io::Result<Reply> {
    let mut s = UnixStream::connect(sock)?;
    s.write_all(format!("{}\n", serde_json::to_string(req)?).as_bytes())?;
    let mut line = String::new();
    BufReader::new(&s).read_line(&mut line)?;
    serde_json::from_str(&line).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}
