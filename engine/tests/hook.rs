//! rinne-hook end to end: local pass, wait → gate server answer, unreachable server → deny.
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::process::{Command, Stdio};

fn hook(sock: &std::path::Path, input: serde_json::Value) -> serde_json::Value {
    let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-hook"))
        .env("RINNE_WRITE_ALSO", "/Users/me/Rinne/bots/triage-bot")
        .env("RINNE_WORKSPACE", "lantern").env("RINNE_SESSION", "s1").env("RINNE_SESSION_DIR", "/w/copy").env("RINNE_GATE_SOCK", sock).env("HOME", "/Users/me")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    c.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
    let out = c.wait_with_output().unwrap();
    assert!(out.status.success());
    serde_json::from_slice(&out.stdout).unwrap()
}

fn decision(v: &serde_json::Value) -> &str {
    v["hookSpecificOutput"]["permissionDecision"].as_str().unwrap()
}

#[test]
fn read_passes_without_server() {
    let v = hook(std::path::Path::new("/nonexistent.sock"), serde_json::json!({"tool_name": "Read", "tool_input": {"file_path": "/w/copy/a"}, "cwd": "/w/copy"}));
    assert_eq!(decision(&v), "allow");
}

#[test]
fn outside_write_without_server_is_denied() {
    let v = hook(std::path::Path::new("/nonexistent.sock"), serde_json::json!({"tool_name": "Bash", "tool_input": {"command": "git push"}, "cwd": "/w/copy"}));
    assert_eq!(decision(&v), "deny");
    assert!(v["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap().contains("Rinne"));
}

#[test]
fn outside_write_waits_for_server_answer() {
    let dir = tempfile::tempdir().unwrap();
    let sock = dir.path().join("gate.sock");
    let l = UnixListener::bind(&sock).unwrap();
    let t = std::thread::spawn(move || {
        let (s, _) = l.accept().unwrap();
        let mut line = String::new();
        BufReader::new(&s).read_line(&mut line).unwrap();
        let req: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(req["session"], "lantern--s1");
        assert_eq!(req["tool_name"], "Bash");
        (&s).write_all(b"{\"decision\":\"allow\",\"reason\":\"approved in Rinne\"}\n").unwrap();
    });
    let v = hook(&sock, serde_json::json!({"tool_name": "Bash", "tool_input": {"command": "git push"}, "cwd": "/w/copy"}));
    t.join().unwrap();
    assert_eq!(decision(&v), "allow");
}

#[test]
fn bot_memory_write_passes_without_server() {
    let v = hook(std::path::Path::new("/nonexistent.sock"), serde_json::json!({"tool_name": "Edit", "tool_input": {"file_path": "/Users/me/Rinne/bots/triage-bot/memory.md"}, "cwd": "/w/copy"}));
    assert_eq!(decision(&v), "allow");
    let v = hook(std::path::Path::new("/nonexistent.sock"), serde_json::json!({"tool_name": "Edit", "tool_input": {"file_path": "/Users/me/Rinne/bots/other/bot.md"}, "cwd": "/w/copy"}));
    assert_eq!(decision(&v), "deny");
}
