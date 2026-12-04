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
        r#"{"jsonrpc":"2.0","id":6,"method":"resources/list"}"#,
        r#"{"jsonrpc":"2.0","id":7,"method":"resources/read","params":{"uri":"two"}}"#,
    ];
    let out = run(&home, &ws.slug, "one", &["mcp"], &(reqs.join("\n") + "\n"));
    let lines: Vec<serde_json::Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines.len(), 7, "no reply to the notification: {out}");
    assert_eq!(lines[0]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(lines[1]["result"]["tools"].as_array().unwrap().len(), 5);
    assert!(lines[2]["result"]["content"][0]["text"].as_str().unwrap().contains("Fix the docs"));
    assert!(lines[3]["result"]["content"][0]["text"].as_str().unwrap().contains("two"));
    assert_eq!(lines[4]["result"]["isError"], true);
    // Other sessions are resources, so Claude Code's @ menu suggests them.
    assert_eq!(lines[0]["result"]["capabilities"]["resources"]["listChanged"], true);
    assert_eq!(lines[5]["result"]["resources"], serde_json::json!([{"uri": "two", "name": "two", "description": "Fix the docs", "mimeType": "text/plain"}]));
    assert!(lines[6]["result"]["contents"][0]["text"].as_str().unwrap().contains("Fix the docs"), "{out}");

    assert!(run(&home, &ws.slug, "two", &["news"], "{}").contains("hands off a.txt"));
    assert!(run(&home, &ws.slug, "two", &["brief"], "{}").contains("Fix the upload"));
    std::fs::write(home.join("settings.json"), r#"{"agent_workflows": ["issue-triage"]}"#).unwrap();
    std::fs::create_dir_all(home.join("workflows/issue-triage")).unwrap();
    std::fs::write(home.join("workflows/issue-triage/workflow.md"), "# Issue triage\n").unwrap();
    let brief = run(&home, &ws.slug, "two", &["brief"], "{}");
    assert!(brief.contains("issue-triage") && brief.contains("workflow.md"), "{brief}");
}

#[test]
fn a_bot_reads_and_changes_its_tables_through_the_tools() {
    use rinne_core::tables;
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    rinne_core::bots::save(&home, &rinne_core::bots::Bot { name: "B".into(), repo: "/r".into(), job: "j".into(), ..Default::default() }, None, true).unwrap();
    let mut own = tables::contacts().remove(0);
    tables::create(&home, "b", &mut own).unwrap();
    let mut shared = tables::Table::new("Shared notes", vec![tables::Column { name: "Text".into(), kind: "text".into(), ..Default::default() }]);
    tables::create(&home, "", &mut shared).unwrap();
    let call = |name: &str, args: serde_json::Value| serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}).to_string();
    let reqs = [
        call("table_list", serde_json::json!({})),
        call("table_write", serde_json::json!({"table": own.id, "add": [{"Name": "Ada", "Status": "talking"}]})),
        call("table_write", serde_json::json!({"table": own.id, "add": [{"Status": "Nope"}]})),
        call("table_read", serde_json::json!({"table": own.id, "query": "ada"})),
        call("table_read", serde_json::json!({"table": "../../settings"})),
    ];
    let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-sessions")).arg("mcp").env("RINNE_HOME", &home).env("RINNE_WORKSPACE", &ws.slug).env("RINNE_SESSION", "bot-b").env("RINNE_BOT", "b")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    c.stdin.take().unwrap().write_all((reqs.join("\n") + "\n").as_bytes()).unwrap();
    let out = String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap();
    let r: Vec<serde_json::Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    let text = |i: usize| r[i]["result"]["content"][0]["text"].as_str().unwrap().to_owned();
    assert!(text(0).contains("\"yours\"") && text(0).contains("Shared notes") && text(0).contains("Talking"), "{}", text(0));
    assert!(text(1).contains("1 added"), "{}", text(1));
    assert_eq!(r[2]["result"]["isError"], true, "a wrong choice is refused");
    assert!(text(3).contains("Ada") && text(3).contains("_row"), "{}", text(3));
    assert_eq!(r[4]["result"]["isError"], true);
    assert_eq!(tables::read(&home, "b", &own.id).unwrap().rows.len(), 1);
}

#[test]
fn mentioning_a_session_forwards_the_prompt() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("doogle", "").unwrap();
    ws.new_session("try", "").unwrap();

    let out = run(&home, &ws.slug, "doogle", &["news"], r#"{"prompt":"@try how many branches from main?"}"#);
    assert!(out.contains("forwarded") && out.contains("try"), "{out}");
    assert!(ws.wake_needed("try").is_some(), "the app wakes try");

    let news = run(&home, &ws.slug, "try", &["news"], r#"{"prompt":"New message."}"#);
    assert!(news.contains("how many branches") && news.contains("message_session") && news.contains("doogle"), "{news}");
    assert!(ws.wake_needed("try").is_none());

    // As Claude Code's @ menu writes it.
    let out = run(&home, &ws.slug, "doogle", &["news"], r#"{"prompt":"what is @sessions:try doing?"}"#);
    assert!(out.contains("forwarded") && out.contains("try"), "{out}");
    run(&home, &ws.slug, "try", &["news"], r#"{"prompt":"ok"}"#);

    // An email address or an unknown name is not a mention.
    let out = run(&home, &ws.slug, "doogle", &["news"], r#"{"prompt":"mail a@try.com and @ghost"}"#);
    assert!(!out.contains("forwarded"), "{out}");
    assert!(ws.wake_needed("try").is_none());
}

#[test]
fn a_new_session_tells_claude_code_to_list_resources_again() {
    use std::io::BufRead;
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("one", "").unwrap();
    let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-sessions")).arg("mcp").env("RINNE_HOME", &home).env("RINNE_WORKSPACE", &ws.slug).env("RINNE_SESSION", "one")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    // Its first reply means it has seen the sessions as they are; only then add one.
    c.stdin.as_mut().unwrap().write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"resources/list\"}\n").unwrap();
    let mut out = std::io::BufReader::new(c.stdout.take().unwrap()).lines();
    assert!(out.next().unwrap().unwrap().contains("\"resources\":[]"));
    ws.new_session("two", "").unwrap();
    let line = out.next().unwrap().unwrap();
    let _ = c.kill();
    assert!(line.contains("notifications/resources/list_changed"), "{line}");
}
