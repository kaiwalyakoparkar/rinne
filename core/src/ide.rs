//! Editor link (off by default, per project): Rinne answers Claude Code's own IDE protocol, as found in Claude Code
//! 2.1.333. Claude Code looks for `<port>.lock` in `<config>/ide/` (<config> = $CLAUDE_CONFIG_DIR, else ~/.claude),
//! JSON {pid, workspaceFolders, ideName, transport: "ws", authToken}; with CLAUDE_CODE_SSE_PORT=<port> in its
//! environment it connects by itself to ws://127.0.0.1:<port> (subprotocol "mcp", header
//! X-Claude-Code-Ide-Authorization) and speaks MCP: it calls openDiff / close_tab / closeAllDiffTabs and listens for
//! selection_changed. Here: the lock file and the parts of the protocol that need no window.

use crate::insight::write_atomic;
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const IDE_NAME: &str = "Rinne";

/// `<config>/ide`: $CLAUDE_CONFIG_DIR if set (and not empty), else ~/.claude.
pub fn lock_dir(config_dir: Option<&std::ffi::OsStr>, user_home: &Path) -> PathBuf {
    match config_dir.filter(|c| !c.is_empty()) {
        Some(c) => PathBuf::from(c).join("ide"),
        None => user_home.join(".claude").join("ide"),
    }
}

/// Write (or rewrite) our one lock file, owner-only, whole or not at all. The folder is made owner-only if missing.
pub fn write_lock(dir: &Path, port: u16, token: &str, folders: &[String]) -> Result<PathBuf> {
    if fs::symlink_metadata(dir).is_err() {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).context("Could not make the folder for the editor link")?;
    }
    let p = dir.join(format!("{port}.lock"));
    if fs::symlink_metadata(&p).is_ok_and(|m| !m.is_file()) || fs::read(&p).is_ok_and(|b| !ours(&b, None)) {
        anyhow::bail!("{} belongs to another program, so Rinne leaves it alone.", p.display());
    }
    let v = json!({"pid": std::process::id(), "workspaceFolders": folders, "ideName": IDE_NAME, "transport": "ws", "runningInWindows": false, "authToken": token});
    write_atomic(&p, &serde_json::to_vec(&v)?, 0o600)?;
    Ok(p)
}

/// A lock file Rinne wrote: ideName "Rinne", and with `pid`, that process's.
fn ours(bytes: &[u8], pid: Option<u32>) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else { return false };
    v["ideName"] == IDE_NAME && pid.is_none_or(|p| v["pid"].as_u64() == Some(p as u64))
}

/// Remove our lock file for `port`, only if it is still ours (this process's).
pub fn remove_lock(dir: &Path, port: u16) {
    let p = dir.join(format!("{port}.lock"));
    if fs::symlink_metadata(&p).is_ok_and(|m| m.is_file()) && fs::read(&p).is_ok_and(|b| ours(&b, Some(std::process::id()))) {
        let _ = fs::remove_file(p);
    }
}

fn alive(pid: u64) -> bool {
    // SAFETY: signal 0 only asks whether the process exists.
    pid > 0 && pid <= i32::MAX as u64 && (unsafe { libc::kill(pid as i32, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

/// At start: remove lock files a Rinne left behind (ideName "Rinne" and its process is gone). Nothing else is touched.
pub fn sweep(dir: &Path) -> Vec<PathBuf> {
    let mut gone = vec![];
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if !p.extension().is_some_and(|x| x == "lock") || !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let Ok(b) = fs::read(&p) else { continue };
        let Ok(v) = serde_json::from_slice::<Value>(&b) else { continue };
        if v["ideName"] == IDE_NAME && v["pid"].as_u64().is_some_and(|pid| !alive(pid)) && fs::remove_file(&p).is_ok() {
            gone.push(p);
        }
    }
    gone
}

/// The working folder of a process (macOS): which session a connected Claude Code is.
pub fn pid_cwd(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as i32;
    // SAFETY: the buffer is a zeroed proc_vnodepathinfo of the size given.
    let n = unsafe { libc::proc_pidinfo(pid as i32, libc::PROC_PIDVNODEPATHINFO, 0, &mut info as *mut _ as *mut libc::c_void, size) };
    if n != size {
        return None;
    }
    // SAFETY: vip_path is a C string of MAXPATHLEN bytes, stored as [[c_char; 32]; 32].
    let raw: &[u8] = unsafe { std::slice::from_raw_parts(info.pvi_cdir.vip_path.as_ptr() as *const u8, 1024) };
    let end = raw.iter().position(|b| *b == 0)?;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(&raw[..end])))
}

/// A fresh token for this run of Rinne: 32 random bytes, hex.
pub fn new_token() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("OS random source");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Same bytes, in time that does not depend on where they differ.
pub fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |x, (p, q)| x | (p ^ q)) == 0
}

/// The tools Rinne offers. Claude Code calls openDiff, close_tab and closeAllDiffTabs; the rest answer plainly.
fn tools() -> Value {
    let obj = |props: Value, req: &[&str]| json!({"type": "object", "properties": props, "required": req});
    let s = json!({"type": "string"});
    json!([
        {"name": "openDiff", "description": "Show a proposed change in Rinne's file panel; answers when the user accepts or rejects it.", "inputSchema": obj(json!({"old_file_path": s, "new_file_path": s, "new_file_contents": s, "tab_name": s}), &["old_file_path", "new_file_path", "new_file_contents", "tab_name"])},
        {"name": "close_tab", "description": "Close a diff shown with openDiff.", "inputSchema": obj(json!({"tab_name": s}), &["tab_name"])},
        {"name": "closeAllDiffTabs", "description": "Close every diff shown with openDiff.", "inputSchema": obj(json!({}), &[])},
        {"name": "getDiagnostics", "description": "Rinne has no language diagnostics; always empty.", "inputSchema": obj(json!({"uri": s}), &[])},
    ])
}

pub fn text(t: &str) -> Value {
    json!({"content": [{"type": "text", "text": t}]})
}

/// The answer to a message that needs no window: Some(reply) for a request, None for a notification or a tool call
/// the app handles (openDiff, close_tab, closeAllDiffTabs) — `handled` tells which.
pub fn answer(msg: &Value) -> (Option<Value>, bool) {
    let id = msg.get("id").cloned();
    let method = msg["method"].as_str().unwrap_or("");
    let reply = |result: Value| id.clone().map(|id| json!({"jsonrpc": "2.0", "id": id, "result": result}));
    match method {
        "initialize" => (reply(json!({"protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"), "capabilities": {"tools": {"listChanged": false}}, "serverInfo": {"name": "rinne", "version": env!("CARGO_PKG_VERSION")}})), true),
        "ping" => (reply(json!({})), true),
        "tools/list" => (reply(json!({"tools": tools()})), true),
        "tools/call" => match msg["params"]["name"].as_str() {
            Some("openDiff" | "close_tab" | "closeAllDiffTabs") => (None, false),
            Some("getDiagnostics") => (reply(json!({"content": [{"type": "text", "text": "[]"}]})), true),
            n => (id.map(|id| json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32602, "message": format!("Rinne has no tool {}", n.unwrap_or("?"))}})), true),
        },
        _ if id.is_none() => (None, true), // notifications: initialized, ide_connected (read by the app), …
        m => (id.map(|id| json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("Rinne does not answer {m}")}})), true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_lock_file_is_ours_alone_and_only_stale_ones_of_ours_are_swept() {
        let t = tempfile::tempdir().unwrap();
        let dir = lock_dir(Some(t.path().as_os_str()), Path::new("/nowhere"));
        assert_eq!(dir, t.path().join("ide"));
        assert_eq!(lock_dir(None, Path::new("/Users/me")), Path::new("/Users/me/.claude/ide"));
        assert_eq!(lock_dir(Some("".as_ref()), Path::new("/Users/me")), Path::new("/Users/me/.claude/ide"));
        let p = write_lock(&dir, 4000, "tok", &["/a".into()]).unwrap();
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let v: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
        assert_eq!(v, json!({"pid": std::process::id(), "workspaceFolders": ["/a"], "ideName": "Rinne", "transport": "ws", "runningInWindows": false, "authToken": "tok"}));
        write_lock(&dir, 4000, "tok", &["/a".into(), "/b".into()]).unwrap(); // rewritten when the sessions change

        // Others' files: never written over, swept or removed.
        fs::write(dir.join("5000.lock"), r#"{"pid":1,"ideName":"Visual Studio Code"}"#).unwrap();
        fs::write(dir.join("5001.lock"), r#"{"pid":999999,"ideName":"Cursor"}"#).unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();
        assert!(write_lock(&dir, 5000, "tok", &[]).is_err());
        // A Rinne that is gone, and one that is alive (this process).
        fs::write(dir.join("6000.lock"), r#"{"pid":999999,"ideName":"Rinne"}"#).unwrap();
        fs::write(dir.join("6001.lock"), format!(r#"{{"pid":{},"ideName":"Rinne"}}"#, std::process::id())).unwrap();
        std::os::unix::fs::symlink(dir.join("6000.lock"), dir.join("6002.lock")).unwrap();
        assert_eq!(sweep(&dir), [dir.join("6000.lock")]);
        for f in ["4000.lock", "5000.lock", "5001.lock", "notes.txt", "6001.lock"] {
            assert!(dir.join(f).exists(), "{f}");
        }
        remove_lock(&dir, 5000);
        assert!(dir.join("5000.lock").exists(), "not ours");
        remove_lock(&dir, 4000);
        assert!(!dir.join("4000.lock").exists());
    }

    #[test]
    fn plain_requests_are_answered_and_window_ones_left_to_the_app() {
        let (r, done) = answer(&json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}));
        assert!(done && r.unwrap()["result"]["capabilities"]["tools"].is_object());
        let r = answer(&json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})).0.unwrap();
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["openDiff", "close_tab", "closeAllDiffTabs", "getDiagnostics"]);
        assert_eq!(answer(&json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "openDiff"}})), (None, false));
        assert!(answer(&json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "runCommand"}})).0.unwrap()["error"].is_object());
        assert_eq!(answer(&json!({"jsonrpc": "2.0", "method": "ide_connected", "params": {"pid": 1}})), (None, true));
        assert!(same_token("abc", "abc") && !same_token("abc", "abd") && !same_token("abc", "ab"));
        assert_eq!(pid_cwd(std::process::id()), Some(std::env::current_dir().unwrap()));
        assert_eq!(pid_cwd(999_999), None);
    }
}
