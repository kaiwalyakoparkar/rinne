//! In-app self-test of the built app (RINNE_SELFTEST=1 only): the webview drives its own UI against the real
//! backend, hc and Claude Code, then writes a report to <RINNE_HOME>/selftest.json and quits.

use crate::loops::home;
use std::io::Write;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

pub(crate) fn enabled() -> bool {
    std::env::var("RINNE_SELFTEST").as_deref() == Ok("1")
}

#[tauri::command]
pub fn selftest_enabled() -> bool {
    enabled()
}

/// RINNE_SELFTEST_ONLY: a pattern; only the steps whose name matches it run.
#[tauri::command]
pub fn selftest_only() -> Option<String> {
    enabled().then(|| std::env::var("RINNE_SELFTEST_ONLY").ok()).flatten()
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
pub async fn selftest_report(app: AppHandle, report: serde_json::Value, st: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    if !enabled() { return Err("self-test is off".into()); }
    std::fs::write(home().join("selftest.json"), serde_json::to_vec_pretty(&report).unwrap()).map_err(|e| e.to_string())?;
    // The test's throwaway home: stop its hc server and the sessions in it, so no daemon outlives the run.
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), st.stop_hc_if_idle(true)).await;
    app.exit(0);
    Ok(())
}

/// Save a picture of the app's own webview (rendered in the page, see selftest.ts) to <home>/shots/<name>.png.
#[tauri::command(async)]
pub fn selftest_save_png(name: String, data_url: String) -> Result<String, String> {
    if !enabled() { return Err("self-test is off".into()); }
    use base64::Engine;
    let b64 = data_url.split_once(",").map(|x| x.1).ok_or("not a data URL")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
    let dir = home().join("shots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let p = dir.join(format!("{safe}.png"));
    std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

/// The size hc has for a terminal, to check that a window resize reached it.
#[tauri::command]
pub async fn selftest_term_size(term: String, st: tauri::State<'_, crate::AppState>) -> Result<(u64, u64), String> {
    let hc = st.client().await?;
    let v = hc.call("terminal.get", serde_json::json!({"terminal": term})).await.map_err(|e| format!("{e:#}"))?;
    Ok((v["cols"].as_u64().unwrap_or(0), v["rows"].as_u64().unwrap_or(0)))
}

/// A tiny labelled case set: "Say wordN" -> "WORDN", 8 cases, so a real loop round costs a handful of calls.
#[tauri::command(async)]
pub fn selftest_cases() -> Result<String, String> {
    if !enabled() { return Err("self-test is off".into()); }
    let p = home().join("selftest-cases.jsonl");
    let rows: Vec<String> = (0..8).map(|i| serde_json::json!({"id": format!("w{i}"), "created": format!("2026-01-0{}", i + 1), "input": format!("Say word{i}"), "label": format!("WORD{i}")}).to_string()).collect();
    std::fs::write(&p, rows.join("\n")).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

/// A session in the self-test repo whose program floods output, to check the window stays responsive.
#[tauri::command]
pub async fn selftest_flood_session(st: tauri::State<'_, crate::AppState>) -> Result<String, String> {
    if !enabled() { return Err("self-test is off".into()); }
    let ws = rinne_core::workspace::Workspace::open_or_create(&home(), &home().join("selftest-repo")).map_err(|e| format!("{e:#}"))?;
    let s = ws.new_session("flood", "flood output").map_err(|e| format!("{e:#}"))?;
    let term = crate::sessions::terminal_name(&ws.slug, "flood");
    let hc = st.client().await?;
    let labels = std::collections::HashMap::from([("app".to_string(), "rinne".to_string())]);
    hc.run(&term, &["/bin/sh".into(), "-c".into(), "yes RINNE-FLOOD | head -c 30000000; echo FLOOD-DONE; sleep 3600".into()], &s.copy, &labels, &std::collections::HashMap::new())
        .await.map_err(|e| format!("{e:#}"))?;
    Ok(term)
}

/// Kill -9 the hc server for this Rinne home (terminals survive it; the app must show "lost" and reconnect).
#[tauri::command]
pub fn selftest_kill_hc(st: tauri::State<'_, crate::AppState>) -> Result<u32, String> {
    if !enabled() { return Err("self-test is off".into()); }
    let o = Command::new(st.hc_bin()).args(["server", "status"]).env("HC_SESSION", crate::hc_session()).output().map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_slice(&o.stdout).map_err(|e| e.to_string())?;
    let pid = v["pid"].as_u64().ok_or("no hc server pid")? as u32;
    Command::new("kill").args(["-9", &pid.to_string()]).status().map_err(|e| e.to_string())?;
    Ok(pid)
}

/// Which window views are attached to which terminals ("<window>|<terminal>").
#[tauri::command]
pub fn selftest_views(st: tauri::State<'_, crate::AppState>) -> Vec<String> {
    if !enabled() { return vec![]; }
    st.attached_keys()
}
