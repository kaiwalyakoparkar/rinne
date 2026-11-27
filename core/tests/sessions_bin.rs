//! rinne-sessions: MCP tools over stdio, plus the brief/news hook commands.
use rinne_core::workspace::Workspace;
use std::io::Write;
use std::process::{Command, Stdio};

fn repo(root: &std::path::Path) -> std::path::PathBuf {
    let r = root.join("lantern");
    std::fs::create_dir_all(&r).unwrap();
    for a in [&["init", "-q", "-b", "main"][..], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "s"]] {
        assert!(Command::new("git").arg("-C").arg(&r).args(a).status().unwrap().success());
    }
    r
}

fn run(home: &std::path::Path, ws: &str, me: &str, args: &[&str], stdin: &str) -> String {
    let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-sessions"))
        .args(args).env("RINNE_HOME", home).env("RINNE_WORKSPACE", ws).env("RINNE_SESSION", me)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    c.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
    String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap()
}

#[test]
fn mcp_lists_and_messages_and_hooks_print() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("one", "Fix the upload").unwrap();
    ws.new_session("two", "Fix the docs").unwrap();

    let reqs = [
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}"#,
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_sessions","arguments":{}}}"#,
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"message_session","arguments":{"to":"two","text":"hands off a.txt"}}}"#,
        r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"message_session","arguments":{"to":"ghost","text":"x"}}}"#,
    ];
    let out = run(&home, &ws.slug, "one", &["mcp"], &(reqs.join("\n") + "\n"));
    let lines: Vec<serde_json::Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines.len(), 5, "no reply to the notification: {out}");
    assert_eq!(lines[0]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(lines[1]["result"]["tools"].as_array().unwrap().len(), 2);
    assert!(lines[2]["result"]["content"][0]["text"].as_str().unwrap().contains("Fix the docs"));
    assert!(lines[3]["result"]["content"][0]["text"].as_str().unwrap().contains("two"));
    assert_eq!(lines[4]["result"]["isError"], true);

    assert!(run(&home, &ws.slug, "two", &["news"], "{}").contains("hands off a.txt"));
    assert!(run(&home, &ws.slug, "two", &["brief"], "{}").contains("Fix the upload"));
    std::fs::write(home.join("settings.json"), r#"{"agent_workflows": ["issue-triage"]}"#).unwrap();
    std::fs::create_dir_all(home.join("workflows/issue-triage")).unwrap();
    std::fs::write(home.join("workflows/issue-triage/workflow.md"), "# Issue triage\n").unwrap();
    let brief = run(&home, &ws.slug, "two", &["brief"], "{}");
    assert!(brief.contains("issue-triage") && brief.contains("workflow.md"), "{brief}");
}

/// A fake hc that records what it was asked to do.
fn fake_hc(dir: &std::path::Path) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join("hc");
    std::fs::write(&p, format!("#!/bin/sh\necho \"$HC_SESSION $*\" >> {}\n", dir.join("hc.log").display())).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p
}

fn run_hc(home: &std::path::Path, hc: &std::path::Path, ws: &str, me: &str, args: &[&str], stdin: &str) -> String {
    let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-sessions"))
        .args(args).env("RINNE_HOME", home).env("RINNE_WORKSPACE", ws).env("RINNE_SESSION", me)
        .env("RINNE_HC_BIN", hc).env("RINNE_HC_SESSION", "rinne-x")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    c.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
    String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap()
}

#[test]
fn mentioning_a_session_forwards_the_prompt_and_wakes_it() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("doogle", "").unwrap();
    ws.new_session("try", "").unwrap();
    let hc = fake_hc(t.path());

    let out = run_hc(&home, &hc, &ws.slug, "doogle", &["news"], r#"{"prompt":"@try how many branches from main?"}"#);
    assert!(out.contains("forwarded") && out.contains("try"), "{out}");
    let log = std::fs::read_to_string(t.path().join("hc.log")).unwrap();
    assert!(log.starts_with(&format!("rinne-x send {}--try ", ws.slug)), "{log}");

    let news = run_hc(&home, &hc, &ws.slug, "try", &["news"], r#"{"prompt":"You have a new message."}"#);
    assert!(news.contains("how many branches") && news.contains("message_session") && news.contains("doogle"), "{news}");

    // An email address or an unknown name is not a mention.
    std::fs::remove_file(t.path().join("hc.log")).unwrap();
    let out = run_hc(&home, &hc, &ws.slug, "doogle", &["news"], r#"{"prompt":"mail a@try.com and @ghost"}"#);
    assert!(!out.contains("forwarded"), "{out}");
    assert!(!t.path().join("hc.log").exists());

    // A reply through message_session wakes the sender too.
    let req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"message_session","arguments":{"to":"doogle","text":"4 branches"}}}"#;
    run_hc(&home, &hc, &ws.slug, "try", &["mcp"], &(req.to_string() + "\n"));
    let log = std::fs::read_to_string(t.path().join("hc.log")).unwrap();
    assert!(log.contains(&format!("send {}--doogle ", ws.slug)), "{log}");
}
