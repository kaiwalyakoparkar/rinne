//! Tauri backend: session commands over herdr-core. The webview reaches nothing else.

use rinne_engine::hc_client::{HcClient, StreamEvent};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{Manager, State};

mod activity;
mod bots;
mod botscreen;
mod browser;
mod channels;
mod drop;
mod flow;
mod gate;
mod github;
mod harness;
mod ide;
mod insight;
mod keep;
mod loops;
mod native;
mod panel;
mod project;
mod schedule;
mod selftest;
mod sessions;
mod setup;
mod tables;
mod update;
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
    /// "<window label>|<terminal>" -> attached channel: the same session can be open in several windows.
    attached: std::sync::Mutex<HashMap<String, u32>>,
    /// Set on quit once hc is being stopped: nothing may start it again (the wake loop would reconnect).
    quitting: std::sync::atomic::AtomicBool,
    /// The terminal's colours as the app shows them now (term_display), handed to every hc connection.
    display: std::sync::Mutex<Option<serde_json::Value>>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type")]
enum SessionEvent {
    /// Terminal output, base64: about a quarter the size of a JSON number array and far faster to decode.
    Data { b64: String },
    Closed,
}

impl AppState {
    pub(crate) fn attached_keys(&self) -> Vec<String> {
        self.attached.lock().unwrap().keys().cloned().collect()
    }

    pub(crate) fn hc_bin(&self) -> &std::path::Path {
        &self.hc_bin
    }

    pub(crate) async fn client(&self) -> Result<HcClient, String> {
        let mut hc = self.hc.lock().await;
        if self.quitting.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Rinne is quitting.".into());
        }
        if let Some(c) = hc.as_ref().filter(|c| !c.is_dead()) {
            return Ok(c.clone());
        }
        self.attached.lock().unwrap().clear();
        if !self.hc_bin.is_file() {
            return Err(format!("Could not reach the terminal engine: it is missing from this copy of Rinne ({}). Reinstall Rinne.", self.hc_bin.display()));
        }
        let c = tokio::time::timeout(std::time::Duration::from_secs(10), HcClient::connect(&self.hc_bin, &hc_session()))
            .await
            .map_err(|_| "Could not reach the terminal engine: it did not answer within 10 seconds. Try again.".to_string())?
            .map_err(|e| format!("Could not reach the terminal engine. Try again; if it keeps failing, quit and reopen Rinne. ({e:#})"))?;
        c.set_display(self.display.lock().unwrap().clone());
        *hc = Some(c.clone());
        Ok(c)
    }

    /// On quit: stop this home's hc server when no terminal is live, so nothing is left running for nothing. Live
    /// sessions keep running after quit by design. `always`: the self-test's throwaway home.
    pub(crate) async fn stop_hc_if_idle(&self, always: bool) {
        if self.quitting.swap(true, std::sync::atomic::Ordering::Relaxed) {
            return; // already stopped (the self-test stops it before it quits)
        }
        let Some(hc) = self.hc.lock().await.clone().filter(|c| !c.is_dead()) else { return };
        if always || hc.list().await.is_ok_and(|l| l.is_empty()) {
            let _ = hc.stop_server().await;
        }
    }

    /// Turn an engine error into a UI message; drop a dead connection so the next command reconnects.
    pub(crate) async fn fail(&self, e: anyhow::Error) -> String {
        let msg = format!("{e:#}");
        if msg.contains("hc connection lost") {
            *self.hc.lock().await = None;
            self.attached.lock().unwrap().clear();
        }
        plain(&msg)
    }
}

/// hc's words in plain ones; hc's own text stays in brackets for a bug report.
fn plain(msg: &str) -> String {
    if msg.contains("hc connection lost") {
        return "Could not reach the terminal engine: the connection was lost. Try again; Rinne reconnects by itself.".into();
    }
    match msg.find("hc error: ") {
        Some(i) if msg[i..].contains("not found") => format!("That session is not running any more. ({})", &msg[i + 10..]),
        Some(i) => format!("The terminal engine could not do that. ({})", &msg[i + 10..]),
        None => msg.into(),
    }
}
#[tauri::command]
async fn session_attach(
    id: String,
    cols: u16,
    rows: u16,
    on_event: Channel<SessionEvent>,
    window: tauri::Window,
    st: State<'_, AppState>,
) -> Result<(), String> {
    let hc = st.client().await?;
    let key = view_key(&window, &id);
    let old = st.attached.lock().unwrap().remove(&key);
    if let Some(ch) = old {
        let _ = hc.detach(ch).await;
    }
    let (ch, mut rx) = match hc.attach(&id, cols, rows).await {
        Ok(v) => v,
        Err(e) => return Err(st.fail(e).await),
    };
    st.attached.lock().unwrap().insert(key, ch);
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

fn view_key(w: &tauri::Window, id: &str) -> String {
    format!("{}|{id}", w.label())
}

fn channel_of(st: &AppState, w: &tauri::Window, id: &str) -> Result<u32, String> {
    st.attached.lock().unwrap().get(&view_key(w, id)).copied().ok_or_else(|| format!("Session {id} is not open in this window"))
}

/// Open a session in Terminal.app, attached through hc: the same live session, outside Rinne.
#[tauri::command(async)]
fn session_terminal(id: String, st: State<'_, AppState>) -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    let dir = loops::home().join("terminals");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let f = dir.join(format!("{safe}.command"));
    let q = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let script = format!(
        "#!/bin/zsh\n# Rinne: attach to session {id}. ctrl+\\ detaches; the session keeps running.\nunset HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE\nexport HC_SESSION={}\nexec {} attach {}\n",
        q(&hc_session()), q(&st.hc_bin.to_string_lossy()), q(&id)
    );
    std::fs::write(&f, script).map_err(|e| e.to_string())?;
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    if !selftest::enabled() {
        let ok = std::process::Command::new("open").args(["-a", "Terminal"]).arg(&f).status().map_err(|e| e.to_string())?.success();
        if !ok { return Err("Terminal did not open.".into()); }
    }
    Ok(f.to_string_lossy().into_owned())
}

#[tauri::command]
async fn session_write(id: String, data: String, window: tauri::Window, st: State<'_, AppState>) -> Result<(), String> {
    let ch = channel_of(&st, &window, &id)?;
    let hc = st.client().await?;
    match hc.write(ch, data.as_bytes()).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[tauri::command]
async fn session_resize(id: String, cols: u16, rows: u16, window: tauri::Window, st: State<'_, AppState>) -> Result<(), String> {
    let ch = channel_of(&st, &window, &id)?;
    let hc = st.client().await?;
    match hc.resize(ch, cols, rows).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

/// The terminal's colours changed (or the app started): hc answers the programs' colour questions with them from now
/// on, so Claude Code's "auto" theme follows. Views attach again to pass them to programs already running.
#[tauri::command]
async fn term_display(fg: String, bg: String, cursor: String, st: State<'_, AppState>) -> Result<(), String> {
    let d = serde_json::json!({"fg": fg, "bg": bg, "cursor": cursor});
    *st.display.lock().unwrap() = Some(d.clone());
    if let Some(c) = st.hc.lock().await.as_ref() {
        c.set_display(Some(d));
    }
    Ok(())
}

/// The view closed: stop streaming (hc otherwise keeps sending and we keep crediting).
#[tauri::command]
async fn session_detach(id: String, window: tauri::Window, st: State<'_, AppState>) -> Result<(), String> {
    let ch = st.attached.lock().unwrap().remove(&view_key(&window, &id));
    if let (Some(ch), Ok(hc)) = (ch, st.client().await) {
        let _ = hc.detach(ch).await;
    }
    Ok(())
}

#[tauri::command]
async fn session_kill(id: String, st: State<'_, AppState>) -> Result<(), String> {
    let hc = st.client().await?;
    st.attached.lock().unwrap().retain(|k, _| !k.ends_with(&format!("|{id}")));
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
    let mut b = tauri::Builder::default();
    // One Rinne per data folder: opening it again focuses the open window. A separate RINNE_HOME (the self-test,
    // a second data folder) is its own app with its own hc and gate, so it skips this and runs alongside.
    if std::env::var_os("RINNE_HOME").is_none() && !selftest::enabled() {
        b = b.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }
    // The self-test sizes its own window and must not overwrite the size you left Rinne at.
    if !selftest::enabled() {
        b = b.plugin(tauri_plugin_window_state::Builder::default().build());
    }
    b.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .menu(native::menu)
        .on_menu_event(|app, ev| native::on_menu(app, ev.id().as_ref()))
        .on_window_event(|w, ev| {
            // Mac apps keep running with the window closed: hide it (red button, ⌘W) and the Dock icon brings the
            // same page back (RunEvent::Reopen below). Quit is ⌘Q.
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                if w.label() == "main" {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
            // Drops arrive here only when the page is the window's own content (tauri without "unstable"); with
            // "unstable" they come as webview events (on_webview_event below). A drop takes one of the two ways,
            // never both (tauri-runtime-wry: WindowContent → window event, WindowChild → webview event).
            if let tauri::WindowEvent::DragDrop(d) = ev {
                if w.label() == "main" { drop::on_event(w, d); }
            }
            // A closed window stops its streams; the sessions keep running.
            if let tauri::WindowEvent::Destroyed = ev {
                let st = w.state::<AppState>();
                let prefix = format!("{}|", w.label());
                let gone: Vec<u32> = { let mut a = st.attached.lock().unwrap(); let k: Vec<String> = a.keys().filter(|k| k.starts_with(&prefix)).cloned().collect(); k.iter().filter_map(|k| a.remove(k)).collect() };
                let app = w.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = app.state::<AppState>();
                    if let Ok(hc) = st.client().await { for ch in gone { let _ = hc.detach(ch).await; } }
                });
            }
        })
        // Files dropped on the main window: kept in drop.rs, so their paths never come from the page. This must be
        // the WEBVIEW event: with tauri's "unstable" feature (child webviews for browser.rs) even the main window's
        // page is a child webview, and its drops are sent only as WebviewEvent::DragDrop, never as a window event;
        // the window hook alone never saw a drop (no drop.log, "Rinne did not get the dropped files"). Only the
        // "main" page's: a drop on the browser's tabs or the dock attaches nothing.
        .on_webview_event(|w, ev| {
            let tauri::WebviewEvent::DragDrop(d) = ev else { return };
            if w.label() == "main" { drop::on_event(w, d); }
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            native::route_terminate(app.handle());
            let dir = app.path().resource_dir()?;
            app.manage(loops::Loops::default());
            let gate = std::sync::Arc::new(gate::Gate::default());
            // Not fatal: without the gate, outside writes are denied (the hook fails closed); the app opens and says so.
            let off = gate::serve(app.handle().clone(), std::sync::Arc::clone(&gate), &loops::home().join("gate.sock")).err().map(|e| {
                eprintln!("rinne: approvals gate not started: {e}");
                if e.kind() == std::io::ErrorKind::AddrInUse {
                    "another Rinne is already open on this data folder. Quit it, then reopen Rinne.".to_string()
                } else {
                    format!("Rinne could not open its approvals socket ({e}). Quit and reopen Rinne.")
                }
            });
            app.manage(gate::GateStatus(off));
            app.manage(gate);
            app.manage(AppState {
                hook_bin: dir.join("bin/rinne-hook"),
                sessions_bin: dir.join("bin/rinne-sessions"),
                hc_bin: hc_bin(&dir),
                hc: tokio::sync::Mutex::new(None),
                attached: std::sync::Mutex::new(HashMap::new()),
                quitting: Default::default(),
                display: Default::default(),
            });
            // The self-test must stay on screen: macOS pauses drawing and slows timers in a covered window or one on
            // another Space, which made its pictures time out and its timing checks fail while you used the Mac.
            if selftest::enabled() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.set_always_on_top(true);
                    let _ = w.set_visible_on_all_workspaces(true);
                }
            }
            sessions::wake_on_messages(app.handle().clone());
            let bin = dir.join("bin/rinne-sessions");
            std::thread::spawn(move || sessions::menu_for_older_sessions(&loops::home(), &bin));
            sessions::save_login_env();
            ide::init(app.handle().clone());
            bots::run_queues(app.handle().clone());
            bots::keep_running(app.handle().clone());
            app.manage(schedule::Schedules::default());
            app.manage(flow::Flows::default());
            app.manage(keep::Kept::default());
            native::keep_awake(app.handle().clone());
            panel::run(app.handle().clone());
            app.manage(browser::Browser::default());
            update::init(app.handle());
            // Not when another Rinne owns this data folder (the gate socket): its timer already runs these schedules.
            if app.state::<gate::GateStatus>().0.is_none() {
                flow::init();
                schedule::run(app.handle().clone());
                github::run(app.handle().clone());
                update::run(app.handle().clone());
            }
            Ok(())
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
            sessions::workspace_list,
            sessions::workspace_add,
            sessions::session_new,
            sessions::session_merge,
            sessions::session_update,
            sessions::session_discard,
            session_attach,
            session_write,
            session_detach,
            term_display,
            session_terminal,
            sessions::session_resume,
            sessions::session_message,
            sessions::workspace_detach,
            sessions::workspace_init,
            sessions::session_pr,
            sessions::session_trust,
            sessions::session_fork,
            sessions::session_stop,
            sessions::session_edit,
            sessions::session_transcript,
            sessions::session_screens,
            sessions::session_defaults_get,
            sessions::session_defaults_set,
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
            loops::harness_patterns,
            harness::harness_templates,
            harness::harness_draft_get,
            harness::harness_draft_save,
            harness::harness_draft_delete,
            harness::harness_import_file,
            harness::harness_import_github,
            harness::harness_check_try,
            harness::harness_estimate,
            harness::harness_create,
            harness::harness_overview,
            harness::harness_story,
            harness::harness_answer_idea,
            harness::harness_practise,
            harness::harness_undo,
            harness::harness_fix_answer,
            harness::harness_lesson,
            harness::harness_use,
            harness::harness_feedback,
            harness::harness_examples,
            harness::harness_check_set,
            harness::harness_drafts,
            harness::harness_chat_read,
            harness::harness_from_chat,
            harness::harness_suggest,
            workflows::session_draft,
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
            bots::bot_thread,
            bots::bot_say,
            bots::bot_roster_set,
            bots::bot_folders,
            bots::bot_folder,
            bots::bot_duplicate,
            bots::bot_new_chat,
            bots::bot_chat_open,
            bots::bot_use_backup,
            bots::bot_chat,
            bots::bot_chats,
            bots::bot_chat_name,
            bots::bot_mark,
            bots::bot_post,
            bots::bot_queue_set,
            bots::bot_queue_now,
            bots::bot_answer,
            bots::bot_answer_skip,
            bots::bot_plan,
            bots::bot_allow_folder,
            bots::bot_side_question,
            bots::bot_memories,
            bots::bot_memory_set,
            bots::bot_skills,
            bots::bot_files,
            bots::bot_attach,
            bots::bot_attachment_remove,
            bots::bot_reveal,
            bots::bot_history_delete,
            channels::channel_list,
            channels::channel_save,
            channels::channel_open,
            channels::channel_memory_set,
            channels::channel_delete,
            channels::channel_stop,
            channels::channel_post,
            setup::env_check,
            setup::settings_get,
            setup::settings_set,
            setup::example_add,
            setup::connections_list,
            setup::connections_save,
            setup::connections_remove,
            setup::connections_claude,
            setup::connections_term,
            setup::connections_term_close,
            setup::quick_task,
            setup::github_status,
            setup::github_login,
            setup::github_login_close,
            setup::project_context,
            selftest::selftest_enabled,
            selftest::selftest_only,
            selftest::selftest_repo,
            selftest::selftest_hook,
            selftest::selftest_read_hook_answer,
            selftest::selftest_report,
            selftest::selftest_save_png,
            selftest::selftest_term_size,
            selftest::selftest_cases,
            selftest::selftest_flood_session,
            selftest::selftest_kill_hc,
            selftest::selftest_views,
            gate::gate_list,
            gate::gate_decide,
            gate::gate_status,
            sessions::terminal_states,
            native::app_notify,
            native::notify_permission,
            native::notify_settings,
            schedule::schedule_list,
            schedule::schedule_save,
            schedule::schedule_delete,
            schedule::schedule_run,
            schedule::schedule_history,
            schedule::schedule_calendar,
            schedule::schedule_webhook,
            schedule::reply_quiet,
            flow::flow_list,
            flow::flow_save,
            flow::flow_delete,
            flow::flow_run,
            flow::flow_stop,
            flow::flow_runs,
            flow::flow_export,
            flow::flow_export_file,
            flow::flow_import,
            activity::activity_list,
            setup::settings_shells,
            native::keys_recording,
            native::app_zoom,
            native::login_item,
            insight::usage_read,
            insight::library_list,
            insight::library_mark,
            insight::library_folder,
            insight::library_open,
            insight::library_preview,
            insight::docs_list,
            insight::doc_read,
            insight::doc_save,
            insight::search_all,
            insight::transcript_read,
            project::project_read,
            project::project_marks,
            project::project_label,
            project::project_snooze,
            project::project_done,
            project::project_track,
            project::project_link,
            project::project_attach,
            project::project_unattach,
            project::project_add_file,
            project::project_recent,
            project::project_list_change,
            project::project_note_save,
            project::project_tree,
            project::project_find,
            project::project_open,
            project::project_stat,
            project::project_save,
            project::project_new_folder,
            project::project_rename,
            project::project_trash,
            project::project_diff,
            project::project_finder,
            project::project_locate,
            project::project_git,
            project::task_list,
            project::task_run,
            project::task_stop,
            project::task_output,
            project::project_free_notes,
            project::project_remove,
            project::session_add_file,
            project::session_add_dropped,
            project::template_list,
            project::template_save,
            project::template_apply,
            project::template_trash,
            project::project_ide,
            project::change_diff,
            ide::ide_diffs,
            ide::ide_answer,
            ide::ide_selection,
            tables::table_list,
            tables::table_get,
            tables::table_create,
            tables::table_contacts,
            tables::table_save,
            tables::table_row,
            tables::table_row_delete,
            tables::table_delete,
            tables::table_import_csv,
            tables::table_export_csv,
            tables::table_write_preview,
            bots::bot_dictate,
            bots::bot_attach_dropped,
            bots::bot_attach_bytes,
            bots::bot_attachment_thumb,
            bots::bot_export,
            bots::bot_import_pick,
            bots::bot_import,
            bots::bot_teach_draft,
            bots::bot_taught,
            bots::bot_teach_save,
            bots::bot_taught_delete,
            bots::bot_defaults_get,
            bots::bot_defaults_set,
            bots::bot_past_chats,
            bots::bot_past_import,
            panel::dock_glance,
            panel::dock_open,
            browser::browser_open,
            browser::open_link,
            browser::browser_state,
            browser::browser_go,
            browser::browser_nav,
            browser::browser_select,
            browser::browser_close,
            browser::browser_external,
            browser::browser_clear,
            github::schedule_github,
            update::update_status,
            update::update_check,
            update::update_install,
            update::update_dismiss
        ];
            // Windows other than the main one get only their own commands (panel::may_invoke).
            move |inv: tauri::ipc::Invoke| {
                if !panel::may_invoke(inv.message.webview_ref().label(), inv.message.command()) {
                    inv.resolver.reject("Not allowed from this window.");
                    return true;
                }
                handler(inv)
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, ev| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = ev {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            if let tauri::RunEvent::Exit = ev {
                ide::quit(); // the editor-link file goes first: it must not outlive Rinne
                // Off the main thread and bounded by a plain clock: a stuck hc must never keep Rinne from quitting
                // (tokio timers stop firing once Tauri is exiting, so a tokio timeout here did not bound it).
                let (app, (tx, rx)) = (app.clone(), std::sync::mpsc::channel());
                std::thread::spawn(move || {
                    tauri::async_runtime::block_on(app.state::<AppState>().stop_hc_if_idle(selftest::enabled()));
                    let _ = tx.send(());
                });
                let _ = rx.recv_timeout(std::time::Duration::from_secs(3));
            }
        });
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

    #[test]
    fn engine_errors_read_as_plain_words() {
        assert!(plain("hc connection lost").starts_with("Could not reach the terminal engine"));
        assert_eq!(plain("hc error: terminal x not found"), "That session is not running any more. (terminal x not found)");
        assert_eq!(plain("terminal.send: hc error: bad keys"), "The terminal engine could not do that. (bad keys)");
        assert_eq!(plain("Repo is not a git repository"), "Repo is not a git repository");
    }
}
