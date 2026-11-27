//! In-app self-test of the built app (RINNE_SELFTEST=1 only): the webview drives its own UI against the real
//! backend, hc and Claude Code, then writes a report to <RINNE_HOME>/selftest.json and quits.

use crate::loops::home;
use std::io::Write;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

fn enabled() -> bool {
    std::env::var("RINNE_SELFTEST").as_deref() == Ok("1")
}

#[tauri::command]
pub fn selftest_enabled() -> bool {
    enabled()
}

/// A throwaway git repo for the test, under RINNE_HOME.
#[tauri::command(async)]
pub fn selftest_repo() -> Result<String, String> {
    if !enabled() { return Err("self-test is off".into()); }
    let r = home().join("selftest-repo");
    if !r.join(".git").exists() {
        std::fs::create_dir_all(&r).map_err(|e| e.to_string())?;
        std::fs::write(r.join("README.md"), "# selftest\n").map_err(|e| e.to_string())?;
        for a in [&["init", "-q", "-b", "main"][..], &["add", "-A"], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start"]] {
            Command::new("git").arg("-C").arg(&r).args(a).status().map_err(|e| e.to_string())?;
        }
    }
    Ok(r.to_string_lossy().into_owned())
}

/// Run the bundled rinne-hook as Claude Code would for an outside write, so a real gate request reaches the Inbox.
/// The hook's answer is written to <home>/hook-answer.json when the user (the self-test UI) decides.
#[tauri::command]
pub fn selftest_hook(app: AppHandle) -> Result<(), String> {
    if !enabled() { return Err("self-test is off".into()); }
    let hook = app.path().resource_dir().map_err(|e| e.to_string())?.join("bin/rinne-hook");
    let out = home().join("hook-answer.json");
    let sock = home().join("gate.sock");
    std::thread::spawn(move || {
        let mut c = Command::new(hook)
            .env("RINNE_WORKSPACE", "selftest").env("RINNE_SESSION", "probe").env("RINNE_SESSION_DIR", "/tmp/selftest-copy")
            .env("RINNE_GATE_SOCK", sock).env("RINNE_HOME", home())
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().expect("hook");
        c.stdin.take().unwrap().write_all(br#"{"tool_name":"Bash","tool_input":{"command":"git push origin rinne/probe"},"cwd":"/tmp/selftest-copy"}"#).unwrap();
        let o = c.wait_with_output().unwrap();
        let _ = std::fs::write(out, o.stdout);
    });
    Ok(())
}

#[tauri::command]
pub fn selftest_read_hook_answer() -> Option<String> {
    std::fs::read_to_string(home().join("hook-answer.json")).ok()
}

#[tauri::command]
pub fn selftest_report(app: AppHandle, report: serde_json::Value) -> Result<(), String> {
    if !enabled() { return Err("self-test is off".into()); }
    std::fs::write(home().join("selftest.json"), serde_json::to_vec_pretty(&report).unwrap()).map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}
