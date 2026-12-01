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

/// A Rinne home with project `lantern`; the hook runs as one of its sessions. No server: what would wait is denied.
struct Notes { _t: tempfile::TempDir, root: std::path::PathBuf, home: std::path::PathBuf, project: std::path::PathBuf }

impl Notes {
    fn new() -> Notes {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().canonicalize().unwrap();
        let home = root.join("Rinne");
        let project = home.join("workspaces/lantern/project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(home.join("workspaces/other/project")).unwrap();
        let n = Notes { _t: t, root, home, project };
        n.switch(Some(true));
        n
    }
    fn switch(&self, on: Option<bool>) {
        let text = match on { Some(b) => format!("{{\"label\":\"x\",\"free_notes\":{b}}}"), None => "{\"label\":\"x\"}".into() };
        std::fs::write(self.home.join("workspaces/lantern/project.json"), text).unwrap();
    }
    fn env(&self, tool: &str, path: &str, also: Option<&std::path::Path>) -> String {
        let mut c = Command::new(env!("CARGO_BIN_EXE_rinne-hook"));
        c.env_remove("RINNE_WRITE_ALSO");
        if let Some(a) = also { c.env("RINNE_WRITE_ALSO", a); }
        let mut c = c.env("RINNE_HOME", &self.home).env("RINNE_WORKSPACE", "lantern").env("RINNE_SESSION", "s1").env("RINNE_SESSION_DIR", self.root.join("copy"))
            .env("RINNE_GATE_SOCK", "/nonexistent.sock").env("HOME", &self.root).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let input = serde_json::json!({"tool_name": tool, "tool_input": {"file_path": path, "command": format!("echo x > {path}")}, "cwd": self.project});
        c.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
        let out = c.wait_with_output().unwrap();
        decision(&serde_json::from_slice(&out.stdout).unwrap()).to_owned()
    }
    fn at(&self, tool: &str, path: &str) -> String {
        self.env(tool, path, Some(&self.project))
    }
    fn p(&self, name: &str) -> String {
        self.project.join(name).to_string_lossy().into_owned()
    }
}

const FOUR: [&str; 4] = ["plan.md", "tracker.md", "todos.md", "memory.md"];

#[test]
fn project_notes_ask_unless_the_switch_is_on() {
    let n = Notes::new();
    for f in FOUR {
        for tool in ["Write", "Edit", "MultiEdit"] {
            assert_eq!(n.at(tool, &n.p(f)), "allow", "{tool} {f}");
        }
        assert_eq!(n.env("Write", &n.p(f), None), "deny", "started while it was off: {f}");
    }
    for off in [Some(false), None] {
        n.switch(off);
        for f in FOUR {
            assert_eq!(n.at("Edit", &n.p(f)), "deny", "{f} with the switch {off:?}, also for a session started while it was on");
        }
    }
    for broken in ["", "{", "[]", "{\"free_notes\":\"true\"}", "{\"free_notes\":1}"] {
        std::fs::write(n.home.join("workspaces/lantern/project.json"), broken).unwrap();
        assert_eq!(n.at("Edit", &n.p("plan.md")), "deny", "{broken}");
    }
}

#[test]
fn project_notes_switch_covers_only_those_four_files() {
    let n = Notes::new();
    std::fs::create_dir_all(n.project.join("added-files")).unwrap();
    let home = |s: &str| n.home.join(s).to_string_lossy().into_owned();
    for p in [n.p("brief.md"), n.p("plan.txt"), n.p("PLAN.md"), n.p("plan.md "), n.p(""), n.p("added-files/plan.md"), n.p("added-files/memory.md"), n.p("new/plan.md"),
        home("workspaces/lantern/project.json"), home("workspaces/lantern/registry.json"), home("workspaces/lantern/plan.md"), home("workspaces/lantern/memory.md"), home("workspaces/other/project/plan.md"), home("bots/x/memory.md"),
        n.p("../plan.md"), n.p("../project.json"), n.p("../project/plan.md"), n.p("added-files/../plan.md"), "plan.md".into(), "./plan.md".into(), "~/Rinne/workspaces/lantern/project/plan.md".into()] {
        assert_eq!(n.at("Write", &p), "deny", "{p}");
    }
    for tool in ["Bash", "NotebookEdit", "WebFetch", "mcp__x__write"] {
        assert_eq!(n.at(tool, &n.p("plan.md")), "deny", "{tool}");
    }
    // The folder a session is given must be this project's own.
    for other in [n.home.join("workspaces/other/project"), n.home.clone(), n.root.clone(), n.home.join("workspaces/lantern")] {
        assert_eq!(n.env("Write", &n.p("plan.md"), Some(&other)), "deny", "{}", other.display());
        assert_eq!(n.env("Write", &other.join("plan.md").to_string_lossy(), Some(&other)), "deny", "{}", other.display());
    }
}

#[test]
fn project_notes_are_never_written_through_a_link() {
    use std::os::unix::fs::symlink;
    let n = Notes::new();
    let secret = n.root.join("secret.md");
    std::fs::write(&secret, "x").unwrap();
    symlink(&secret, n.project.join("plan.md")).unwrap();
    symlink(n.root.join("not-there.md"), n.project.join("todos.md")).unwrap();
    std::fs::hard_link(&secret, n.project.join("memory.md")).unwrap();
    std::fs::create_dir(n.project.join("tracker.md")).unwrap();
    for f in FOUR {
        assert_eq!(n.at("Write", &n.p(f)), "deny", "{f}");
    }
    let n = Notes::new();
    std::fs::rename(&n.project, n.root.join("moved")).unwrap();
    symlink(n.root.join("moved"), &n.project).unwrap();
    assert_eq!(n.at("Write", &n.p("plan.md")), "deny", "the folder is a link");
    assert_eq!(n.at("Write", &n.root.join("moved/plan.md").to_string_lossy()), "deny");
}
