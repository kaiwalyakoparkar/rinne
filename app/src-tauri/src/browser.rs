//! Rinne's browser window: http(s) pages in tabs under an address bar, with back, forward, reload and its own private
//! data store ("Clear data" empties it). Web pages get no Tauri IPC: they are not local, no capability covers their
//! webviews (test below), and panel::may_invoke refuses every app command from them. Only the bar ("browser-ui",
//! Rinne's own page) may call browser_* commands. Only http, https and about: pages load; downloads are refused with a
//! message. No agent tool reaches this window.

use serde::Serialize;
use std::sync::Mutex;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

/// Height of the bar (tabs + address) above the page.
const BAR: f64 = 84.0;
/// The browser's own WebKit data store: not the app's, so pages never share cookies or storage with Rinne's UI.
const STORE: [u8; 16] = *b"rinne-browser-v1";
const MAX_TABS: usize = 12;

#[derive(Clone, Serialize, Default)]
pub struct Tab {
    id: u32,
    url: String,
    title: String,
    loading: bool,
}

#[derive(Clone, Serialize, Default)]
pub struct Bar {
    tabs: Vec<Tab>,
    active: u32,
    /// A message for the bar: a refused download or address.
    note: String,
}

#[derive(Default)]
pub struct Browser(Mutex<(Bar, u32)>);

/// A typed address without a scheme, and the scheme it gets: `example.com`, `docs.rs/serde?x#y`, `a-b.co.uk:8443/p` →
/// https; `localhost`, `localhost:3000`, an IPv4 address (with port/path) → http. Anything else (spaces, one word,
/// `user@host`, a number with a dot) is None: a search.
pub fn bare_address(s: &str) -> Option<&'static str> {
    if s.is_empty() || s.contains(char::is_whitespace) {
        return None;
    }
    let hostport = s.split(['/', '?', '#']).next().unwrap_or("");
    let (host, port) = match hostport.rsplit_once(':') { Some((h, p)) => (h, Some(p)), None => (hostport, None) };
    if port.is_some_and(|p| p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    let host = host.to_ascii_lowercase();
    let ipv4 = { let p: Vec<&str> = host.split('.').collect(); p.len() == 4 && p.iter().all(|x| !x.is_empty() && x.len() <= 3 && x.parse::<u8>().is_ok()) };
    if host == "localhost" || ipv4 {
        return Some("http");
    }
    let labels: Vec<&str> = host.split('.').collect();
    let label_ok = |l: &&str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    let tld = labels.last().copied().unwrap_or("");
    (labels.len() >= 2 && labels.iter().all(label_ok) && tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic())).then_some("https")
}

/// What the address bar or a link may open. Text that does not look like an address becomes a search.
pub fn web_url(input: &str) -> Result<Url, String> {
    let s = input.trim();
    if s.is_empty() {
        return Err("Type an address.".into());
    }
    let u = if s.contains("://") || s.starts_with("about:") || s.split(':').next().is_some_and(|x| ["file", "javascript", "data", "tauri", "asset", "ipc", "blob"].contains(&x.to_ascii_lowercase().as_str())) {
        Url::parse(s).map_err(|_| "That is not a web address.".to_string())?
    } else if let Some(scheme) = bare_address(s) {
        Url::parse(&format!("{scheme}://{s}")).map_err(|_| "That is not a web address.".to_string())?
    } else {
        let mut u = Url::parse("https://duckduckgo.com/").expect("fixed");
        u.query_pairs_mut().append_pair("q", s);
        u
    };
    if !["http", "https"].contains(&u.scheme()) {
        return Err("Rinne's browser opens only http and https pages.".into());
    }
    Ok(u)
}

/// Pages and frames may move only to web pages (about:blank and the like too). Never file: or an app's own scheme.
fn may_load(u: &Url) -> bool {
    ["http", "https", "about", "blob", "data"].contains(&u.scheme())
}

fn tab_label(id: u32) -> String {
    format!("browser-tab-{id}")
}

fn send(app: &AppHandle) {
    let bar = app.state::<Browser>().0.lock().unwrap().0.clone();
    let _ = app.emit_to("browser-ui", "browser", bar);
}

fn note(app: &AppHandle, text: &str) {
    app.state::<Browser>().0.lock().unwrap().0.note = text.into();
    send(app);
}

fn window(app: &AppHandle) -> Result<tauri::Window, String> {
    if let Some(w) = app.get_window("browser") {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(w);
    }
    let w = tauri::window::WindowBuilder::new(app, "browser").title("Rinne browser").inner_size(1100.0, 760.0).min_inner_size(520.0, 360.0).build().map_err(|e| e.to_string())?;
    let width = w.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(w.scale_factor().unwrap_or(1.0)).width;
    w.add_child(WebviewBuilder::new("browser-ui", WebviewUrl::App("index.html".into())), LogicalPosition::new(0.0, 0.0), LogicalSize::new(width, BAR)).map_err(|e| e.to_string())?;
    let a = app.clone();
    w.on_window_event(move |ev| match ev {
        tauri::WindowEvent::Resized(_) => layout(&a),
        tauri::WindowEvent::Destroyed => *a.state::<Browser>().0.lock().unwrap() = Default::default(),
        _ => {}
    });
    Ok(w)
}

/// The bar across the top, the active tab under it, the others hidden.
fn layout(app: &AppHandle) {
    let Some(w) = app.get_window("browser") else { return };
    let Ok(size) = w.inner_size() else { return };
    let size = size.to_logical::<f64>(w.scale_factor().unwrap_or(1.0));
    if let Some(bar) = app.get_webview("browser-ui") {
        let _ = bar.set_bounds(tauri::Rect { position: LogicalPosition::new(0.0, 0.0).into(), size: LogicalSize::new(size.width, BAR).into() });
    }
    let (tabs, active) = {
        let st = app.state::<Browser>();
        let g = st.0.lock().unwrap();
        (g.0.tabs.iter().map(|t| t.id).collect::<Vec<_>>(), g.0.active)
    };
    for id in tabs {
        if let Some(v) = app.get_webview(&tab_label(id)) {
            let _ = v.set_bounds(tauri::Rect { position: LogicalPosition::new(0.0, BAR).into(), size: LogicalSize::new(size.width, (size.height - BAR).max(0.0)).into() });
            let _ = if id == active { v.show() } else { v.hide() };
        }
    }
}

fn update(app: &AppHandle, label: &str, f: impl FnOnce(&mut Tab)) {
    let Some(id) = label.strip_prefix("browser-tab-").and_then(|n| n.parse::<u32>().ok()) else { return };
    if let Some(t) = app.state::<Browser>().0.lock().unwrap().0.tabs.iter_mut().find(|t| t.id == id) {
        f(t);
    }
    send(app);
}

/// A new tab with `url` (already checked), in front.
fn new_tab(app: &AppHandle, url: Url) -> Result<u32, String> {
    let w = window(app)?;
    let id = {
        let st = app.state::<Browser>();
        let mut g = st.0.lock().unwrap();
        if g.0.tabs.len() >= MAX_TABS {
            return Err(format!("At most {MAX_TABS} tabs. Close one first."));
        }
        g.1 += 1;
        let id = g.1;
        g.0.tabs.push(Tab { id, url: url.to_string(), title: url.host_str().unwrap_or("").into(), loading: true });
        g.0.active = id;
        g.0.note.clear();
        id
    };
    let (a, b, c, d) = (app.clone(), app.clone(), app.clone(), app.clone());
    let page = WebviewBuilder::new(tab_label(id), WebviewUrl::External(url))
        .data_store_identifier(STORE)
        .devtools(false)
        .on_navigation(may_load)
        .on_new_window(move |u, _| {
            // A link that opens a new window opens as a tab instead (off the main thread: making one waits on it).
            let a = a.clone();
            if u.scheme() == "http" || u.scheme() == "https" {
                tauri::async_runtime::spawn(async move {
                    if let Err(x) = new_tab(&a, u) {
                        note(&a, &x);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, ev| {
            if let DownloadEvent::Requested { .. } = ev {
                note(&b, "Rinne's browser does not download files. Use “Open in your browser” to download it there.");
            }
            false
        })
        .on_page_load(move |v, p| {
            let (url, loading) = (p.url().to_string(), p.event() == PageLoadEvent::Started);
            update(&c, v.label(), |t| (t.url, t.loading) = (url, loading));
        })
        .on_document_title_changed(move |v, title| update(&d, v.label(), |t| t.title = title));
    w.add_child(page, LogicalPosition::new(0.0, BAR), LogicalSize::new(100.0, 100.0)).map_err(|e| e.to_string())?;
    layout(app);
    send(app);
    Ok(id)
}

fn tab(app: &AppHandle, id: u32) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_label(id)).ok_or_else(|| "That tab was closed.".into())
}

/// From the main window: a link from a chat, or Rinne's own "open in browser".
#[tauri::command(async)]
pub fn browser_open(url: String, app: AppHandle) -> Result<(), String> {
    new_tab(&app, web_url(&url)?).map(|_| ())
}

/// A link from a chat or a file: in Rinne's browser or the default one, as Settings says. Only http(s). `outside`:
/// always the default browser (a sign-in page, which needs the user's own browser and its cookies).
#[tauri::command(async)]
pub fn open_link(url: String, outside: Option<bool>, app: AppHandle) -> Result<(), String> {
    let u = web_url(&url)?;
    if outside != Some(true) && crate::setup::settings_get()["links_in"] == "rinne" {
        return new_tab(&app, u).map(|_| ());
    }
    external(&u)
}

fn external(u: &Url) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open").arg(u.as_str()).status().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn browser_state(app: AppHandle) -> Bar {
    app.state::<Browser>().0.lock().unwrap().0.clone()
}

/// The address bar: in the active tab, or a new one.
#[tauri::command(async)]
pub fn browser_go(input: String, new: bool, app: AppHandle) -> Result<(), String> {
    let u = web_url(&input)?;
    let active = app.state::<Browser>().0.lock().unwrap().0.active;
    match tab(&app, active) {
        Ok(v) if !new => v.navigate(u).map_err(|e| e.to_string()),
        _ => new_tab(&app, u).map(|_| ()),
    }
}

/// back | forward | reload | stop
#[tauri::command(async)]
pub fn browser_nav(id: u32, what: String, app: AppHandle) -> Result<(), String> {
    let v = tab(&app, id)?;
    let js = match what.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "stop" => "window.stop()",
        "reload" => return v.reload().map_err(|e| e.to_string()),
        _ => return Err("Unknown button.".into()),
    };
    v.eval(js).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn browser_select(id: u32, app: AppHandle) -> Result<(), String> {
    tab(&app, id)?;
    app.state::<Browser>().0.lock().unwrap().0.active = id;
    layout(&app);
    send(&app);
    Ok(())
}

/// Closing the last tab closes the window.
#[tauri::command(async)]
pub fn browser_close(id: u32, app: AppHandle) -> Result<(), String> {
    if let Ok(v) = tab(&app, id) {
        let _ = v.close();
    }
    let left = {
        let st = app.state::<Browser>();
        let mut g = st.0.lock().unwrap();
        let i = g.0.tabs.iter().position(|t| t.id == id);
        if let Some(i) = i {
            g.0.tabs.remove(i);
            if g.0.active == id {
                g.0.active = g.0.tabs.get(i.min(g.0.tabs.len().saturating_sub(1))).map_or(0, |t| t.id);
            }
        }
        g.0.tabs.len()
    };
    if left == 0 {
        if let Some(w) = app.get_window("browser") {
            let _ = w.close();
        }
        return Ok(());
    }
    layout(&app);
    send(&app);
    Ok(())
}

/// The page of this tab in the default browser (to download, sign in with a password manager…).
#[tauri::command(async)]
pub fn browser_external(id: u32, app: AppHandle) -> Result<(), String> {
    let u = tab(&app, id)?.url().map_err(|e| e.to_string())?;
    if !["http", "https"].contains(&u.scheme()) {
        return Err("Only web pages open in your browser.".into());
    }
    external(&u)
}

/// Cookies, storage and cache of Rinne's browser. Before macOS 14 WebKit has no separate store for it, and clearing
/// would also clear Rinne's own window, so it says so instead.
#[tauri::command(async)]
pub fn browser_clear(app: AppHandle) -> Result<(), String> {
    let major: u32 = std::process::Command::new("/usr/bin/sw_vers").arg("-productVersion").output().ok().and_then(|o| String::from_utf8_lossy(&o.stdout).split('.').next()?.trim().parse().ok()).unwrap_or(0);
    if major < 14 {
        return Err("On this macOS the browser shares its data store with Rinne, so Rinne does not clear it. macOS 14 or later keeps them apart.".into());
    }
    let active = app.state::<Browser>().0.lock().unwrap().0.active;
    tab(&app, active).map_err(|_| "Open a page first.".to_string())?.clear_all_browsing_data().map_err(|e| e.to_string())?;
    note(&app, "Cleared: cookies, site storage and cache of Rinne's browser.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_addresses_open_and_words_search() {
        for (typed, want) in [
            ("example.com", "https://example.com/"), ("Example.COM", "https://example.com/"), ("docs.rs/serde?x=1#y", "https://docs.rs/serde?x=1#y"),
            ("a-b.co.uk:8443/p", "https://a-b.co.uk:8443/p"), ("sub.example.io/", "https://sub.example.io/"),
            ("localhost", "http://localhost/"), ("localhost:3000", "http://localhost:3000/"), ("localhost:3000/api", "http://localhost:3000/api"),
            ("127.0.0.1:8080", "http://127.0.0.1:8080/"), ("192.168.1.20", "http://192.168.1.20/"),
        ] {
            assert_eq!(web_url(typed).unwrap().as_str(), want, "{typed}");
        }
        for typed in ["example", "example.com is down", "how to tie a knot", "rust 1.80", "3.14", "user@example.com", "-a.com", "a-.com", "a..com", "example.c", "example.c0m", "localhost:", "localhost:abc", "example.com:123456", "999.1.1.1", "what's example.com?"] {
            assert!(web_url(typed).unwrap().as_str().starts_with("https://duckduckgo.com/?q="), "{typed} should search");
        }
    }

    #[test]
    fn only_web_addresses_open() {
        assert_eq!(web_url("example.com").unwrap().as_str(), "https://example.com/");
        assert_eq!(web_url(" http://example.com/a?b=1 ").unwrap().as_str(), "http://example.com/a?b=1");
        assert_eq!(web_url("localhost:3000").unwrap().as_str(), "http://localhost:3000/");
        assert!(web_url("how to tie a knot").unwrap().as_str().starts_with("https://duckduckgo.com/?q=how+to+tie"));
        for bad in ["", "file:///etc/passwd", "FILE:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "tauri://localhost/index.html", "ipc://localhost/x", "asset://localhost/x", "ftp://example.com", "about:blank", "blob:https://x/y"] {
            assert!(web_url(bad).is_err(), "{bad}");
        }
        assert!(may_load(&Url::parse("about:blank").unwrap()) && may_load(&Url::parse("https://a.b").unwrap()));
        for bad in ["file:///etc/passwd", "tauri://localhost/", "ipc://localhost/", "asset://localhost/x", "x-apple.systempreferences:foo", "ssh://h"] {
            assert!(!may_load(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    /// The browser's web pages must never be covered by a capability: none names a browser webview but the bar, none
    /// uses a wildcard, and none lets remote pages in.
    #[test]
    fn no_capability_covers_web_pages() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut seen = 0;
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let v: serde_json::Value = serde_json::from_slice(&std::fs::read(e.path()).unwrap()).unwrap();
            seen += 1;
            assert!(v.get("remote").is_none(), "{:?} lets remote pages in", e.path());
            for k in ["windows", "webviews"] {
                for l in v[k].as_array().into_iter().flatten().filter_map(|l| l.as_str()) {
                    assert!(!l.contains('*'), "{:?}: {l}", e.path());
                    assert!(l == "browser-ui" || !l.starts_with("browser"), "{:?}: {l}", e.path());
                    assert!(!(k == "windows" && l == "browser"), "{:?}: the browser window holds the pages", e.path());
                }
            }
        }
        assert!(seen >= 2);
        assert!(!crate::panel::may_invoke(&tab_label(1), "browser_go") && !crate::panel::may_invoke(&tab_label(7), "settings_set"));
    }
}
