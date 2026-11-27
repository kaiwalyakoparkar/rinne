//! Tauri backend: session commands over herdr-core. The webview reaches nothing else.

use rinne_engine::hc_client::{HcClient, StreamEvent};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{Manager, State};

mod bots;
mod gate;
mod loops;
mod selftest;
mod sessions;
mod setup;
mod workflows;

/// hc instance for this Rinne home: "rinne" for ~/Rinne, a separate one per RINNE_HOME so terminal names from
/// different homes (tests, a second data folder) never collide.
fn hc_session_for(rinne_home: Option<&str>) -> String {
    match rinne_home {
        None => "rinne".into(),
        Some(h) => {
            // FNV-1a: stable across runs (std's hasher is randomly seeded).
            let mut x: u64 = 0xcbf29ce484222325;
            for b in h.bytes() { x ^= b as u64; x = x.wrapping_mul(0x100000001b3); }
            format!("rinne-{:08x}", x as u32)
        }
    }
}

pub(crate) fn hc_session() -> String {
    hc_session_for(std::env::var("RINNE_HOME").ok().as_deref())
}

pub(crate) struct AppState {
    hc_bin: PathBuf,
    pub(crate) hook_bin: PathBuf,
    pub(crate) sessions_bin: PathBuf,
    hc: tokio::sync::Mutex<Option<HcClient>>,
    /// session id -> attached channel
    attached: std::sync::Mutex<HashMap<String, u32>>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type")]
enum SessionEvent {
    /// Terminal output, base64: about a quarter the size of a JSON number array and far faster to decode.
    Data { b64: String },
    Closed,
}

impl AppState {
    pub(crate) fn hc_bin(&self) -> &std::path::Path {
        &self.hc_bin
    }

    pub(crate) async fn client(&self) -> Result<HcClient, String> {
        let mut hc = self.hc.lock().await;
        if let Some(c) = hc.as_ref().filter(|c| !c.is_dead()) {
            return Ok(c.clone());
        }
        self.attached.lock().unwrap().clear();
        if !self.hc_bin.is_file() {
            return Err(format!("Rinne's terminal engine is missing: {}", self.hc_bin.display()));
        }
        let c = tokio::time::timeout(std::time::Duration::from_secs(10), HcClient::connect(&self.hc_bin, &hc_session()))
            .await
            .map_err(|_| "Rinne's terminal engine did not answer within 10 seconds.".to_string())?
            .map_err(|e| format!("{e:#}"))?;
        *hc = Some(c.clone());
        Ok(c)
    }

    /// Turn an engine error into a UI message; drop a dead connection so the next command reconnects.
    pub(crate) async fn fail(&self, e: anyhow::Error) -> String {
        let msg = format!("{e:#}");
        if msg.contains("hc connection lost") {
            *self.hc.lock().await = None;
            self.attached.lock().unwrap().clear();
        }
        msg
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
                StreamEvent::Data(bytes) => SessionEvent::Data { b64: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes) },
                StreamEvent::Closed => SessionEvent::Closed,
            };
            if on_event.send(out).is_err() {
                break; // the view is gone; session_detach (or the next attach) closes the channel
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

/// The view closed: stop streaming (hc otherwise keeps sending and we keep crediting).
#[tauri::command]
async fn session_detach(id: String, st: State<'_, AppState>) -> Result<(), String> {
    let ch = st.attached.lock().unwrap().remove(&id);
    if let (Some(ch), Ok(hc)) = (ch, st.client().await) {
        let _ = hc.detach(ch).await;
    }
    Ok(())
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
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().resource_dir()?;
            app.manage(loops::Loops::default());
            let gate = std::sync::Arc::new(gate::Gate::default());
            gate::serve(app.handle().clone(), std::sync::Arc::clone(&gate), &loops::home().join("gate.sock"))?;
            app.manage(gate);
            app.manage(AppState {
                hook_bin: dir.join("bin/rinne-hook"),
                sessions_bin: dir.join("bin/rinne-sessions"),
                hc_bin: hc_bin(&dir),
                hc: tokio::sync::Mutex::new(None),
                attached: std::sync::Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sessions::workspace_list,
            sessions::workspace_add,
            sessions::session_new,
            sessions::session_merge,
            sessions::session_update,
            sessions::session_discard,
            session_attach,
            session_write,
            session_detach,
            sessions::session_resume,
            sessions::session_message,
            sessions::workspace_detach,
            sessions::workspace_init,
            sessions::session_pr,
            session_resize,
            session_kill,
            loops::workflow_list,
            loops::workflow_create,
            loops::workflow_read,
            loops::workflow_save,
            loops::loop_start,
            loops::loop_stop,
            loops::workflow_add_cases,
            loops::loop_review,
            loops::workflow_labels,
            loops::workflow_set_label,
            loops::workflow_add_training,
            loops::workflow_score_code,
            loops::workflow_set_score_code,
            loops::workflow_versions,
            loops::workflow_use_version,
            loops::harness_overview,
            workflows::session_draft,
            workflows::workflow_save_draft,
            workflows::workflow_inputs,
            workflows::workflow_run,
            workflows::workflow_progress,
            workflows::workflow_feedback,
            bots::bot_list,
            bots::bot_save,
            bots::bot_start,
            bots::bot_stop,
            bots::bot_delete,
            bots::bot_pause,
            bots::bot_resume,
            setup::env_check,
            setup::settings_get,
            setup::settings_set,
            setup::example_add,
            setup::connections_list,
            setup::connections_save,
            setup::connections_remove,
            setup::quick_task,
            setup::github_status,
            setup::github_login,
            setup::project_context,
            selftest::selftest_enabled,
            selftest::selftest_repo,
            selftest::selftest_hook,
            selftest::selftest_read_hook_answer,
            selftest::selftest_report,
            selftest::selftest_save_png,
            selftest::selftest_term_size,
            selftest::selftest_cases,
            selftest::selftest_flood_session,
            selftest::selftest_kill_hc,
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
    fn which_finds_programs_on_the_login_path() {
        assert_eq!(loops::which("sh").as_deref(), Some(std::path::Path::new("/bin/sh")));
        assert!(loops::which("no-such-program-rinne").is_none());
    }

    #[test]
    fn each_rinne_home_gets_its_own_hc_instance() {
        assert_eq!(hc_session_for(None), "rinne");
        let a = hc_session_for(Some("/tmp/rst5"));
        assert!(a.starts_with("rinne-") && a.len() == 14, "{a}");
        assert_eq!(a, hc_session_for(Some("/tmp/rst5")));
        assert_ne!(a, hc_session_for(Some("/tmp/rst6")));
    }
}
