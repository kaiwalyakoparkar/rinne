//! Tauri backend: session commands over herdr-core. The webview reaches nothing else.

use rinne_engine::hc_client::{HcClient, StreamEvent, Terminal};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{Manager, State};

mod loops;

const HC_SESSION: &str = "rinne";

struct AppState {
    hc_bin: PathBuf,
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

fn argv_for_claude() -> [&'static str; 3] {
    // Interactive login shell: an app started from Finder has a bare PATH, and most users set theirs in .zshrc,
    // which a plain login shell (-l) skips.
    ["/bin/zsh", "-ilc", "exec claude"]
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
    let argv: Vec<String> = argv_for_claude().iter().map(|s| s.to_string()).collect();
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("session".to_string(), id.clone())]);
    match hc.run(&id, &argv, &dir, &labels).await {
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
            app.manage(AppState {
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
            loops::loop_stop
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_starts_through_login_shell() {
        assert_eq!(argv_for_claude(), ["/bin/zsh", "-ilc", "exec claude"]);
    }

    #[test]
    fn cwd_must_be_an_existing_directory() {
        assert!(validate_cwd("/nonexistent").is_err());
        assert!(validate_cwd("/tmp").is_ok());
    }
}
