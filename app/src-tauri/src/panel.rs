//! What works, what needs you and what just finished, at a glance: the menu bar icon (setting "menu_bar") and the small
//! dock panel window (setting "dock_panel"). Both are off by default and never start the terminal engine just to look.
//! Menu bar clicks go through native::on_menu like the app menu's; the panel window may call only `dock_glance` and
//! `dock_open` (see `may_invoke`).

use crate::AppState;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Item {
    pub term: String,
    pub name: String,
    /// needs | working | finished
    pub state: &'static str,
    pub what: String,
}

/// What the last look saw: who was working, and when each one finished.
#[derive(Default)]
pub struct Memory {
    working: HashSet<String>,
    finished: HashMap<String, i64>,
}

/// A finished one stays in the list this long.
const FINISHED_FOR: i64 = 15 * 60;

/// `terms`: every terminal's (state, activity); `waiting`: terminals with an approval card; `names`: bot terminals'
/// names. Only Rinne's own terminals (workspace--name) count.
pub fn glance(terms: &HashMap<String, (String, Option<String>)>, waiting: &[String], names: &HashMap<String, String>, mem: &mut Memory, now: i64) -> Vec<Item> {
    let name = |t: &str| names.get(t).cloned().unwrap_or_else(|| match t.split_once("--") { Some((ws, s)) => format!("{s} · {ws}"), None => t.into() });
    let mut out = vec![];
    let mut working = HashSet::new();
    let mut all: Vec<&String> = terms.keys().chain(waiting.iter()).filter(|t| t.contains("--")).collect();
    all.sort();
    all.dedup();
    for t in all {
        let (state, act) = terms.get(t).map(|(s, a)| (s.as_str(), a.as_deref())).unwrap_or(("live", None));
        let live = state == "live";
        let needs = if waiting.contains(t) {
            Some("wants your approval")
        } else if live && act == Some("trust") {
            Some("asks to trust its folder")
        } else if live && act == Some("blocked") {
            Some("waits for your answer")
        } else {
            None
        };
        if let Some(what) = needs {
            mem.finished.remove(t);
            out.push(Item { term: t.clone(), name: name(t), state: "needs", what: what.into() });
        } else if live && act == Some("working") {
            working.insert(t.clone());
            mem.finished.remove(t);
            out.push(Item { term: t.clone(), name: name(t), state: "working", what: "working".into() });
        } else if mem.working.contains(t) {
            mem.finished.insert(t.clone(), now);
        }
    }
    mem.working = working;
    mem.finished.retain(|_, at| now - *at < FINISHED_FOR);
    let mut done: Vec<(&String, &i64)> = mem.finished.iter().collect();
    done.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
    out.extend(done.into_iter().map(|(t, _)| Item { term: t.clone(), name: name(t), state: "finished", what: "finished".into() }));
    let rank = |s: &str| ["needs", "working", "finished"].iter().position(|x| *x == s);
    out.sort_by_key(|i| rank(i.state));
    out
}

#[derive(Default)]
pub struct Glance(Mutex<Vec<Item>>);

/// The two switches and the panel's choices, from settings.json. Hide-when-idle is off unless set: turning the panel on
/// shows it at once, saying nothing is working.
#[derive(Clone, Debug, PartialEq)]
pub struct Want {
    pub tray: bool,
    pub dock: bool,
    pub hide_idle: bool,
    pub place: String,
}

pub fn wanted(s: &serde_json::Value) -> Want {
    Want {
        tray: s["menu_bar"] == true,
        dock: s["dock_panel"] == true,
        hide_idle: s["dock_hide_idle"] == true,
        place: s["dock_place"].as_str().filter(|p| PLACES.contains(p)).unwrap_or("top-center").into(),
    }
}

/// Every 3 seconds: settings are read again each time, so a switch takes effect within one tick, no restart.
/// macOS makes status items and windows only on the main thread, so all of that goes through run_on_main_thread.
pub fn run(app: AppHandle) {
    app.manage(Glance::default());
    tauri::async_runtime::spawn(async move {
        let mut mem = Memory::default();
        let mut shown = String::new();
        loop {
            let want = wanted(&crate::setup::settings_get());
            let items = if want.tray || want.dock { look(&app, &mut mem).await } else { vec![] };
            let sig = serde_json::to_string(&items).unwrap_or_default();
            *app.state::<Glance>().0.lock().unwrap() = items.clone();
            if (want.tray || want.dock) && sig != shown {
                let _ = app.emit_to("dock", "glance", &items);
            }
            let changed = sig != shown;
            shown = if want.tray || want.dock { sig } else { String::new() };
            let a = app.clone();
            if let Err(x) = app.run_on_main_thread(move || apply(&a, &want, &items, changed)) {
                log(&format!("main thread: {x}"));
            }
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
    });
}

/// On the main thread: make, update or remove the menu bar icon and the panel window.
fn apply(app: &AppHandle, want: &Want, items: &[Item], changed: bool) {
    if want.tray {
        menu_bar(app, items, changed);
    } else if app.remove_tray_by_id("rinne").is_some() {
        log("menu bar icon removed");
    }
    if want.dock {
        dock_window(app, want, items);
    } else if let Some(w) = app.get_webview_window("dock") {
        match w.destroy() {
            Ok(()) => log("panel closed"),
            Err(x) => log(&format!("panel close: {x}")),
        }
    }
}

/// <RINNE_HOME>/logs/panel.log, owner-only, short lines; the same line twice in a row is written once. Kept small.
pub(crate) fn log(line: &str) {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    static LAST: Mutex<String> = Mutex::new(String::new());
    {
        let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
        if *last == line {
            return;
        }
        *last = line.to_owned();
    }
    let p = crate::loops::home().join("logs/panel.log");
    let _ = std::fs::create_dir_all(p.parent().unwrap_or(&p));
    if std::fs::metadata(&p).is_ok_and(|m| m.len() > 256 * 1024) {
        let _ = std::fs::rename(&p, p.with_extension("log.old"));
    }
    let line: String = line.chars().filter(|c| !c.is_control()).take(300).collect();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(&p) {
        let _ = writeln!(f, "{} {line}", rinne_core::schedule::now());
    }
}

async fn look(app: &AppHandle, mem: &mut Memory) -> Vec<Item> {
    let st = app.state::<AppState>();
    let up = st.hc.lock().await.as_ref().is_some_and(|c| !c.is_dead());
    let terms = if up { crate::sessions::terminals(&st).await.unwrap_or_default() } else { HashMap::new() };
    let waiting: Vec<String> = crate::gate::gate_list(app.state()).iter().map(|p| p.session().to_owned()).collect();
    let names: HashMap<String, String> = rinne_core::bots::list(&crate::loops::home()).into_iter().filter_map(|b| Some((crate::bots::bot_terminal(&b.slug).ok()?, b.name))).collect();
    glance(&terms, &waiting, &names, mem, rinne_core::schedule::now())
}

/// A ring, drawn as a template image (macOS colours it for the menu bar).
fn ring() -> tauri::image::Image<'static> {
    let n = 36u32;
    let mut px = vec![0u8; (n * n * 4) as usize];
    let c = n as f32 / 2.0;
    for y in 0..n {
        for x in 0..n {
            let d = ((x as f32 + 0.5 - c).powi(2) + (y as f32 + 0.5 - c).powi(2)).sqrt();
            let a = (1.0 - (d - 12.5).abs() / 3.5).clamp(0.0, 1.0);
            px[((y * n + x) * 4 + 3) as usize] = (a * 255.0) as u8;
        }
    }
    tauri::image::Image::new_owned(px, n, n)
}

fn menu_bar(app: &AppHandle, items: &[Item], changed: bool) {
    let needs = items.iter().filter(|i| i.state == "needs").count();
    let (tray, changed) = match app.tray_by_id("rinne") {
        Some(t) => (t, changed),
        None => match TrayIconBuilder::with_id("rinne").icon(ring()).icon_as_template(true).show_menu_on_left_click(true).build(app) {
            Ok(t) => { log("menu bar icon made"); (t, true) }
            Err(x) => return log(&format!("menu bar icon: {x}")),
        },
    };
    let _ = tray.set_title(Some(if needs > 0 { needs.to_string() } else { String::new() }));
    let working = items.iter().filter(|i| i.state == "working").count();
    let _ = tray.set_tooltip(Some(format!("Rinne: {needs} need you, {working} working")));
    if changed {
        match tray_menu(app, items).and_then(|m| tray.set_menu(Some(m))) {
            Ok(()) => {}
            Err(x) => log(&format!("menu bar menu: {x}")),
        }
    }
}

fn tray_menu(app: &AppHandle, items: &[Item]) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let label = |t: &str| MenuItemBuilder::new(t).enabled(false).build(app);
    let mut m = MenuBuilder::new(app);
    for (state, head) in [("needs", "Needs you"), ("working", "Working"), ("finished", "Finished")] {
        let these: Vec<&Item> = items.iter().filter(|i| i.state == state).collect();
        if state == "needs" && these.is_empty() {
            m = m.item(&label("Nothing needs you")?);
        }
        if these.is_empty() {
            continue;
        }
        m = m.item(&label(&format!("{head} ({})", these.len()))?);
        for i in these.iter().take(12) {
            let text = if state == "needs" { format!("{} {}", i.name, i.what) } else { i.name.clone() };
            m = m.item(&MenuItemBuilder::with_id(format!("open-term:{}", i.term), text).build(app)?);
        }
    }
    m.separator().item(&MenuItemBuilder::with_id("tray-open", "Open Rinne").build(app)?).item(&MenuItemBuilder::with_id("quit", "Quit Rinne").build(app)?).build()
}

pub const PLACES: [&str; 8] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right", "left-center", "right-center"];

/// Where the panel goes in `area` (x, y, w, h), 8 points from the edge.
pub fn place(area: (f64, f64, f64, f64), size: (f64, f64), at: &str) -> (f64, f64) {
    let (x, y, w, h) = area;
    let m = 8.0;
    let (edge, align) = at.split_once('-').unwrap_or(("top", "center"));
    let along = |start: f64, room: f64, len: f64| match align {
        "left" | "start" => start + m,
        "right" | "end" => start + room - len - m,
        _ => start + (room - len) / 2.0,
    };
    match edge {
        "bottom" => (along(x, w, size.0), y + h - size.1 - m),
        "left" => (x + m, y + (h - size.1) / 2.0),
        "right" => (x + w - size.0 - m, y + (h - size.1) / 2.0),
        _ => (along(x, w, size.0), y + m),
    }
}

const WIDTH: f64 = 300.0;

fn dock_window(app: &AppHandle, want: &Want, items: &[Item]) {
    let at = want.place.as_str();
    let height = (44.0 + 36.0 * items.len().clamp(1, 8) as f64).min(340.0);
    let w = match app.get_webview_window("dock") {
        Some(w) => w,
        None => match WebviewWindowBuilder::new(app, "dock", WebviewUrl::App("index.html".into()))
            .title("Rinne panel")
            .inner_size(WIDTH, height)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()
        {
            Ok(w) => { log("panel made"); w }
            Err(x) => return log(&format!("panel: {x}")),
        },
    };
    let _ = w.set_size(tauri::LogicalSize::new(WIDTH, height));
    if let Ok(Some(mon)) = w.primary_monitor() {
        let k = mon.scale_factor();
        let a = mon.work_area();
        let (x, y) = place((a.position.x as f64 / k, a.position.y as f64 / k, a.size.width as f64 / k, a.size.height as f64 / k), (WIDTH, height), at);
        let _ = w.set_position(tauri::LogicalPosition::new(x, y));
    }
    let show = !(want.hide_idle && items.is_empty());
    if show != w.is_visible().unwrap_or(false) {
        if let Err(x) = if show { w.show() } else { w.hide() } {
            log(&format!("panel {}: {x}", if show { "show" } else { "hide" }));
        }
    }
}

/// Which webview may call which app command. Default deny: the main window gets all, the panel its two, the browser's
/// own bar the commands Browser.tsx uses; web pages in the browser, unknown labels and any future window get none
/// (a new window is added here on purpose). Tauri also refuses web pages: they are not local and no capability covers
/// them.
pub fn may_invoke(webview: &str, cmd: &str) -> bool {
    match webview {
        "main" => true,
        "dock" => matches!(cmd, "dock_glance" | "dock_open"),
        "browser-ui" => matches!(cmd, "browser_state" | "browser_go" | "browser_nav" | "browser_select" | "browser_close" | "browser_external" | "browser_clear"),
        _ => false,
    }
}

#[tauri::command]
pub fn dock_glance(g: tauri::State<'_, Glance>) -> Vec<Item> {
    g.0.lock().unwrap().clone()
}

/// A click in the panel: Rinne comes forward on that session or bot.
#[tauri::command]
pub fn dock_open(term: String, app: AppHandle) {
    crate::native::on_menu(&app, &format!("open-term:{term}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(list: &[(&str, &str, Option<&str>)]) -> HashMap<String, (String, Option<String>)> {
        list.iter().map(|(n, s, a)| (n.to_string(), (s.to_string(), a.map(String::from)))).collect()
    }

    #[test]
    fn needs_first_then_working_then_what_just_finished() {
        let mut mem = Memory::default();
        let names = HashMap::from([("w--bot-a".to_string(), "Triage bot".to_string())]);
        let one = t(&[("w--x", "live", Some("working")), ("w--bot-a", "live", Some("trust")), ("w--y", "live", Some("done")), ("hc-own", "live", Some("working"))]);
        let g = glance(&one, &["w--z".into()], &names, &mut mem, 0);
        let v: Vec<(&str, &str)> = g.iter().map(|i| (i.term.as_str(), i.state)).collect();
        assert_eq!(v, [("w--bot-a", "needs"), ("w--z", "needs"), ("w--x", "working")]);
        assert_eq!((g[0].name.as_str(), g[1].name.as_str()), ("Triage bot", "z · w"));
        assert_eq!(g[1].what, "wants your approval");
        // x finishes; y was never seen working, so it is not news.
        let two = t(&[("w--x", "live", Some("done")), ("w--y", "live", Some("done"))]);
        let g = glance(&two, &[], &names, &mut mem, 10);
        assert_eq!(g.iter().map(|i| (i.term.as_str(), i.state)).collect::<Vec<_>>(), [("w--x", "finished")]);
        assert_eq!(glance(&two, &[], &names, &mut mem, 10 + FINISHED_FOR - 1).len(), 1);
        assert!(glance(&two, &[], &names, &mut mem, 10 + FINISHED_FOR).is_empty(), "gone after a while");
        // Working again: no longer finished.
        glance(&one, &[], &names, &mut mem, 20);
        let g = glance(&t(&[("w--x", "finished", None)]), &[], &names, &mut mem, 30);
        assert_eq!(g.iter().map(|i| i.state).collect::<Vec<_>>(), ["finished"]);
    }

    #[test]
    fn switches_and_their_defaults() {
        use serde_json::json;
        assert_eq!(wanted(&json!({})), Want { tray: false, dock: false, hide_idle: false, place: "top-center".into() }, "both off; the panel, once on, shows at once");
        let w = wanted(&json!({"menu_bar": true, "dock_panel": true, "dock_place": "bottom-left"}));
        assert!(w.tray && w.dock && !w.hide_idle && w.place == "bottom-left");
        assert!(wanted(&json!({"dock_hide_idle": true})).hide_idle);
        assert!(!wanted(&json!({"menu_bar": "true", "dock_panel": 1, "dock_hide_idle": "yes"})).tray, "only a real true turns a switch on");
        assert!(!wanted(&json!({"dock_panel": 1})).dock && !wanted(&json!({"dock_hide_idle": "yes"})).hide_idle);
        assert_eq!(wanted(&json!({"dock_place": "../x"})).place, "top-center");
    }

    #[test]
    fn the_panel_sits_where_asked() {
        let area = (0.0, 25.0, 1440.0, 875.0);
        assert_eq!(place(area, (300.0, 100.0), "top-center"), (570.0, 33.0));
        assert_eq!(place(area, (300.0, 100.0), "top-right"), (1132.0, 33.0));
        assert_eq!(place(area, (300.0, 100.0), "bottom-left"), (8.0, 792.0));
        assert_eq!(place(area, (300.0, 100.0), "right-center"), (1132.0, 412.5));
        assert_eq!(place(area, (300.0, 100.0), "nonsense"), (570.0, 33.0));
        for p in PLACES {
            let (x, y) = place(area, (300.0, 100.0), p);
            assert!(x >= 0.0 && x + 300.0 <= 1440.0 && y >= 25.0 && y + 100.0 <= 900.0, "{p}");
        }
    }

    #[test]
    fn other_windows_get_only_their_own_commands() {
        assert!(may_invoke("main", "gate_decide") && may_invoke("main", "browser_open") && may_invoke("main", "settings_set"));
        assert!(may_invoke("dock", "dock_open") && may_invoke("dock", "dock_glance"));
        assert!(!may_invoke("dock", "gate_decide") && !may_invoke("dock", "settings_set") && !may_invoke("dock", "browser_go"));
        for c in ["browser_state", "browser_go", "browser_nav", "browser_select", "browser_close", "browser_external", "browser_clear"] {
            assert!(may_invoke("browser-ui", c), "{c}");
        }
        for c in ["browser_open", "browser_anything", "open_link", "gate_decide", "dock_open", "settings_get"] {
            assert!(!may_invoke("browser-ui", c), "{c}");
        }
        for w in ["Main", "main2", "", " main", "browser-tab-1", "browser", "browser-x", "Browser-ui", "dock2", "Dock", "session-1"] {
            for c in ["browser_go", "settings_get", "dock_open", "gate_decide", "session_write"] {
                assert!(!may_invoke(w, c), "{w:?} {c}");
            }
        }
    }
}
