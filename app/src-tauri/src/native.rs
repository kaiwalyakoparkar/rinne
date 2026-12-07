//! Mac app parts: the menu bar, Quit while sessions run, and system notifications.
//! Menu items with a shortcut own that shortcut in the app; the UI's own key handler only acts in the browser preview.

use crate::AppState;
use tauri::menu::{AboutMetadata, Menu, MenuBuilder, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;

/// While Settings listens for a new shortcut the menu has none of the changeable ones: the menu would take the keys.
static RECORDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let mine = if RECORDING.load(std::sync::atomic::Ordering::Relaxed) { Default::default() } else { rinne_core::settings::shortcuts(&crate::setup::settings_get()) };
    let it = |id: &str, text: &str, keys: &str| -> tauri::Result<MenuItem<Wry>> {
        let b = MenuItemBuilder::with_id(id, text);
        let keys = mine.get(id).map(String::as_str).unwrap_or(keys);
        if keys.is_empty() { b } else { b.accelerator(keys) }.build(app)
    };
    let about = AboutMetadata { name: Some("Rinne".into()), version: Some(app.package_info().version.to_string()), ..Default::default() };
    let rinne = SubmenuBuilder::new(app, "Rinne")
        .about(Some(about))
        .separator()
        .item(&it("settings", "Settings…", "CmdOrCtrl+,")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&it("quit", "Quit Rinne", "CmdOrCtrl+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&it("new-session", "New Session", "")?)
        .item(&it("new-bot", "New Bot", "")?)
        .item(&it("new-workflow", "New Harness Job", "")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&it("theme", "Toggle Theme", "")?)
        .item(&it("palette", "Command Palette", "")?)
        .separator()
        .fullscreen()
        .build()?;
    let mut go = SubmenuBuilder::new(app, "Go");
    for (i, page) in ["Home", "Inbox", "Bots", "Sessions", "Harness", "Schedules", "Library", "Usage", "Search", "Connections", "Flows", "Activity"].iter().enumerate() {
        go = go.item(&it(&format!("go-{}", i + 1), page, "")?);
    }
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().separator().close_window().build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .item(&it("keys", "Keyboard Shortcuts", "")?)
        .item(&it("welcome", "Show Welcome", "")?)
        .build()?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    MenuBuilder::new(app).items(&[&rinne, &file, &edit, &view, &go.build()?, &window, &help]).build()
}

/// Build the menu again with the shortcuts as they are now.
pub fn reload_menu(app: &AppHandle) -> Result<(), String> {
    let m = menu(app).map_err(|e| e.to_string())?;
    app.set_menu(m).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn keys_recording(on: bool, app: AppHandle) -> Result<(), String> {
    if RECORDING.swap(on, std::sync::atomic::Ordering::Relaxed) == on {
        return Ok(());
    }
    reload_menu(&app)
}

/// Text size: the whole window, like a browser's zoom.
#[tauri::command]
pub fn app_zoom(percent: u32, app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window("main").ok_or("no window")?;
    w.set_zoom(percent.clamp(90, 130) as f64 / 100.0).map_err(|e| e.to_string())
}

/// Keep the Mac awake while an agent works (setting "keep_awake", off by default): a `caffeinate` of our own, which also
/// ends by itself if Rinne goes away (-w).
pub fn keep_awake(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut child: Option<std::process::Child> = None;
        loop {
            let want = crate::setup::settings_get()["keep_awake"] == true && {
                let st = app.state::<AppState>();
                // Never start the terminal engine just to look.
                let up = st.hc.lock().await.as_ref().is_some_and(|c| !c.is_dead());
                up && crate::sessions::terminals(&st).await.is_ok_and(|t| t.values().any(|(s, a)| s == "live" && a.as_deref() == Some("working")))
            };
            let alive = child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)));
            if want && !alive {
                child = std::process::Command::new("/usr/bin/caffeinate").args(["-i", "-w", &std::process::id().to_string()]).spawn().ok();
            } else if !want && alive {
                if let Some(mut c) = child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        }
    });
}

/// Open at login: "on", "off", "ask" (macOS wants you to allow it in System Settings) or "no" (not from this copy: macOS
/// registers the app that asks, so only the installed one may).
#[tauri::command(async)]
pub fn login_item(on: Option<bool>) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        login::item(on)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = on;
        Ok("no".into())
    }
}

#[cfg(target_os = "macos")]
mod login {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::NSError;

    #[link(name = "ServiceManagement", kind = "framework")]
    unsafe extern "C" {}

    pub fn item(on: Option<bool>) -> Result<String, String> {
        let installed = std::env::current_exe().is_ok_and(|p| p.starts_with("/Applications") && p.to_string_lossy().contains(".app/Contents/MacOS/"));
        if !installed || crate::selftest::enabled() {
            return Ok("no".into());
        }
        // macOS 13 and later.
        let Some(cls) = AnyClass::get(c"SMAppService") else { return Ok("no".into()) };
        // SAFETY: documented selectors of SMAppService; `error` is an autoreleased NSError or null.
        unsafe {
            let me: *mut AnyObject = msg_send![cls, mainAppService];
            if me.is_null() {
                return Ok("no".into());
            }
            if let Some(on) = on {
                let mut err: *mut NSError = std::ptr::null_mut();
                let ok: Bool = if on { msg_send![me, registerAndReturnError: &mut err] } else { msg_send![me, unregisterAndReturnError: &mut err] };
                if !ok.as_bool() {
                    let why = err.as_ref().map(|e| e.localizedDescription().to_string()).unwrap_or_default();
                    return Err(format!("macOS did not change it. {why}"));
                }
            }
            // SMAppServiceStatus: 0 not registered, 1 enabled, 2 requires approval, 3 not found.
            let status: isize = msg_send![me, status];
            Ok(match status { 1 => "on", 2 => "ask", _ => "off" }.into())
        }
    }
}

/// A menu click (the app menu or the menu bar icon's): the UI acts on the "menu" event (App.tsx). Quit is handled here
/// so it works even if the page is stuck.
pub fn on_menu(app: &AppHandle, id: &str) {
    if id == "quit" {
        return quit(app.clone());
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show(); // hidden with the red button: the menu bar icon brings it back
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let _ = app.emit("menu", id);
}

/// Set while the Quit alert is up: a second Quit then quits at once, so Quit is never a no-op.
static ASKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// Quit from outside the menu (Dock icon's Quit, an AppleScript `quit`, logout) arrives as `-[NSApp terminate:]`,
/// which Tauri never surfaces: no RunEvent::ExitRequested, the app just ends. Our own `app.exit` stops the run loop
/// instead and never comes here, so the menu path and the self-test's exit are not asked twice. tao's delegate has no
/// `applicationShouldTerminate:`, so we add one that sends the request through the same `quit` as ⌘Q.
#[cfg(target_os = "macos")]
pub fn route_terminate(app: &AppHandle) {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
        // NSApplicationTerminateReply: 0 cancel, 1 now. Logout/restart/shutdown must never wait on a sheet.
        if system_quit(quit_reason()) {
            crate::ide::quit(); // the editor-link file must not outlive Rinne, whatever path the quit takes
            return 1;
        }
        match APP.get() {
            Some(app) => { quit(app.clone()); 0 }
            None => 1,
        }
    }
    let _ = APP.set(app.clone());
    let Some(cls) = AnyClass::get(c"TaoAppDelegateParent") else { return eprintln!("rinne: no app delegate class") };
    let f: extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize = should_terminate;
    // SAFETY: the signature matches the "Q@:@" encoding (NSUInteger return, self, _cmd, sender).
    unsafe {
        objc2::ffi::class_addMethod(cls as *const _ as *mut _, objc2::sel!(applicationShouldTerminate:), std::mem::transmute::<_, Imp>(f), c"Q@:@".as_ptr());
    }
}

/// keyAEQuitReason ('why?') of the Apple Event that asked us to quit; 0 when there is none (the Dock sends a plain quit).
#[cfg(target_os = "macos")]
fn quit_reason() -> u32 {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    unsafe {
        let mgr: *mut AnyObject = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let ev: *mut AnyObject = if mgr.is_null() { mgr } else { msg_send![mgr, currentAppleEvent] };
        if ev.is_null() {
            return 0;
        }
        let why: *mut AnyObject = msg_send![ev, attributeDescriptorForKeyword: u32::from_be_bytes(*b"why?")];
        if why.is_null() { 0 } else { msg_send![why, enumCodeValue] }
    }
}

/// Log out, restart or shut down (asked or confirmed): the Mac is quitting everything, so Rinne quits without a sheet.
fn system_quit(reason: u32) -> bool {
    [b"logo", b"rlgo", b"rrst", b"rest", b"rsdn", b"shut"].iter().any(|c| u32::from_be_bytes(**c) == reason)
}

/// Sessions doing something: Claude Code working, or a shell running a program. Any other status (done, idle,
/// blocked, error) means Claude Code waits at its prompt, as the menu bar icon and keep-awake count it. A session whose
/// Claude Code exited is a bare shell, and hc gives shells no status at all, so for those only the foreground program
/// tells: the shell itself means it sits at its prompt.
async fn busy_sessions(st: &AppState) -> Result<usize, String> {
    let mut n = 0;
    for (name, (state, act)) in crate::sessions::terminals(st).await? {
        if !name.contains("--") || state != "live" || act.as_deref().is_some_and(|a| a != "working") {
            continue;
        }
        if act.is_none() {
            let v = st.client().await?.call("terminal.get", serde_json::json!({"terminal": name})).await.map_err(|e| format!("{e:#}"))?;
            if v["foreground"]["pid"] == v["pid"] {
                continue;
            }
        }
        n += 1;
    }
    Ok(n)
}

/// Busy sessions (not idle at the prompt) keep running after quit (hc holds them). Say so once, in an alert on the window, before quitting.
fn quit(app: AppHandle) {
    use std::sync::atomic::Ordering::SeqCst;
    if ASKING.swap(true, SeqCst) {
        return app.exit(0);
    }
    tauri::async_runtime::spawn(async move {
        let st = app.state::<AppState>();
        let connected = st.hc.lock().await.as_ref().is_some_and(|c| !c.is_dead()); // never start hc just to count
        let live = if connected && !crate::selftest::enabled() {
            tokio::time::timeout(std::time::Duration::from_secs(2), busy_sessions(&st)).await.ok().and_then(Result::ok).unwrap_or(0)
        } else {
            0
        };
        // The alert is a sheet on the window. Without a parent, rfd shows a CFUserNotification from another process
        // instead, which did not appear at all: Quit then did nothing.
        let Some(win) = app.get_webview_window("main").filter(|_| live > 0) else { return app.exit(0) };
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let text = if live == 1 {
            "1 session keeps running in the background. Reopen Rinne to see it.".to_string()
        } else {
            format!("{live} sessions keep running in the background. Reopen Rinne to see them.")
        };
        let a = app.clone();
        app.dialog()
            .message(text)
            .title("Quit Rinne?")
            .parent(&win)
            .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Cancel".into()))
            .show(move |ok| if ok { a.exit(0) } else { ASKING.store(false, SeqCst) });
    });
}

/// A notification for something that failed or needs you, unless you are looking at Rinne.
pub fn notify_away(app: &AppHandle, title: &str, body: &str) {
    if !app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)) {
        let _ = app_notify(app.clone(), title.into(), body.into(), Some("needs".into()));
    }
}

/// A macOS notification. `kind`: "needs" (something waits for you or failed), "test" (the button in Settings) or none
/// (news); Settings says which show. Never in the self-test, which must not pop up on the desktop. The UI calls this only while the window is not focused. Off the main thread (async), so the
/// notification library's macOS setup never runs on the UI thread.
#[tauri::command(async)]
pub fn app_notify(app: AppHandle, title: String, body: String, kind: Option<String>) -> Result<(), String> {
    let s = crate::setup::settings_get();
    let kind = kind.unwrap_or_default();
    if crate::selftest::enabled() || (kind != "test" && !rinne_core::settings::notify_on(&s, &kind)) {
        return Ok(());
    }
    let mut n = app.notification().builder().title(title).body(body);
    if s["sound"] == true {
        n = n.sound("Ping");
    }
    n.show().map_err(|e| e.to_string())
}

/// Whether macOS lets Rinne show notifications: "allowed", "denied" or "unknown" (never asked). macOS asks only once:
/// after Don't Allow, or after the prompt is closed with its ×, it stays "denied" and only System Settings can turn it
/// back on. Sending meanwhile still returns ok, the banner is just dropped. With `ask` and "unknown", asks macOS and
/// waits (up to two minutes) for the answer. An ad-hoc signed build is refused that request (UNErrorDomain 1) and
/// reads back "unknown" even once allowed; its first notification is what shows the Allow prompt, so callers send on
/// anything but "denied". "denied" is only seen when the bundle is signed as com.kaiwalyakoparkar.rinne (tauri.conf.json).
#[tauri::command]
pub async fn notify_permission(ask: bool) -> String {
    #[cfg(target_os = "macos")]
    {
        let mut status = mac::status().await;
        if ask && status == "unknown" {
            mac::ask().await;
            status = mac::status().await;
        }
        status.into()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ask;
        "allowed".into()
    }
}

/// Opens System Settings → Notifications at Rinne's entry.
#[tauri::command]
pub fn notify_settings(app: AppHandle) -> Result<(), String> {
    let url = format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}", app.config().identifier);
    std::process::Command::new("open").arg(url).status().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
mod mac {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::NSError;
    use objc2_user_notifications::{UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter};
    use std::ptr::NonNull;
    use std::sync::Mutex;
    use tokio::sync::oneshot;

    /// UNUserNotificationCenter throws (and the app aborts) outside an .app bundle, as in `tauri dev`. The dev build
    /// sends as Terminal anyway (tauri-plugin-notification), so there is nothing of Rinne's to ask about.
    fn bundled() -> bool {
        std::env::current_exe().is_ok_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
    }

    /// A sender a completion block can call (blocks are `Fn`); the first answer wins.
    fn reply<T: 'static>() -> (impl Fn(T) + 'static, oneshot::Receiver<T>) {
        let (tx, rx) = oneshot::channel();
        let tx = Mutex::new(Some(tx));
        (move |v| if let Some(tx) = tx.lock().unwrap().take() { let _ = tx.send(v); }, rx)
    }

    pub async fn status() -> &'static str {
        if !bundled() {
            return "allowed";
        }
        let (send, rx) = reply();
        {
            // Not Send: dropped before the await. The center copies the block.
            let block = RcBlock::new(move |s: NonNull<UNNotificationSettings>| send(unsafe { s.as_ref() }.authorizationStatus()));
            UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&block);
        }
        match rx.await {
            Ok(UNAuthorizationStatus::Denied) => "denied",
            Ok(UNAuthorizationStatus::NotDetermined) | Err(_) => "unknown",
            Ok(_) => "allowed", // authorized, provisional, ephemeral
        }
    }

    pub async fn ask() {
        let (send, rx) = reply();
        {
            let block = RcBlock::new(move |_: Bool, _: *mut NSError| send(()));
            UNUserNotificationCenter::currentNotificationCenter()
                .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &block);
        }
        let _ = tokio::time::timeout(std::time::Duration::from_secs(120), rx).await;
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_logout_restart_shutdown_skip_the_quit_sheet() {
        for c in [b"logo", b"rlgo", b"rrst", b"rest", b"rsdn", b"shut"] {
            assert!(super::system_quit(u32::from_be_bytes(*c)), "{}", String::from_utf8_lossy(c));
        }
        assert!(!super::system_quit(0)); // Dock Quit, AppleScript quit: no reason, ask as ⌘Q does
        assert!(!super::system_quit(u32::from_be_bytes(*b"quia")));
    }
}
