//! Tauri backend: session commands over herdr-core. The webview reaches nothing else.

use rinne_engine::hc_client::{HcClient, StreamEvent, Terminal};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{Manager, State};

mod gate;
mod loops;

const HC_SESSION: &str = "rinne";

struct AppState {
    hc_bin: PathBuf,
    hook_bin: PathBuf,
    hc: tokio::sync::Mutex<Option<HcClient>>,
    /// session id -> attached channel
    attached: std::sync::Mutex<HashMap<String, u32>>,
}

#[derive(Serialize)]
struct SessionInfo {
    id: String,
    state: String,
    pid: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type")]
enum SessionEvent {
    Data { bytes: Vec<u8> },
    Closed,
}

/// Interactive login shell: an app started from Finder has a bare PATH, and most users set theirs in .zshrc,
/// which a plain login shell (-l) skips.
fn claude_argv(settings: &Path) -> Vec<String> {
    vec!["/bin/zsh".into(), "-ilc".into(), format!("exec claude --settings {}", sh_quote(&settings.to_string_lossy()))]
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Per-session Claude Code settings: every tool call goes through the gate hook; secret paths are denied outright.
fn session_settings(hook: &Path) -> serde_json::Value {
    serde_json::json!({
        "hooks": {"PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": sh_quote(&hook.to_string_lossy()), "timeout": 86400}]}]},
        "permissions": {"deny": ["Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/Rinne/vault/**)", "Read(./.env*)", "Edit(./.env*)"]}
    })
}

fn validate_cwd(cwd: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(cwd);
    if p.is_dir() { Ok(p) } else { Err(format!("Not a folder: {cwd}")) }
}

fn info(t: Terminal) -> SessionInfo {
    SessionInfo { id: t.name.unwrap_or(t.address), state: t.state, pid: t.pid }
}

impl AppState {
    async fn client(&self) -> Result<HcClient, String> {
        let mut hc = self.hc.lock().await;
        if let Some(c) = hc.as_ref() {
            return Ok(c.clone());
        }
        if !self.hc_bin.is_file() {
            return Err(format!("Rinne's terminal engine is missing: {}", self.hc_bin.display()));
        }
        let c = HcClient::connect(&self.hc_bin, HC_SESSION).await.map_err(|e| format!("{e:#}"))?;
        *hc = Some(c.clone());
        Ok(c)
    }

    /// Turn an engine error into a UI message; drop a dead connection so the next command reconnects.
    async fn fail(&self, e: anyhow::Error) -> String {
        let msg = format!("{e:#}");
        if msg.contains("hc connection lost") {
            *self.hc.lock().await = None;
            self.attached.lock().unwrap().clear();
        }
        msg
    }
}

#[tauri::command]
async fn session_list(st: State<'_, AppState>) -> Result<Vec<SessionInfo>, String> {
    let hc = st.client().await?;
    let all = match hc.list().await {
        Ok(v) => v,
        Err(e) => return Err(st.fail(e).await),
    };
    Ok(all.into_iter().filter(|t| t.labels.get("app").map(String::as_str) == Some("rinne")).map(info).collect())
}

#[tauri::command]
async fn session_start(cwd: String, st: State<'_, AppState>) -> Result<SessionInfo, String> {
    let dir = validate_cwd(&cwd)?;
    let hc = st.client().await?;
    let id = format!("s-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
    let sdir = loops::home().join("sessions").join(&id);
    std::fs::create_dir_all(&sdir).map_err(|e| e.to_string())?;
    let settings = sdir.join("settings.json");
    std::fs::write(&settings, serde_json::to_vec_pretty(&session_settings(&st.hook_bin)).unwrap()).map_err(|e| e.to_string())?;
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("session".to_string(), id.clone())]);
    let env = HashMap::from([
        ("RINNE_SESSION".to_string(), id.clone()),
        ("RINNE_SESSION_DIR".to_string(), dir.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), loops::home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    match hc.run(&id, &claude_argv(&settings), &dir, &labels, &env).await {
        Ok(t) => Ok(info(t)),
        Err(e) => Err(st.fail(e).await),
    }
}

#[tauri::command]
async fn session_attach(
    id: String,
    cols: u16,
    rows: u16,
    on_event: Channel<SessionEvent>,
    st: State<'_, AppState>,
) -> Result<(), String> {
    let hc = st.client().await?;
    let old = st.attached.lock().unwrap().remove(&id);
    if let Some(ch) = old {
        let _ = hc.detach(ch).await;
    }
    let (ch, mut rx) = match hc.attach(&id, cols, rows).await {
        Ok(v) => v,
        Err(e) => return Err(st.fail(e).await),
    };
    st.attached.lock().unwrap().insert(id, ch);
    tauri::async_runtime::spawn(async move {
        while let Some(ev) = rx.recv().await {
            let out = match ev {
                StreamEvent::Data(bytes) => SessionEvent::Data { bytes },
                StreamEvent::Closed => SessionEvent::Closed,
            };
            if on_event.send(out).is_err() {
                break;
            }
        }
    });
    Ok(())
}

fn channel_of(st: &AppState, id: &str) -> Result<u32, String> {
    st.attached.lock().unwrap().get(id).copied().ok_or_else(|| format!("Session {id} is not attached"))
}

#[tauri::command]
async fn session_write(id: String, data: String, st: State<'_, AppState>) -> Result<(), String> {
    let ch = channel_of(&st, &id)?;
    let hc = st.client().await?;
    match hc.write(ch, data.as_bytes()).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[tauri::command]
async fn session_resize(id: String, cols: u16, rows: u16, st: State<'_, AppState>) -> Result<(), String> {
    let ch = channel_of(&st, &id)?;
    let hc = st.client().await?;
    match hc.resize(ch, cols, rows).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[tauri::command]
async fn session_kill(id: String, st: State<'_, AppState>) -> Result<(), String> {
    let hc = st.client().await?;
    st.attached.lock().unwrap().remove(&id);
    match hc.kill(&id).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

fn hc_bin(resource_dir: &Path) -> PathBuf {
    resource_dir.join("bin/hc")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().resource_dir()?;
            app.manage(loops::Loops::default());
            let gate = std::sync::Arc::new(gate::Gate::default());
            gate::serve(app.handle().clone(), std::sync::Arc::clone(&gate), &loops::home().join("gate.sock"))?;
            app.manage(gate);
            app.manage(AppState {
                hook_bin: dir.join("bin/rinne-hook"),
                hc_bin: hc_bin(&dir),
                hc: tokio::sync::Mutex::new(None),
                attached: std::sync::Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session_list,
            session_start,
            session_attach,
            session_write,
            session_resize,
            session_kill,
            loops::workflow_list,
            loops::workflow_create,
            loops::workflow_read,
            loops::workflow_save,
            loops::loop_start,
            loops::loop_stop,
            gate::gate_list,
            gate::gate_decide
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_starts_through_login_shell_with_session_settings() {
        assert_eq!(claude_argv(Path::new("/r/s 1/settings.json")), ["/bin/zsh", "-ilc", "exec claude --settings '/r/s 1/settings.json'"]);
    }

    #[test]
    fn session_settings_install_the_gate_hook_and_secret_denies() {
        let v = session_settings(Path::new("/A/bin/rinne-hook"));
        let h = &v["hooks"]["PreToolUse"][0];
        assert_eq!(h["matcher"], "*");
        assert_eq!(h["hooks"][0]["command"], "'/A/bin/rinne-hook'");
        let deny = v["permissions"]["deny"].to_string();
        for p in ["~/.ssh/**", "~/.aws/**", "~/Rinne/vault/**", ".env"] {
            assert!(deny.contains(p), "{p} missing from {deny}");
        }
    }

    #[test]
    fn cwd_must_be_an_existing_directory() {
        assert!(validate_cwd("/nonexistent").is_err());
        assert!(validate_cwd("/tmp").is_ok());
    }
}
